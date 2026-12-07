import { createCanvas, Image, loadImage, type Canvas } from '@napi-rs/canvas';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';

const root = process.cwd();
function AssetImage() {
  const image = new Image();
  const src = Object.getOwnPropertyDescriptor(Image.prototype, 'src')!;
  Object.defineProperty(image, 'src', {
    get: () => src.get!.call(image),
    set: (value: string | Buffer) =>
      src.set!.call(
        image,
        typeof value === 'string' && value.startsWith('/assets/')
          ? path.join(root, 'public', value)
          : value
      ),
  });
  return image;
}
Object.assign(globalThis, {
  Image: AssetImage,
  document: {
    createElement: (tag: string) => {
      assert.equal(tag, 'canvas');
      return createCanvas(1, 1);
    },
  },
});

const { spriteRegistry } = await import('../src/game/sprites/spriteRegistry');
const { renderCharacterInspectorFrame } = await import('../src/game/sprites/characterArtist');
const { animationFor } = await import('../src/game/sprites/spriteMetadata');
const { createMatchState, stepMatch } = await import('../src/game/engine/simulation');
const { createEmptyInput } = await import('../src/game/engine/inputs');
const { CHARACTERS } = await import('../src/game/characters');
const { VISUAL_HITBOX_SCALE } = await import('../src/game/engine/constants');

await spriteRegistry.ensureInitialized();
await mkdir('output', { recursive: true });

const hkMeta = animationFor('lorena', 'attack2H');
assert.equal(hkMeta.frameCount, 4, 'Lorena attack2H must have 4 frames');
assert.equal(hkMeta.frameWidth, 224, 'Lorena attack2H logical width must be 224');
assert.equal(hkMeta.frameHeight, 216, 'Lorena attack2H logical height must be 216');
assert.equal(hkMeta.footPivotX, 96, 'Lorena attack2H footPivotX must be 96');
assert.equal(hkMeta.footPivotY, 200, 'Lorena attack2H footPivotY must be 200');

const w = hkMeta.frameWidth * 2;
const h = hkMeta.frameHeight * 2;
const px = hkMeta.footPivotX * 2;
const py = hkMeta.footPivotY * 2;
const floorY2x = 406;

const hkSrc = await loadImage('public/assets/animations/lorena/heavy-kick.png');
const standIdleSrc = await loadImage('public/assets/animations/lorena/idle.png');
assert.equal(hkSrc.width, w * 4);
assert.equal(hkSrc.height, h);

const bytes = (c: Canvas, cw = w, ch = h) => Buffer.from(c.getContext('2d').getImageData(0, 0, cw, ch).data);

const drawExpected = (img: Image, frameIdx: number, cw = w, ch = h) => {
  const c = createCanvas(cw, ch);
  c.getContext('2d').drawImage(img, frameIdx * cw, 0, cw, ch, 0, 0, cw, ch);
  return c;
};

const frames: Canvas[] = [];
const bounds: Array<{
  frame: number;
  left: number;
  top: number;
  right: number;
  bottom: number;
  rearFoot: number;
  frontFoot: number;
  footMid: number;
}> = [];

