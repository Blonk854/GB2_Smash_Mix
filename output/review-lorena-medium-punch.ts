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

const mpMeta = animationFor('lorena', 'attack1M');
assert.equal(mpMeta.frameCount, 3, 'Lorena attack1M must have 3 frames');
assert.equal(mpMeta.frameWidth, 224, 'Lorena attack1M logical width must be 224');

const w = mpMeta.frameWidth * 2;
const h = mpMeta.frameHeight * 2;
const px = mpMeta.footPivotX * 2;
const py = mpMeta.footPivotY * 2;

const mpSrc = await loadImage('public/assets/animations/lorena/medium-punch.png');
const standIdleSrc = await loadImage('public/assets/animations/lorena/idle.png');
assert.equal(mpSrc.width, w * 3);
assert.equal(mpSrc.height, h);

const bytes = (c: Canvas, cw = w, ch = h) => Buffer.from(c.getContext('2d').getImageData(0, 0, cw, ch).data);

const drawExpected = (img: Image, frameIdx: number, cw = w, ch = h) => {
  const c = createCanvas(cw, ch);
  c.getContext('2d').drawImage(img, frameIdx * cw, 0, cw, ch, 0, 0, cw, ch);
  return c;
};

const frames: Canvas[] = [];
const bounds: Array<{ frame: number; left: number; top: number; right: number; bottom: number; rearFoot: number; frontFoot: number }> = [];

for (let i = 0; i < 3; i++) {
  const expected = drawExpected(mpSrc, i);
  const game = createCanvas(w, h);
  const inspector = createCanvas(w, h);
  spriteRegistry.drawSpriteFrame(
    game.getContext('2d') as unknown as CanvasRenderingContext2D,
    'lorena',
    'attack1M',
    i,
    px,
    py,
    1,
    2
  );
  renderCharacterInspectorFrame(inspector as unknown as HTMLCanvasElement, 'lorena', 'attack1M', i, false, 2);
  assert(bytes(expected).equals(bytes(game)), `Game attack1M frame ${i} differs from painted atlas`);
  assert(bytes(expected).equals(bytes(inspector)), `Inspector attack1M frame ${i} differs from painted atlas`);

  const flipped = createCanvas(w, h);
  const ref = createCanvas(w, h);
  const rc = ref.getContext('2d');
  rc.translate(w, 0);
  rc.scale(-1, 1);
  rc.drawImage(expected, 0, 0);
  spriteRegistry.drawSpriteFrame(
    flipped.getContext('2d') as unknown as CanvasRenderingContext2D,
    'lorena',
    'attack1M',
    i,
    w - px,
    py,
    -1,
    2
  );
  assert(bytes(flipped).equals(bytes(ref)), `Mirrored attack1M frame ${i} differs`);

  const p = bytes(game);
  let left = w, top = h, right = 0, bottom = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (p[(y * w + x) * 4 + 3] < 32) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  }
  let rearFoot = w, frontFoot = 0;
  for (let y = bottom - 20; y <= bottom; y++) {
    for (let x = 0; x < w; x++) {
      if (p[(y * w + x) * 4 + 3] < 32) continue;
      rearFoot = Math.min(rearFoot, x);
      frontFoot = Math.max(frontFoot, x);
    }
  }
  assert(left > 0 && top > 0 && right < w - 1 && bottom < h - 1, `Clipped attack1M frame ${i}`);
  bounds.push({ frame: i, left, top, right, bottom, rearFoot, frontFoot });
  frames.push(game);
}

assert(bytes(frames[0]).equals(bytes(frames[2])), 'attack1M frame 2 must equal frame 0');
assert(Math.abs(bounds[0].rearFoot - bounds[1].rearFoot) <= 2, 'Rear sneaker must stay planted between frames 0 and 1');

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

const move = CHARACTERS.lorena.moves.a1M;
const totalTicks = move.startup + move.active + move.recovery;
const trace: Array<{ animId: string; frame: number; phase: string }> = [];

// Verify 60 Hz whiff timing & exact frame sync in both facing directions
for (const facing of [1, -1] as const) {
  const state = makeFixture();
  const [lorena, opp] = state.fighters;
  lorena.x = 500;
  opp.x = lorena.x + facing * 300;
  const empty = createEmptyInput();

  for (let i = 0; i < 6; i++) {
    stepMatch(state, empty, empty);
    assert.equal(lorena.animId, 'idle');
    if (facing === 1) trace.push({ animId: 'idle', frame: 0, phase: 'idle' });
  }

  const seenFrames: number[] = [];
  for (let t = 0; t < totalTicks; t++) {
    stepMatch(state, t === 0 ? { ...empty, a1M: true } : empty, empty);
    assert.equal(lorena.state, 'ATTACK', `Tick ${t} facing ${facing} should be ATTACK`);
    assert.equal(lorena.animId, 'attack1M', `Tick ${t} facing ${facing} should be attack1M`);
    const sf = lorena.stateFrame;
    const expectedFrame = sf < move.startup ? 0 : sf < move.startup + move.active ? 1 : 2;
    assert.equal(
      lorena.animFrame,
      expectedFrame,
      `Tick ${t} (stateFrame=${sf}) expected frame ${expectedFrame}, got ${lorena.animFrame}`
    );
    seenFrames.push(lorena.animFrame);
    if (facing === 1) {
      const phase = expectedFrame === 0 ? 'startup' : expectedFrame === 1 ? 'active' : 'recovery';
      trace.push({ animId: 'attack1M', frame: lorena.animFrame, phase });
    }
  }
  assert(seenFrames.includes(0) && seenFrames.includes(1) && seenFrames.includes(2), 'Must show all 3 frames');

  for (let i = 0; i < 6; i++) {
    stepMatch(state, empty, empty);
    assert.equal(lorena.state, 'IDLE');
    assert.equal(lorena.animId, 'idle');
    if (facing === 1) trace.push({ animId: 'idle', frame: 0, phase: 'idle' });
  }
}

