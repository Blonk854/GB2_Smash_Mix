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

const meta = animationFor('lorena', 'attack1H');
assert.equal(meta.frameCount, 3, 'Lorena attack1H must have 3 frames');
assert.equal(meta.frameWidth, 224, 'Lorena attack1H logical width must be 224');
assert.equal(meta.frameHeight, 200, 'Lorena attack1H logical height must be 200');

const w = meta.frameWidth * 2;
const h = meta.frameHeight * 2;
const px = meta.footPivotX * 2;
const py = meta.footPivotY * 2;

const hpSrc = await loadImage('public/assets/animations/lorena/heavy-punch.png');
const standIdleSrc = await loadImage('public/assets/animations/lorena/idle.png');
assert.equal(hpSrc.width, w * 3);
assert.equal(hpSrc.height, h);

const bytes = (c: Canvas) => Buffer.from(c.getContext('2d').getImageData(0, 0, w, h).data);

const drawExpected = (img: Image, frameIdx: number, cw = w) => {
  const c = createCanvas(cw, h);
  c.getContext('2d').drawImage(img, frameIdx * cw, 0, cw, h, 0, 0, cw, h);
  return c;
};

const frames: Canvas[] = [];
const bounds: Array<{ frame: number; left: number; top: number; right: number; bottom: number; rearFoot: number; frontFoot: number }> = [];

for (let i = 0; i < 3; i++) {
  const expected = drawExpected(hpSrc, i);
  const game = createCanvas(w, h);
  const inspector = createCanvas(w, h);
  spriteRegistry.drawSpriteFrame(
    game.getContext('2d') as unknown as CanvasRenderingContext2D,
    'lorena',
    'attack1H',
    i,
    px,
    py,
    1,
    2
  );
  renderCharacterInspectorFrame(inspector as unknown as HTMLCanvasElement, 'lorena', 'attack1H', i, false, 2);
  assert(bytes(expected).equals(bytes(game)), `Game attack1H frame ${i} differs from painted atlas`);
  assert(bytes(expected).equals(bytes(inspector)), `Inspector attack1H frame ${i} differs from painted atlas`);

  const flipped = createCanvas(w, h);
  const ref = createCanvas(w, h);
  const rc = ref.getContext('2d');
  rc.translate(w, 0);
  rc.scale(-1, 1);
  rc.drawImage(expected, 0, 0);
  spriteRegistry.drawSpriteFrame(
    flipped.getContext('2d') as unknown as CanvasRenderingContext2D,
    'lorena',
    'attack1H',
    i,
    w - px,
    py,
    -1,
    2
  );
  assert(bytes(flipped).equals(bytes(ref)), `Mirrored attack1H frame ${i} differs`);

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
  for (let y = bottom - 32; y <= bottom; y++) {
    for (let x = 0; x < w; x++) {
      if (p[(y * w + x) * 4 + 3] < 32) continue;
      rearFoot = Math.min(rearFoot, x);
      frontFoot = Math.max(frontFoot, x);
    }
  }
  assert(left > 0 && top > 0 && right < w - 1 && bottom < h - 1, `Clipped attack1H frame ${i}`);
  bounds.push({ frame: i, left, top, right, bottom, rearFoot, frontFoot });
  frames.push(game);
}

assert(bytes(frames[0]).equals(bytes(frames[2])), 'attack1H frame 2 must equal frame 0');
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

const move = CHARACTERS.lorena.moves.a1H;
const totalTicks = move.startup + move.active + move.recovery;
const trace: Array<{ animId: string; frame: number; phase: string }> = [];