for (let i = 0; i < 4; i++) {
  const expected = drawExpected(hkSrc, i);
  const game = createCanvas(w, h);
  const inspector = createCanvas(w, h);
  spriteRegistry.drawSpriteFrame(
    game.getContext('2d') as unknown as CanvasRenderingContext2D,
    'lorena',
    'attack2H',
    i,
    px,
    py,
    1,
    2
  );
  renderCharacterInspectorFrame(inspector as unknown as HTMLCanvasElement, 'lorena', 'attack2H', i, false, 2);
  assert(bytes(expected).equals(bytes(game)), `Game attack2H frame ${i} differs from painted atlas`);
  assert(bytes(expected).equals(bytes(inspector)), `Inspector attack2H frame ${i} differs from painted atlas`);

  const flipped = createCanvas(w, h);
  const ref = createCanvas(w, h);
  const rc = ref.getContext('2d');
  rc.translate(w, 0);
  rc.scale(-1, 1);
  rc.drawImage(expected, 0, 0);
  spriteRegistry.drawSpriteFrame(
    flipped.getContext('2d') as unknown as CanvasRenderingContext2D,
    'lorena',
    'attack2H',
    i,
    w - px,
    py,
    -1,
    2
  );
  assert(bytes(flipped).equals(bytes(ref)), `Mirrored attack2H frame ${i} differs`);

  const p = bytes(game);
  let left = w,
    top = h,
    right = 0,
    bottom = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (p[(y * w + x) * 4 + 3] < 32) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  }
  let rearFoot = w,
    frontFoot = 0;
  for (let y = bottom - 16; y <= bottom; y++) {
    for (let x = 0; x < w; x++) {
      if (p[(y * w + x) * 4 + 3] < 32) continue;
      rearFoot = Math.min(rearFoot, x);
      frontFoot = Math.max(frontFoot, x);
    }
  }
  assert(left > 0 && top > 0 && right < w - 1 && bottom < h - 1, `Clipped attack2H frame ${i}`);
  bounds.push({
    frame: i,
    left,
    top,
    right,
    bottom,
    rearFoot,
    frontFoot,
    footMid: Number(((rearFoot + frontFoot) / 2).toFixed(1)),
  });
  frames.push(game);
}

for (let i = 1; i < 4; i++) {
  assert(
    Math.abs(bounds[i].footMid - bounds[0].footMid) <= 3,
    `attack2H planted sneaker must stay locked on frame ${i} (${bounds[i].footMid} vs ${bounds[0].footMid})`
  );
}

function makeFixture() {
  const state = createMatchState('lorena', 'damian', 'medium');
  state.phase = 'FIGHTING';
  state.fighters.forEach((f) => {
    f.state = 'IDLE';
    f.animId = 'idle';
    f.invulnFrames = 0;
  });
  return state;
}

const move = CHARACTERS.lorena.moves.a2H;
const totalTicks = move.startup + move.active + move.recovery;
const trace: Array<{ animId: 'idle' | 'attack2H'; frame: number; phase: string }> = [];

for (const facing of [1, -1] as const) {
  const state = makeFixture();
  const [lorena, opp] = state.fighters;
  lorena.x = 500;
  opp.x = lorena.x + facing * 340;
  const empty = createEmptyInput();

  for (let i = 0; i < 6; i++) {
    stepMatch(state, empty, empty);
    assert.equal(lorena.animId, 'idle');
    if (facing === 1) trace.push({ animId: 'idle', frame: 0, phase: 'idle' });
  }

  const seen = new Set<number>();
  for (let t = 0; t < totalTicks; t++) {
    stepMatch(state, t === 0 ? { ...empty, a2H: true } : empty, empty);
    assert.equal(lorena.state, 'ATTACK', `Tick ${t} facing ${facing} should be ATTACK`);
    assert.equal(lorena.animId, 'attack2H', `Tick ${t} facing ${facing} should be attack2H`);
    const sf = lorena.stateFrame;
    const expected =
      sf < move.startup
        ? 0
        : sf < move.startup + move.active
          ? 1
          : sf - (move.startup + move.active) < move.recovery / 2
            ? 2
            : 3;
    assert.equal(lorena.animFrame, expected, `Tick ${t} expected frame ${expected}, got ${lorena.animFrame}`);
    seen.add(lorena.animFrame);
    if (facing === 1) {
      const phase = expected === 0 ? 'windup' : expected === 1 ? 'active' : expected === 2 ? 'retract A' : 'retract B';
      trace.push({ animId: 'attack2H', frame: lorena.animFrame, phase });
    }
  }
  assert.equal(seen.size, 4, 'attack2H must display all 4 frames');

  for (let i = 0; i < 6; i++) {
    stepMatch(state, empty, empty);
    assert.equal(lorena.state, 'IDLE');
    assert.equal(lorena.animId, 'idle');
    if (facing === 1) trace.push({ animId: 'idle', frame: 0, phase: 'idle' });
  }
}