// Verify hit detection connects during active frame 1 at mid and tip poke range in both directions
for (const facing of [1, -1] as const) {
  for (const dist of [110, 155]) {
    const state = makeFixture();
    const [lorena, opp] = state.fighters;
    lorena.x = 500;
    opp.x = lorena.x + facing * dist;
    const startHp = opp.health;
    const empty = createEmptyInput();
    let hitFrame = -1;

    for (let t = 0; t < totalTicks + 2; t++) {
      stepMatch(state, t === 0 ? { ...empty, a1M: true } : empty, empty);
      if (opp.health < startHp && hitFrame < 0) {
        hitFrame = lorena.animFrame;
        break;
      }
    }
    assert.equal(startHp - opp.health, move.damage, `attack1M must deal ${move.damage} dmg (facing ${facing}, dist ${dist})`);
    assert.equal(hitFrame, 1, `attack1M must connect on frame 1 (facing ${facing}, dist ${dist}), got frame ${hitFrame}`);
  }
}

// Export hitbox visual check on active frame 1
const hbCanvas = createCanvas(w, h);
const hctx = hbCanvas.getContext('2d');
hctx.fillStyle = '#182831';
hctx.fillRect(0, 0, w, h);
hctx.drawImage(frames[1], 0, 0);
const hbToCell = (val: number) => (val * VISUAL_HITBOX_SCALE) / CHARACTERS.lorena.spriteScale * 2;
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
hctx.moveTo(0, 374);
hctx.lineTo(w, 374);
hctx.stroke();
await writeFile('output/lorena-medium-punch-hitbox.png', hbCanvas.toBuffer('image/png'));

// Clean Chun-Li M. Punch row (x: 196..430, y: 118..228) & idle[0] (x: 0..60, y: 0..117)
const chunSheet = await loadImage('public/assets/aistudio/chun_li_sprite_a70759d6.png');

const cleanCrop = (sx: number, sy: number, sw: number, sh: number, skipTop = 18) => {
  const c = createCanvas(sw, sh);
  const ctx = c.getContext('2d');
  ctx.drawImage(chunSheet, sx, sy, sw, sh, 0, 0, sw, sh);
  const d = ctx.getImageData(0, 0, sw, sh);
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const i = (y * sw + x) * 4;
      const r = d.data[i], g = d.data[i + 1], b = d.data[i + 2];
      if (y < skipTop || (r === 0 && g === 0 && b === 0) || (r === 112 && g === 72 && b === 24)) {
        d.data[i + 3] = 0;
      }
    }
  }
  ctx.putImageData(d, 0, 0);
  return c;
};

const chunMpClean = cleanCrop(196, 118, 235, 111, 18);
const chunIdleClean = cleanCrop(0, 0, 60, 117, 18);

// Anchor Chun-Li pose 0 centered at footMid=29.5 (rear boot at 0, front toe at 59),
// and keep pose 1 rear boot at the exact same x (anchorX = 29.5 from left edge of pose 1) for planted-foot lunge parity!
const chunPoses = [
  { x: 7, y: 30, w: 60, h: 74, anchorX: 29.5, label: `1. Startup (${move.startup}t) - Step-In Guard` },
  { x: 77, y: 34, w: 83, h: 71, anchorX: 29.5, label: `2. Active (${move.active}t) - Lunging Palm Thrust` },
  { x: 169, y: 30, w: 60, h: 74, anchorX: 29.5, label: `3. Recovery (${move.recovery}t) - Step-In Guard` },
];
const chunIdlePose = { x: 8, y: 35, w: 42, h: 75, anchorX: 20.5 };

// Build side-by-side 3-frame still comparison board
const panelW = 340;
const panelH = 290;
const bg = '#182831';
const headerBg = '#101b22';
const board = createCanvas(3 * panelW, 2 * panelH + 124);
const bctx = board.getContext('2d');
bctx.fillStyle = headerBg;
bctx.fillRect(0, 0, board.width, board.height);
bctx.fillStyle = '#f1f5f9';
bctx.font = 'bold 18px sans-serif';
bctx.fillText('Chun-Li  /  Super Street Fighter II M. Punch (3 frames)', 16, 25);
bctx.fillText(
  `Luscious Lorena  /  Gameplay attack1M (${move.startup}t startup, ${move.active}t active, ${move.recovery}t recovery)`,
  16,
  panelH + 61
);