// Verify 60 Hz whiff timing & exact frame sync in both facing directions with neutral L
for (const facing of [1, -1] as const) {
  const state = makeFixture();
  const [lorena, opp] = state.fighters;
  lorena.x = 500;
  opp.x = lorena.x + facing * 340;
  const empty = createEmptyInput();
  const press = { ...empty, a1H: true };

  for (let i = 0; i < 6; i++) {
    stepMatch(state, empty, empty);
    assert.equal(lorena.animId, 'idle');
    if (facing === 1) trace.push({ animId: 'idle', frame: 0, phase: 'idle' });
  }

  for (let t = 0; t < totalTicks; t++) {
    stepMatch(state, t === 0 ? press : empty, empty);
    assert.equal(lorena.state, 'ATTACK', `Tick ${t} facing ${facing} should be ATTACK`);
    assert.equal(lorena.animId, 'attack1H', `Tick ${t} facing ${facing} should be attack1H`);
    const sf = lorena.stateFrame;
    const expectedFrame: number = sf < move.startup ? 0 : sf < move.startup + move.active ? 1 : 2;
    assert.equal(
      lorena.animFrame,
      expectedFrame,
      `Tick ${t} (stateFrame=${sf}) expected frame ${expectedFrame}, got ${lorena.animFrame}`
    );
    if (facing === 1) {
      const phase = expectedFrame === 0 ? 'startup' : expectedFrame === 1 ? 'active' : 'recovery';
      trace.push({ animId: 'attack1H', frame: lorena.animFrame, phase });
    }
  }

  for (let i = 0; i < 6; i++) {
    stepMatch(state, empty, empty);
    assert.equal(lorena.state, 'IDLE');
    assert.equal(lorena.animId, 'idle');
    if (facing === 1) trace.push({ animId: 'idle', frame: 0, phase: 'idle' });
  }
}

// Verify hit detection connects during active frame 1 in both directions at mid & tip range
for (const facing of [1, -1] as const) {
  for (const dist of [92, 128]) {
    const state = makeFixture();
    const [lorena, opp] = state.fighters;
    lorena.x = 500;
    opp.x = lorena.x + facing * dist;
    const startHp = opp.health;
    const empty = createEmptyInput();
    let hitFrame = -1;

    for (let t = 0; t < totalTicks + 2; t++) {
      stepMatch(state, t === 0 ? { ...empty, a1H: true } : empty, empty);
      if (opp.health < startHp && hitFrame < 0) {
        hitFrame = lorena.animFrame;
        break;
      }
    }
    assert.equal(startHp - opp.health, move.damage, `attack1H must deal ${move.damage} dmg facing=${facing} dist=${dist}`);
    assert.equal(hitFrame, 1, `attack1H must connect on frame 1 facing=${facing} dist=${dist}, got ${hitFrame}`);
  }
}

// Export hitbox overlay on active frame 1
const hbCanvas = createCanvas(w, h);
const hctx = hbCanvas.getContext('2d');
hctx.fillStyle = '#182831';
hctx.fillRect(0, 0, w, h);
hctx.drawImage(frames[1], 0, 0);
const hbToCell = (val: number) => ((val * VISUAL_HITBOX_SCALE) / CHARACTERS.lorena.spriteScale) * 2;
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
await writeFile('output/lorena-heavy-punch-hitbox.png', hbCanvas.toBuffer('image/png'));

// Clean Chun-Li Standing H. Punch box (x: 432..652, y: 118..228) & idle[0] (x: 0..60, y: 0..117)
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

const chunHpClean = cleanCrop(432, 118, 221, 111, 18);
const chunIdleClean = cleanCrop(0, 0, 60, 117, 18);

// Anchor pose 0 at foot midpoint (28.5), lock pose 1 rear boot to same x (both rear boots start at local x=0!)
const chunPoses = [
  { x: 6, y: 29, w: 60, h: 74, anchorX: 28.5, label: `1. Startup (${move.startup}t) - Coiled Chamber` },
  { x: 74, y: 38, w: 76, h: 67, anchorX: 28.5, label: `2. Active (${move.active}t) - Back-Turned Heavy Punch` },
  { x: 158, y: 29, w: 60, h: 74, anchorX: 28.5, label: `3. Recovery (${move.recovery}t) - Coiled Chamber` },
];
const chunIdlePose = { x: 8, y: 35, w: 42, h: 75, anchorX: 20.5 };