for (const facing of [1, -1] as const) {
  for (const dist of [100, 136]) {
    const state = makeFixture();
    const [lorena, opp] = state.fighters;
    lorena.x = 500;
    opp.x = lorena.x + facing * dist;
    const startHp = opp.health;
    const empty = createEmptyInput();
    let hitFrame = -1;

    for (let t = 0; t < totalTicks + 2; t++) {
      stepMatch(state, t === 0 ? { ...empty, a2H: true } : empty, empty);
      if (opp.health < startHp && hitFrame < 0) {
        hitFrame = lorena.animFrame;
        break;
      }
    }
    assert.equal(startHp - opp.health, move.damage, `attack2H must deal ${move.damage} dmg (facing ${facing}, dist ${dist})`);
    assert.equal(hitFrame, 1, `attack2H must connect on frame 1 (facing ${facing}, dist ${dist}), got ${hitFrame}`);
  }
}

// Export hitbox overlay on active frame 1
const hbToCell = (val: number) => (val * VISUAL_HITBOX_SCALE) / CHARACTERS.lorena.spriteScale * 2;
const hbCanvas = createCanvas(w, h);
const hctx = hbCanvas.getContext('2d');
hctx.fillStyle = '#182831';
hctx.fillRect(0, 0, w, h);
hctx.drawImage(frames[1], 0, 0);
hctx.strokeStyle = '#f43f5e';
hctx.fillStyle = 'rgba(244, 63, 94, 0.24)';
hctx.lineWidth = 3;
const hbx = px + hbToCell(move.hitbox.x);
const hby = py + hbToCell(move.hitbox.y);
const hbw = hbToCell(move.hitbox.w);
const hbh = hbToCell(move.hitbox.h);
hctx.fillRect(hbx, hby, hbw, hbh);
hctx.strokeRect(hbx, hby, hbw, hbh);
hctx.strokeStyle = '#74b5be';
hctx.lineWidth = 2;
hctx.beginPath();
hctx.moveTo(0, floorY2x);
hctx.lineTo(w, floorY2x);
hctx.stroke();
hctx.fillStyle = '#f1f5f9';
hctx.font = 'bold 14px sans-serif';
hctx.fillText(`Lorena a2H Hitbox { x:${move.hitbox.x}, y:${move.hitbox.y}, w:${move.hitbox.w}, h:${move.hitbox.h} }`, 12, 22);
await writeFile('output/lorena-heavy-kick-hitbox.png', hbCanvas.toBuffer('image/png'));

// Clean Chun-Li Row 3 H. Kick box (x: 396..668, y: 228..339) & idle[0]
const chunSheet = await loadImage('public/assets/aistudio/chun_li_sprite_a70759d6.png');
const cleanCrop = (sx: number, sy: number, sw: number, sh: number, skipTop = 18) => {
  const c = createCanvas(sw, sh);
  const ctx = c.getContext('2d');
  ctx.drawImage(chunSheet, sx, sy, sw, sh, 0, 0, sw, sh);
  const d = ctx.getImageData(0, 0, sw, sh);
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const i = (y * sw + x) * 4;
      const r = d.data[i],
        g = d.data[i + 1],
        b = d.data[i + 2];
      const isBorderWhite = r === 255 && g === 255 && b === 255 && (x === 0 || x >= sw - 4);
      if (y < skipTop || isBorderWhite || (r === 0 && g === 0 && b === 0) || (r === 112 && g === 72 && b === 24)) {
        d.data[i + 3] = 0;
      }
    }
  }
  ctx.putImageData(d, 0, 0);
  return c;
};

const chunHkClean = cleanCrop(396, 228, 274, 112, 18);
const chunIdleClean = cleanCrop(0, 0, 60, 117, 18);

