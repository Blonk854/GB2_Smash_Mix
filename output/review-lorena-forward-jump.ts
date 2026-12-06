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
const { GROUND_Y } = await import('../src/game/engine/constants');

await spriteRegistry.ensureInitialized();
await mkdir('output', { recursive: true });

const fwdMeta = animationFor('lorena', 'forwardJump');
assert.equal(fwdMeta.frameCount, 7);
assert.equal(fwdMeta.frameDuration, 6);

const w = fwdMeta.frameWidth * 2;
const h = fwdMeta.frameHeight * 2;
const px = fwdMeta.footPivotX * 2;
const py = fwdMeta.footPivotY * 2;

const fwdSource = await loadImage('public/assets/animations/lorena/forward-jump.png');
assert.equal(fwdSource.width, w * 7);
assert.equal(fwdSource.height, h);
const jumpSource = await loadImage('public/assets/animations/lorena/jump.png');
const landSource = await loadImage('public/assets/animations/lorena/jump-land.png');

const bytes = (c: Canvas) => Buffer.from(c.getContext('2d').getImageData(0, 0, w, h).data);

const jumpCell0 = createCanvas(w, h);
jumpCell0.getContext('2d').drawImage(jumpSource, 0, 0, w, h, 0, 0, w, h);
const landCell0 = createCanvas(w, h);
landCell0.getContext('2d').drawImage(landSource, 0, 0, w, h, 0, 0, w, h);

const outFrames: Canvas[] = [];
const bounds: Array<{ frame: number; left: number; top: number; right: number; bottom: number }> = [];

for (let i = 0; i < 7; i++) {
  const expected = createCanvas(w, h);
  const game = createCanvas(w, h);
  const inspector = createCanvas(w, h);
  expected.getContext('2d').drawImage(fwdSource, i * w, 0, w, h, 0, 0, w, h);
  spriteRegistry.drawSpriteFrame(
    game.getContext('2d') as unknown as CanvasRenderingContext2D,
    'lorena',
    'forwardJump',
    i,
    px,
    py,
    1,
    2
  );
  renderCharacterInspectorFrame(inspector as unknown as HTMLCanvasElement, 'lorena', 'forwardJump', i, false, 2);

  assert(bytes(expected).equals(bytes(game)), `Game forwardJump frame ${i} differs from painted atlas`);
  assert(bytes(expected).equals(bytes(inspector)), `Inspector forwardJump frame ${i} differs from painted atlas`);
  if (i === 0 || i === 6) {
    assert(bytes(expected).equals(bytes(jumpCell0)), `forwardJump frame ${i} must match jump.png cell 0`);
  }

  const flipped = createCanvas(w, h);
  const ref = createCanvas(w, h);
  const rc = ref.getContext('2d');
  rc.translate(w, 0);
  rc.scale(-1, 1);
  rc.drawImage(expected, 0, 0);
  spriteRegistry.drawSpriteFrame(
    flipped.getContext('2d') as unknown as CanvasRenderingContext2D,
    'lorena',
    'forwardJump',
    i,
    w - px,
    py,
    -1,
    2
  );
  assert(bytes(flipped).equals(bytes(ref)), `Mirrored forwardJump frame ${i} differs`);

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
  assert(left > 0 && top > 0 && right < w - 1 && bottom < h - 1, `Clipped forwardJump frame ${i}`);
  bounds.push({ frame: i, left, top, right, bottom });
  outFrames.push(game);
}

function makeFixture() {
  const state = createMatchState('lorena', 'damian', 'medium');
  state.phase = 'FIGHTING';
  state.fighters.forEach((f) => {
    f.state = 'IDLE';
    f.invulnFrames = 0;
  });
  return state;
}

const arcSamples: Array<{ tick: number; xOffset: number; yOffset: number; animId: string; frame: number }> = [];
const frameHoldCounts = [0, 0, 0, 0, 0, 0, 0];

