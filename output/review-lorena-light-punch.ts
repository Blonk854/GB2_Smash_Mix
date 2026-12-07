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

await spriteRegistry.ensureInitialized();
await mkdir('output', { recursive: true });

const lpMeta = animationFor('lorena', 'attack1L');
assert.equal(lpMeta.frameCount, 3, 'Lorena attack1L must have 3 frames');

const w = lpMeta.frameWidth * 2;
const h = lpMeta.frameHeight * 2;
const px = lpMeta.footPivotX * 2;
const py = lpMeta.footPivotY * 2;

const lpSrc = await loadImage('public/assets/animations/lorena/light-punch.png');
const standIdleSrc = await loadImage('public/assets/animations/lorena/idle.png');
assert.equal(lpSrc.width, w * 3);
assert.equal(lpSrc.height, h);

const bytes = (c: Canvas) => Buffer.from(c.getContext('2d').getImageData(0, 0, w, h).data);

const drawExpected = (img: Image, frameIdx: number) => {
  const c = createCanvas(w, h);
  c.getContext('2d').drawImage(img, frameIdx * w, 0, w, h, 0, 0, w, h);
  return c;
};

const frames: Canvas[] = [];
const bounds: Array<{ frame: number; left: number; top: number; right: number; bottom: number }> = [];

for (let i = 0; i < 3; i++) {
  const expected = drawExpected(lpSrc, i);
  const game = createCanvas(w, h);
  const inspector = createCanvas(w, h);
  spriteRegistry.drawSpriteFrame(
    game.getContext('2d') as unknown as CanvasRenderingContext2D,
    'lorena',
    'attack1L',
    i,
    px,
    py,
    1,
    2
  );
  renderCharacterInspectorFrame(inspector as unknown as HTMLCanvasElement, 'lorena', 'attack1L', i, false, 2);
  assert(bytes(expected).equals(bytes(game)), `Game attack1L frame ${i} differs from painted atlas`);
  assert(bytes(expected).equals(bytes(inspector)), `Inspector attack1L frame ${i} differs from painted atlas`);

  const flipped = createCanvas(w, h);
  const ref = createCanvas(w, h);
  const rc = ref.getContext('2d');
  rc.translate(w, 0);
  rc.scale(-1, 1);
  rc.drawImage(expected, 0, 0);
  spriteRegistry.drawSpriteFrame(
    flipped.getContext('2d') as unknown as CanvasRenderingContext2D,
    'lorena',
    'attack1L',
    i,
    w - px,
    py,
    -1,
    2
  );
  assert(bytes(flipped).equals(bytes(ref)), `Mirrored attack1L frame ${i} differs`);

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
  assert(left > 0 && top > 0 && right < w - 1 && bottom < h - 1, `Clipped attack1L frame ${i}`);
  bounds.push({ frame: i, left, top, right, bottom });
  frames.push(game);
}

assert(bytes(frames[0]).equals(bytes(frames[2])), 'attack1L frame 2 must equal frame 0');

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

const move = CHARACTERS.lorena.moves.a1L;
const totalTicks = move.startup + move.active + move.recovery;
const trace: Array<{ animId: string; frame: number; phase: string }> = [];

// Verify 60 Hz whiff timing & exact frame sync in both facing directions
for (const facing of [1, -1] as const) {
  const state = makeFixture();
  const [lorena, opp] = state.fighters;
  lorena.x = 500;
  opp.x = lorena.x + facing * 280;
  const empty = createEmptyInput();

  for (let i = 0; i < 4; i++) {
    stepMatch(state, empty, empty);
    assert.equal(lorena.animId, 'idle');
    if (facing === 1) trace.push({ animId: 'idle', frame: 0, phase: 'idle' });
  }

  const seenFrames: number[] = [];
  for (let t = 0; t < totalTicks; t++) {
    stepMatch(state, t === 0 ? { ...empty, a1L: true } : empty, empty);
    assert.equal(lorena.state, 'ATTACK', `Tick ${t} facing ${facing} should be ATTACK`);
    assert.equal(lorena.animId, 'attack1L', `Tick ${t} facing ${facing} should be attack1L`);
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
      trace.push({ animId: 'attack1L', frame: lorena.animFrame, phase });
    }
  }
  assert(seenFrames.includes(0) && seenFrames.includes(1) && seenFrames.includes(2), 'Must show all 3 frames');

  for (let i = 0; i < 5; i++) {
    stepMatch(state, empty, empty);
    assert.equal(lorena.state, 'IDLE');
    assert.equal(lorena.animId, 'idle');
    if (facing === 1) trace.push({ animId: 'idle', frame: 0, phase: 'idle' });
  }
}