const chunPoses = [
  { x: 18, y: 31, w: 42, h: 79, anchorX: 28, label: `1. Startup (${move.startup}t) - Spin Windup` },
  { x: 70, y: 25, w: 72, h: 86, anchorX: 35.5, label: `2. Active (${move.active}t) - Spinning Back Kick` },
  { x: 152, y: 37, w: 60, h: 74, anchorX: 36, label: `3. Recovery A (${move.recovery / 2}t) - Retract` },
  { x: 222, y: 39, w: 41, h: 72, anchorX: 25.5, label: `4. Recovery B (${move.recovery / 2}t) - Return` },
];
const chunIdlePose = { x: 8, y: 35, w: 42, h: 75, anchorX: 20.5 };

const panelW = 320;
const panelH = 290;
const bg = '#182831';
const headerBg = '#101b22';
const board = createCanvas(4 * panelW, 2 * panelH + 124);
const bctx = board.getContext('2d');
bctx.fillStyle = headerBg;
bctx.fillRect(0, 0, board.width, board.height);
bctx.fillStyle = '#f1f5f9';
bctx.font = 'bold 18px sans-serif';
bctx.fillText('Chun-Li  /  Super Street Fighter II Standing H. Kick (4 frames)', 16, 25);
bctx.fillText(
  `Luscious Lorena  /  Gameplay attack2H (${move.startup}t startup, ${move.active}t active, ${move.recovery}t recovery)`,
  16,
  panelH + 61
);

const scC = 2.86;
const scL = 0.66;
const floorY = panelH - 18;
const plantedPanelX = 152; // Keeps both left-leaning spin and right-extending high kick cleanly centered

for (let i = 0; i < 4; i++) {
  const cp = chunPoses[i];
  const chunPanel = createCanvas(panelW, panelH);
  const cctx = chunPanel.getContext('2d');
  cctx.fillStyle = bg;
  cctx.fillRect(0, 0, panelW, panelH);
  cctx.imageSmoothingEnabled = false;
  cctx.drawImage(
    chunHkClean,
    cp.x,
    cp.y,
    cp.w,
    cp.h,
    Math.round(plantedPanelX - cp.anchorX * scC),
    Math.round(floorY - cp.h * scC),
    Math.round(cp.w * scC),
    Math.round(cp.h * scC)
  );
  cctx.strokeStyle = '#74b5be';
  cctx.lineWidth = 2;
  cctx.beginPath();
  cctx.moveTo(16, floorY + 2);
  cctx.lineTo(panelW - 16, floorY + 2);
  cctx.stroke();

  const lorenaPanel = createCanvas(panelW, panelH);
  const lctx = lorenaPanel.getContext('2d');
  lctx.fillStyle = bg;
  lctx.fillRect(0, 0, panelW, panelH);
  lctx.drawImage(
    frames[i],
    0,
    0,
    w,
    h,
    Math.round(plantedPanelX - 184 * scL),
    Math.round(floorY - floorY2x * scL),
    Math.round(w * scL),
    Math.round(h * scL)
  );
  lctx.strokeStyle = '#74b5be';
  lctx.lineWidth = 2;
  lctx.beginPath();
  lctx.moveTo(16, floorY + 2);
  lctx.lineTo(panelW - 16, floorY + 2);
  lctx.stroke();

  bctx.drawImage(chunPanel, i * panelW, 36);
  bctx.drawImage(lorenaPanel, i * panelW, panelH + 72);
  bctx.fillStyle = '#e2e8f0';
  bctx.font = 'bold 14px sans-serif';
  bctx.fillText(cp.label, 14 + i * panelW, panelH * 2 + 96);
}

await writeFile('output/lorena-heavy-kick-comparison.png', board.toBuffer('image/png'));

// Build side-by-side animated GIF: Stand -> H. Kick (windup/active/retract A/retract B) -> Stand
const gifW = 340;
const gifH = 310;
const gifFloor = 286;
const gifPlantedX = 160;
const gifFramePaths: string[] = [];
const lorenaIdle0 = drawExpected(standIdleSrc, 0, 384, 400);