for (const facing of [1, -1] as const) {
  const state = makeFixture();
  const [lorena, opp] = state.fighters;
  lorena.x = 600;
  opp.x = lorena.x + facing * 300;
  const seenFrames: number[] = [];
  for (let tick = 0; tick < 60; tick++) {
    const fwdHold = tick === 0;
    const input = {
      ...createEmptyInput(),
      up: fwdHold,
      right: fwdHold && facing === 1,
      left: fwdHold && facing === -1,
    };
    stepMatch(state, input, createEmptyInput());
    if (lorena.state === 'LAND') {
      assert.equal(lorena.y, GROUND_Y);
      assert.equal(lorena.animId, 'jumpLand');
      if (facing === 1) {
        arcSamples.push({
          tick,
          xOffset: lorena.x - 600,
          yOffset: 0,
          animId: 'jumpLand',
          frame: lorena.animFrame,
        });
      }
      break;
    }
    assert.equal(lorena.animId, 'forwardJump');
    assert.equal(lorena.facing, facing);
    assert(lorena.y < GROUND_Y);
    if (seenFrames[seenFrames.length - 1] !== lorena.animFrame) {
      seenFrames.push(lorena.animFrame);
    }
    if (facing === 1) {
      frameHoldCounts[lorena.animFrame]++;
      arcSamples.push({
        tick,
        xOffset: lorena.x - 600,
        yOffset: GROUND_Y - lorena.y,
        animId: 'forwardJump',
        frame: lorena.animFrame,
      });
    }
  }
  assert.deepEqual(seenFrames, [0, 1, 2, 3, 4, 5, 6], 'Forward jump must play all 7 flip frames in order');
  assert((lorena.x - 600) * facing > 200, 'Forward jump must displace fighter forward');
  for (let i = 0; i < 5; i++) stepMatch(state, createEmptyInput(), createEmptyInput());
  assert.equal(lorena.animId, 'idle', 'Must recover cleanly to idle after landing');
}

// Verify backward diagonal jump and neutral jump still keep their expected animations
{
  const state = makeFixture();
  const [lorena] = state.fighters;
  const empty = createEmptyInput();
  stepMatch(state, { ...empty, up: true, left: true }, empty);
  assert.equal(lorena.animId, 'jumpAscent');
}
{
  const state = makeFixture();
  const [lorena] = state.fighters;
  const empty = createEmptyInput();
  stepMatch(state, { ...empty, up: true }, empty);
  assert.equal(lorena.animId, 'neutralJump');
}

// Build still comparison board (Chun-Li top row vs Lorena bottom row)
const chunSheet = await loadImage('public/assets/aistudio/chun_li_sprite_a70759d6.png');
const chunClean = createCanvas(460, 120);
const cc = chunClean.getContext('2d');
cc.drawImage(chunSheet, 850, 0, 460, 120, 0, 0, 460, 120);
const cd = cc.getImageData(0, 0, 460, 120);
for (let y = 0; y < 120; y++) {
  for (let x = 0; x < 460; x++) {
    const idx = (y * 460 + x) * 4;
    const r = cd.data[idx], g = cd.data[idx + 1], b = cd.data[idx + 2];
    if ((r === 0 && g === 0 && b === 0) || (r === 112 && g === 72 && b === 24)) {
      cd.data[idx + 3] = 0;
    }
  }
}
cc.putImageData(cd, 0, 0);

const chunPoses = [
  { x: 62, y: 17, w: 29, h: 95, label: '1. Lift' },
  { x: 100, y: 22, w: 52, h: 74, label: '2. Dive' },
  { x: 163, y: 24, w: 64, h: 77, label: '3. Diag invert' },
  { x: 236, y: 17, w: 31, h: 90, label: '4. Vertical invert' },
  { x: 275, y: 33, w: 63, h: 71, label: '5. Roll-out' },
  { x: 344, y: 39, w: 71, h: 63, label: '6. Open out' },
  { x: 422, y: 17, w: 29, h: 95, label: '7. High guard' },
];
const chunLandPose = { x: 8, y: 46, w: 43, h: 64 };

const panelW = 200;
const panelH = 240;
const bg = '#182831';
const headerBg = '#101b22';
const board = createCanvas(7 * panelW, 2 * panelH + 124);
const bctx = board.getContext('2d');
bctx.fillStyle = headerBg;
bctx.fillRect(0, 0, board.width, board.height);
bctx.fillStyle = '#f1f5f9';
bctx.font = 'bold 18px sans-serif';
bctx.fillText('Chun-Li  /  Super Street Fighter II Forward Jump', 16, 25);
bctx.fillText(
  `Luscious Lorena  /  Gameplay (${frameHoldCounts.join(' / ')} ticks at 60 Hz + 5 tick landing)`,
  16,
  panelH + 61
);

const scC = 2.2;
const scL = 0.53;