// Verify hit detection connects during active frame 1 against standing opponent in both directions
for (const facing of [1, -1] as const) {
  const state = makeFixture();
  const [lorena, opp] = state.fighters;
  lorena.x = 500;
  opp.x = lorena.x + facing * 105;
  const startHp = opp.health;
  const empty = createEmptyInput();
  let hitFrame = -1;

  for (let t = 0; t < totalTicks + 2; t++) {
    stepMatch(state, t === 0 ? { ...empty, a1L: true } : empty, empty);
    if (opp.health < startHp && hitFrame < 0) {
      hitFrame = lorena.animFrame;
      break;
    }
  }
  assert(opp.health < startHp, `attack1L must hit standing opponent facing ${facing}`);
  assert.equal(hitFrame, 1, `attack1L must connect on frame 1 (facing ${facing}), got frame ${hitFrame}`);
}

// Clean Chun-Li L. Punch row (x: 0..195, y: 118..229) & idle[0] (x: 0..60, y: 0..117)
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

const chunLpClean = cleanCrop(0, 118, 195, 111, 18);
const chunIdleClean = cleanCrop(0, 0, 60, 117, 18);

const chunPoses = [
  { x: 5, y: 26, w: 59, h: 78, footMid: 24.5, label: '1. Startup (4t) - Open Palm' },
  { x: 72, y: 19, w: 51, h: 85, footMid: 26.0, label: '2. Active (3t) - Rising Snap' },
  { x: 133, y: 26, w: 59, h: 78, footMid: 24.5, label: '3. Recovery (7t) - Open Palm' },
];
const chunIdlePose = { x: 8, y: 35, w: 42, h: 75, footMid: 20.5 };

// Build side-by-side 3-frame still comparison board
const panelW = 300;
const panelH = 290;
const bg = '#182831';
const headerBg = '#101b22';
const board = createCanvas(3 * panelW, 2 * panelH + 124);
const bctx = board.getContext('2d');
bctx.fillStyle = headerBg;
bctx.fillRect(0, 0, board.width, board.height);
bctx.fillStyle = '#f1f5f9';
bctx.font = 'bold 18px sans-serif';
bctx.fillText('Chun-Li  /  Super Street Fighter II L. Punch (3 frames)', 16, 25);
bctx.fillText(
  `Luscious Lorena  /  Gameplay attack1L (${move.startup}t startup, ${move.active}t active, ${move.recovery}t recovery)`,
  16,
  panelH + 61
);

const scC = 2.85;
const scL = 0.66;
const floorY = panelH - 18;

for (let i = 0; i < 3; i++) {
  const cp = chunPoses[i];
  const chunPanel = createCanvas(panelW, panelH);
  const cctx = chunPanel.getContext('2d');
  cctx.fillStyle = bg;
  cctx.fillRect(0, 0, panelW, panelH);
  cctx.imageSmoothingEnabled = false;
  cctx.drawImage(
    chunLpClean,
    cp.x, cp.y, cp.w, cp.h,
    Math.round(panelW / 2 - cp.footMid * scC),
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
    Math.round(panelW / 2 - 192 * scL),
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

await writeFile('output/lorena-light-punch-comparison.png', board.toBuffer('image/png'));

// Build side-by-side animated GIF: Idle -> L. Punch (startup/active/recovery) -> Idle
const gifW = 280;
const gifH = 310;
const gifFloor = 286;
const gifFramePaths: string[] = [];
const lorenaIdle0 = drawExpected(standIdleSrc, 0);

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

  const cp = s.animId === 'attack1L' ? chunPoses[s.frame] : chunIdlePose;
  const cSrc = s.animId === 'attack1L' ? chunLpClean : chunIdleClean;

  gc.imageSmoothingEnabled = false;
  gc.drawImage(
    cSrc,
    cp.x, cp.y, cp.w, cp.h,
    Math.round(gifW / 2 - cp.footMid * scC),
    Math.round(32 + gifFloor - cp.h * scC),
    Math.round(cp.w * scC),
    Math.round(cp.h * scC)
  );

  const lCanvas = s.animId === 'attack1L' ? frames[s.frame] : lorenaIdle0;
  gc.imageSmoothingEnabled = true;
  gc.drawImage(
    lCanvas,
    0, 0, w, h,
    Math.round(gifW + gifW / 2 - 192 * scL),
    Math.round(32 + gifFloor - 374 * scL),
    Math.round(w * scL),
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
  gc.fillText(`Stand -> L. Punch (${s.phase}) -> Stand  /  Half speed`, 16, gifH + 54);
  const fpath = `output/lorena-lpunch-gif-frame-${String(k).padStart(2, '0')}.png`;
  await writeFile(fpath, gf.toBuffer('image/png'));
  gifFramePaths.push(fpath);
}

execFileSync('convert', [
  '-delay', '6',
  '-loop', '0',
  ...gifFramePaths,
  'output/lorena-light-punch.gif',
]);

await writeFile(
  'output/lorena-light-punch-review.json',
  JSON.stringify(
    {
      atlasMatchesGameplayAndInspector: true,
      mirrored: true,
      noClipping: true,
      frame2EqualsFrame0: true,
      timing: { startup: move.startup, active: move.active, recovery: move.recovery, totalTicks },
      hitVerifiedBothDirectionsOnFrame1: true,
      bounds,
    },
    null,
    2
  ) + '\n'
);

console.log('Lorena L. Punch verification passed:', { bounds });