for (let k = 0; k < trace.length; k++) {
  const s = trace[k];
  const gf = createCanvas(gifW * 2, gifH + 68);
  const gc = gf.getContext('2d');
  gc.fillStyle = headerBg;
  gc.fillRect(0, 0, gf.width, gf.height);
  gc.fillStyle = '#f1f5f9';
  gc.font = 'bold 17px sans-serif';
  gc.fillText('Chun-Li', 16, 23);
  gc.fillText('Luscious Lorena', 16 + gifW, 23);
  gc.fillStyle = bg;
  gc.fillRect(0, 32, gifW * 2, gifH);

  const cp = s.animId === 'attack2H' ? chunPoses[s.frame] : chunIdlePose;
  const cSrc = s.animId === 'attack2H' ? chunHkClean : chunIdleClean;

  gc.imageSmoothingEnabled = false;
  gc.drawImage(
    cSrc,
    cp.x,
    cp.y,
    cp.w,
    cp.h,
    Math.round(gifPlantedX - cp.anchorX * scC),
    Math.round(32 + gifFloor - cp.h * scC),
    Math.round(cp.w * scC),
    Math.round(cp.h * scC)
  );

  gc.imageSmoothingEnabled = true;
  if (s.animId === 'attack2H') {
    gc.drawImage(
      frames[s.frame],
      0,
      0,
      w,
      h,
      Math.round(gifW + gifPlantedX - 184 * scL),
      Math.round(32 + gifFloor - floorY2x * scL),
      Math.round(w * scL),
      Math.round(h * scL)
    );
  } else {
    gc.drawImage(
      lorenaIdle0,
      0,
      0,
      384,
      400,
      Math.round(gifW + gifPlantedX - 192 * scL),
      Math.round(32 + gifFloor - 374 * scL),
      Math.round(384 * scL),
      Math.round(400 * scL)
    );
  }

  gc.strokeStyle = '#74b5be';
  gc.lineWidth = 2;
  gc.beginPath();
  gc.moveTo(16, 32 + gifFloor + 2);
  gc.lineTo(gifW - 16, 32 + gifFloor + 2);
  gc.moveTo(gifW + 16, 32 + gifFloor + 2);
  gc.lineTo(gifW * 2 - 16, 32 + gifFloor + 2);
  gc.stroke();

  gc.fillStyle = '#cbd5e1';
  gc.font = '14px sans-serif';
  gc.fillText(`Stand -> H. Kick (${s.phase}) -> Stand  /  Half speed`, 16, gifH + 54);
  const fpath = `output/lorena-hkick-gif-frame-${String(k).padStart(2, '0')}.png`;
  await writeFile(fpath, gf.toBuffer('image/png'));
  gifFramePaths.push(fpath);
}

execFileSync('convert', ['-delay', '6', '-loop', '0', ...gifFramePaths, 'output/lorena-heavy-kick.gif']);

await writeFile(
  'output/lorena-heavy-kick-review.json',
  JSON.stringify(
    {
      atlasMatchesGameplayAndInspector: true,
      mirrored: true,
      noClipping: true,
      plantedFootLockedAcrossAllFrames: true,
      cellSize2x: { width: w, height: h, footPivotX: px, footPivotY: py },
      timing: {
        startup: move.startup,
        active: move.active,
        recovery: move.recovery,
        totalTicks,
        frameDurations: [11, 5, 10, 10],
      },
      hitLevel: move.hitLevel,
      knockdown: move.knockdown,
      hitbox: move.hitbox,
      damage: move.damage,
      hitVerifiedBothDirectionsMidAndTipOnFrame1: true,
      bounds,
    },
    null,
    2
  ) + '\n'
);

console.log('Lorena H. Kick verification passed:', { bounds, hitbox: move.hitbox, damage: move.damage });