const scC = 2.85;
const scL = 0.66;
const floorY = panelH - 18;
const centerOffset = 148; // shifts slightly left of center so wide forward lunge fits with clean margins

for (let i = 0; i < 3; i++) {
  const cp = chunPoses[i];
  const chunPanel = createCanvas(panelW, panelH);
  const cctx = chunPanel.getContext('2d');
  cctx.fillStyle = bg;
  cctx.fillRect(0, 0, panelW, panelH);
  cctx.imageSmoothingEnabled = false;
  cctx.drawImage(
    chunMpClean,
    cp.x, cp.y, cp.w, cp.h,
    Math.round(centerOffset - cp.anchorX * scC),
    Math.round(floorY - cp.h * scC),
    Math.round(cp.w * scC),
    Math.round(cp.h * scC)
  );
  cctx.strokeStyle = '#74b5be';
  cctx.lineWidth = 2;
  cctx.beginPath();
  cctx.moveTo(20, floorY + 2);
  cctx.lineTo(panelW - 20, floorY + 2);
  cctx.stroke();

  const lorenaPanel = createCanvas(panelW, panelH);
  const lctx = lorenaPanel.getContext('2d');
  lctx.fillStyle = bg;
  lctx.fillRect(0, 0, panelW, panelH);
  lctx.drawImage(
    frames[i],
    0, 0, w, h,
    Math.round(centerOffset - px * scL),
    Math.round(floorY - 374 * scL),
    Math.round(w * scL),
    Math.round(h * scL)
  );
  lctx.strokeStyle = '#74b5be';
  lctx.lineWidth = 2;
  lctx.beginPath();
  lctx.moveTo(20, floorY + 2);
  lctx.lineTo(panelW - 20, floorY + 2);
  lctx.stroke();

  bctx.drawImage(chunPanel, i * panelW, 36);
  bctx.drawImage(lorenaPanel, i * panelW, panelH + 72);
  bctx.fillStyle = '#e2e8f0';
  bctx.font = 'bold 14px sans-serif';
  bctx.fillText(cp.label, 14 + i * panelW, panelH * 2 + 96);
}

await writeFile('output/lorena-medium-punch-comparison.png', board.toBuffer('image/png'));

// Build side-by-side animated GIF: Idle -> M. Punch (startup/active/recovery) -> Idle
const gifW = 340;
const gifH = 310;
const gifFloor = 286;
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

  const cp = s.animId === 'attack1M' ? chunPoses[s.frame] : chunIdlePose;
  const cSrc = s.animId === 'attack1M' ? chunMpClean : chunIdleClean;

  gc.imageSmoothingEnabled = false;
  gc.drawImage(
    cSrc,
    cp.x, cp.y, cp.w, cp.h,
    Math.round(centerOffset - cp.anchorX * scC),
    Math.round(32 + gifFloor - cp.h * scC),
    Math.round(cp.w * scC),
    Math.round(cp.h * scC)
  );

  gc.imageSmoothingEnabled = true;
  if (s.animId === 'attack1M') {
    gc.drawImage(
      frames[s.frame],
      0, 0, w, h,
      Math.round(gifW + centerOffset - px * scL),
      Math.round(32 + gifFloor - 374 * scL),
      Math.round(w * scL),
      Math.round(h * scL)
    );
  } else {
    gc.drawImage(
      lorenaIdle0,
      0, 0, 384, 400,
      Math.round(gifW + centerOffset - 192 * scL),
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
  gc.fillText(`Stand -> M. Punch (${s.phase}) -> Stand  /  Half speed`, 16, gifH + 54);
  const fpath = `output/lorena-mpunch-gif-frame-${String(k).padStart(2, '0')}.png`;
  await writeFile(fpath, gf.toBuffer('image/png'));
  gifFramePaths.push(fpath);
}

execFileSync('convert', [
  '-delay', '6',
  '-loop', '0',
  ...gifFramePaths,
  'output/lorena-medium-punch.gif',
]);

await writeFile(
  'output/lorena-medium-punch-review.json',
  JSON.stringify(
    {
      atlasMatchesGameplayAndInspector: true,
      mirrored: true,
      noClipping: true,
      frame2EqualsFrame0: true,
      rearFootLocked: Math.abs(bounds[0].rearFoot - bounds[1].rearFoot) <= 2,
      cellSize2x: { width: w, height: h, footPivotX: px, footPivotY: py },
      timing: { startup: move.startup, active: move.active, recovery: move.recovery, totalTicks },
      hitbox: move.hitbox,
      damage: move.damage,
      hitVerifiedBothDirectionsMidAndTipOnFrame1: true,
      bounds,
    },
    null,
    2
  ) + '\n'
);

console.log('Lorena M. Punch verification passed:', { bounds, hitbox: move.hitbox, damage: move.damage });