for (let i = 0; i < 7; i++) {
  const cp = chunPoses[i];
  const chunPanel = createCanvas(panelW, panelH);
  const cctx = chunPanel.getContext('2d');
  cctx.fillStyle = bg;
  cctx.fillRect(0, 0, panelW, panelH);
  cctx.imageSmoothingEnabled = false;
  cctx.drawImage(
    chunClean,
    cp.x, cp.y, cp.w, cp.h,
    Math.round(panelW / 2 - (cp.w * scC) / 2),
    Math.round(14 + (cp.y - 12) * scC),
    Math.round(cp.w * scC),
    Math.round(cp.h * scC)
  );

  const lorenaPanel = createCanvas(panelW, panelH);
  const lctx = lorenaPanel.getContext('2d');
  lctx.fillStyle = bg;
  lctx.fillRect(0, 0, panelW, panelH);
  lctx.drawImage(
    outFrames[i],
    0, 0, w, h,
    Math.round(panelW / 2 - w * 0.5 * scL),
    Math.round((panelH - h * scL) / 2),
    Math.round(w * scL),
    Math.round(h * scL)
  );

  bctx.drawImage(chunPanel, i * panelW, 36);
  bctx.drawImage(lorenaPanel, i * panelW, panelH + 72);
  bctx.fillStyle = '#e2e8f0';
  bctx.font = 'bold 14px sans-serif';
  bctx.fillText(cp.label, 14 + i * panelW, panelH * 2 + 96);
}

await writeFile('output/lorena-forward-jump-comparison.png', board.toBuffer('image/png'));

// Build side-by-side animated GIF traveling along Lorena's measured forward-jump arc at half speed
const gifW = 430;
const gifH = 410;
const gifFloor = 386;
const gifFramePaths: string[] = [];

const lastSample = arcSamples[arcSamples.length - 1];
const timeline = [
  ...arcSamples.filter((_, idx) => idx % 2 === 0),
  { tick: 90, xOffset: lastSample.xOffset, yOffset: 0, animId: 'jumpLand', frame: 0 },
  { tick: 91, xOffset: lastSample.xOffset, yOffset: 0, animId: 'jumpLand', frame: 0 },
  { tick: 92, xOffset: lastSample.xOffset, yOffset: 0, animId: 'jumpLand', frame: 0 },
];

for (let k = 0; k < timeline.length; k++) {
  const sample = timeline[k];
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

  // Subtle divider line between left and right fighters
  gc.strokeStyle = '#243b47';
  gc.lineWidth = 2;
  gc.beginPath();
  gc.moveTo(gifW, 32);
  gc.lineTo(gifW, 32 + gifH);
  gc.stroke();

  const xShift = 105 + sample.xOffset * 0.96;
  const yArc = sample.yOffset * 0.88;

  // Chun-Li pose matching state, keeping body center aligned smoothly over the forward arc
  const cp = sample.animId === 'jumpLand' ? chunLandPose : chunPoses[sample.frame];
  const scGifC = 2.25;
  const chunLandBottomY = 32 + gifFloor - cp.h * scGifC;
  const chunAirAnchorY = 32 + gifFloor - yArc - (112 - (cp.y + cp.h / 2)) * scGifC - (cp.h * scGifC) / 2;
  gc.imageSmoothingEnabled = false;
  gc.drawImage(
    chunClean,
    cp.x, cp.y, cp.w, cp.h,
    Math.round(xShift - (cp.w * scGifC) / 2),
    Math.round(sample.animId === 'jumpLand' ? chunLandBottomY : chunAirAnchorY),
    Math.round(cp.w * scGifC),
    Math.round(cp.h * scGifC)
  );

  // Lorena gameplay sprite matching state
  gc.imageSmoothingEnabled = true;
  const sprite = sample.animId === 'jumpLand' ? landCell0 : outFrames[sample.frame];
  const scGifL = 0.54;
  gc.drawImage(
    sprite,
    0, 0, w, h,
    Math.round(gifW + xShift - w * 0.5 * scGifL),
    Math.round(32 + gifFloor - yArc - 374 * scGifL),
    Math.round(w * scGifL),
    Math.round(h * scGifL)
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
  gc.fillText('Forward jump  /  Measured game arc at half speed', 16, gifH + 54);
  const fpath = `output/lorena-fwd-jump-gif-frame-${String(k).padStart(2, '0')}.png`;
  await writeFile(fpath, gf.toBuffer('image/png'));
  gifFramePaths.push(fpath);
}

execFileSync('convert', [
  '-delay', '7',
  '-loop', '0',
  ...gifFramePaths,
  'output/lorena-forward-jump.gif',
]);

await writeFile(
  'output/lorena-forward-jump-review.json',
  JSON.stringify(
    {
      atlasMatchesGameplayAndInspector: true,
      mirrored: true,
      noClipping: true,
      frameHoldTicks60Hz: frameHoldCounts,
      bounds,
    },
    null,
    2
  ) + '\n'
);

console.log('Lorena Forward Jump verification passed:', { frameHoldCounts, bounds });