// Side-by-side 3-frame still comparison board
const panelW = 350;
const panelH = 290;
const bg = '#182831';
const headerBg = '#101b22';
const board = createCanvas(3 * panelW, 2 * panelH + 124);
const bctx = board.getContext('2d');
bctx.fillStyle = headerBg;
bctx.fillRect(0, 0, board.width, board.height);
bctx.fillStyle = '#f1f5f9';
bctx.font = 'bold 18px sans-serif';
bctx.fillText('Chun-Li  /  Super Street Fighter II H. Punch (3 frames)', 16, 25);
bctx.fillText(
  `Luscious Lorena  /  Gameplay attack1H (Neutral/Back + L · ${move.startup}t / ${move.active}t / ${move.recovery}t)`,
  16,
  panelH + 61
);

const scC = 2.85;
const scL = 0.66;
const floorY = panelH - 18;
const panelCenter = Math.round(panelW * 0.44);

for (let i = 0; i < 3; i++) {
  const cp = chunPoses[i];
  const chunPanel = createCanvas(panelW, panelH);
  const cctx = chunPanel.getContext('2d');
  cctx.fillStyle = bg;
  cctx.fillRect(0, 0, panelW, panelH);
  cctx.imageSmoothingEnabled = false;
  cctx.drawImage(
    chunHpClean,
    cp.x, cp.y, cp.w, cp.h,
    Math.round(panelCenter - cp.anchorX * scC),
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
    Math.round(panelCenter - px * scL),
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

await writeFile('output/lorena-heavy-punch-comparison.png', board.toBuffer('image/png'));

// Side-by-side animated GIF: Idle -> Standing H. Punch -> Idle
const gifW = 340;
const gifH = 310;
const gifFloor = 286;
const gifCenter = Math.round(gifW * 0.43);
const gifFramePaths: string[] = [];
const lorenaIdle0 = drawExpected(standIdleSrc, 0, 384);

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

  const cp = s.animId === 'attack1H' ? chunPoses[s.frame] : chunIdlePose;
  const cSrc = s.animId === 'attack1H' ? chunHpClean : chunIdleClean;

  gc.imageSmoothingEnabled = false;
  gc.drawImage(
    cSrc,
    cp.x, cp.y, cp.w, cp.h,
    Math.round(gifCenter - cp.anchorX * scC),
    Math.round(32 + gifFloor - cp.h * scC),
    Math.round(cp.w * scC),
    Math.round(cp.h * scC)
  );

  const isAtk = s.animId === 'attack1H';
  const lCanvas = isAtk ? frames[s.frame] : lorenaIdle0;
  const lW = isAtk ? w : 384;
  gc.imageSmoothingEnabled = true;
  gc.drawImage(
    lCanvas,
    0, 0, lW, h,
    Math.round(gifW + gifCenter - px * scL),
    Math.round(32 + gifFloor - 374 * scL),
    Math.round(lW * scL),
    Math.round(h * scL)
  );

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
  gc.fillText(`Stand -> Standing H. Punch (${s.phase}) -> Stand  /  Half speed`, 16, gifH + 54);
  const fpath = `output/lorena-hpunch-gif-frame-${String(k).padStart(2, '0')}.png`;
  await writeFile(fpath, gf.toBuffer('image/png'));
  gifFramePaths.push(fpath);
}

execFileSync('convert', [
  '-delay', '4',
  '-loop', '0',
  ...gifFramePaths,
  'output/lorena-heavy-punch.gif',
]);

await writeFile(
  'output/lorena-heavy-punch-review.json',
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

console.log('Lorena Standing H. Punch verification passed:', { bounds, hitbox: move.hitbox, damage: move.damage });
