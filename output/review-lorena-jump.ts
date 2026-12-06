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

const jumpMeta = animationFor('lorena', 'neutralJump');
assert.equal(jumpMeta.frameCount, 2);
const landMeta = animationFor('lorena', 'jumpLand');
assert.equal(landMeta.frameCount, 1);

const w = jumpMeta.frameWidth * 2;
const h = jumpMeta.frameHeight * 2;
const px = jumpMeta.footPivotX * 2;
const py = jumpMeta.footPivotY * 2;

const jumpSource = await loadImage('public/assets/animations/lorena/jump.png');
assert.equal(jumpSource.width, w * 2);
assert.equal(jumpSource.height, h);
const landSource = await loadImage('public/assets/animations/lorena/jump-land.png');
assert.equal(landSource.width, w);
assert.equal(landSource.height, h);

const bytes = (c: Canvas) => Buffer.from(c.getContext('2d').getImageData(0, 0, w, h).data);

const checkAtlasParity = (animId: 'neutralJump' | 'jumpLand', srcImg: Image, frameCount: number) => {
  const outFrames: Canvas[] = [];
  const bounds: Array<{ frame: number; left: number; top: number; right: number; bottom: number }> = [];
  for (let i = 0; i < frameCount; i++) {
    const expected = createCanvas(w, h);
    const game = createCanvas(w, h);
    const inspector = createCanvas(w, h);
    expected.getContext('2d').drawImage(srcImg, i * w, 0, w, h, 0, 0, w, h);
    spriteRegistry.drawSpriteFrame(
      game.getContext('2d') as unknown as CanvasRenderingContext2D,
      'lorena',
      animId,
      i,
      px,
      py,
      1,
      2
    );
    renderCharacterInspectorFrame(inspector as unknown as HTMLCanvasElement, 'lorena', animId, i, false, 2);
    assert(bytes(expected).equals(bytes(game)), `Game ${animId} frame ${i} differs from painted atlas`);
    assert(bytes(expected).equals(bytes(inspector)), `Inspector ${animId} frame ${i} differs from painted atlas`);

    const flipped = createCanvas(w, h);
    const ref = createCanvas(w, h);
    const rc = ref.getContext('2d');
    rc.translate(w, 0);
    rc.scale(-1, 1);
    rc.drawImage(expected, 0, 0);
    spriteRegistry.drawSpriteFrame(
      flipped.getContext('2d') as unknown as CanvasRenderingContext2D,
      'lorena',
      animId,
      i,
      w - px,
      py,
      -1,
      2
    );
    assert(bytes(flipped).equals(bytes(ref)), `Mirrored ${animId} frame ${i} differs`);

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
    assert(left > 0 && top > 0 && right < w - 1 && bottom < h - 1, `Clipped ${animId} frame ${i}`);
    bounds.push({ frame: i, left, top, right, bottom });
    outFrames.push(game);
  }
  return { outFrames, bounds };
};

const { outFrames: jumpFrames, bounds: jumpBounds } = checkAtlasParity('neutralJump', jumpSource, 2);
const { outFrames: landFrames, bounds: landBounds } = checkAtlasParity('jumpLand', landSource, 1);

// Verify gameplay neutralJump physics, arc sequence [0, 1, 0], landing squat -> idle, and air-normal resumption
function makeFixture() {
  const state = createMatchState('lorena', 'damian', 'medium');
  state.phase = 'FIGHTING';
  state.fighters.forEach((f) => {
    f.state = 'IDLE';
    f.invulnFrames = 0;
  });
  return state;
}

const arcSamples: Array<{ tick: number; yOffset: number; animId: string; frame: number }> = [];
const frameHoldCounts = [0, 0, 0]; // [rise, tuck, descend]

for (const facing of [1, -1] as const) {
  const state = makeFixture();
  const [lorena, opp] = state.fighters;
  lorena.x = 600;
  opp.x = lorena.x + facing * 250;
  const poses: number[] = [];
  let stage = 0;
  for (let tick = 0; tick < 60; tick++) {
    stepMatch(state, { ...createEmptyInput(), up: tick === 0 }, createEmptyInput());
    assert.equal(lorena.x, 600);
    assert.equal(lorena.facing, facing);
    if (lorena.state === 'LAND') {
      assert.equal(lorena.y, GROUND_Y);
      assert.equal(lorena.animId, 'jumpLand');
      if (facing === 1) {
        arcSamples.push({ tick, yOffset: 0, animId: 'jumpLand', frame: lorena.animFrame });
      }
      break;
    }
    assert.equal(lorena.animId, 'neutralJump');
    assert(lorena.y < GROUND_Y);
    if (poses[poses.length - 1] !== lorena.animFrame) {
      poses.push(lorena.animFrame);
      stage = poses.length - 1;
    }
    if (facing === 1) {
      frameHoldCounts[stage]++;
      arcSamples.push({ tick, yOffset: GROUND_Y - lorena.y, animId: 'neutralJump', frame: lorena.animFrame });
    }
  }
  assert.deepEqual(poses, [0, 1, 0], 'Neutral jump must play [Extended, Tuck, Extended]');
  for (let i = 0; i < 5; i++) stepMatch(state, createEmptyInput(), createEmptyInput());
  assert.equal(lorena.animId, 'idle', 'Must recover cleanly to idle after landing');
}

// Verify diagonal jump keeps jumpAscent/jumpApex/jumpDescent and air normal on neutral jump resumes neutralJump
{
  const state = makeFixture();
  const [lorena] = state.fighters;
  const empty = createEmptyInput();
  stepMatch(state, { ...empty, up: true, right: true }, empty);
  assert.equal(lorena.animId, 'jumpAscent');
}
{
  const state = makeFixture();
  const [lorena] = state.fighters;
  const empty = createEmptyInput();
  stepMatch(state, { ...empty, up: true }, empty);
  assert.equal(lorena.animId, 'neutralJump');
  stepMatch(state, { ...empty, a1L: true }, empty);
  assert.equal(lorena.animId, 'airAttack1');
  for (let i = 0; i < 32 && lorena.state === 'ATTACK'; i++) stepMatch(state, empty, empty);
  assert.equal(lorena.state, 'JUMP');
  assert.equal(lorena.animId, 'neutralJump');
}

// Build still comparison board (Chun-Li top row vs Lorena bottom row)
const chunSheet = await loadImage('public/assets/aistudio/chun_li_sprite_a70759d6.png');
const chunClean = createCanvas(180, 120);
const cc = chunClean.getContext('2d');
cc.drawImage(chunSheet, 675, 0, 180, 120, 0, 0, 180, 120);
const cd = cc.getImageData(0, 0, 180, 120);
for (let y = 0; y < 120; y++) {
  for (let x = 0; x < 180; x++) {
    const idx = (y * 180 + x) * 4;
    const r = cd.data[idx], g = cd.data[idx + 1], b = cd.data[idx + 2];
    if ((r === 0 && g === 0 && b === 0) || (r === 112 && g === 72 && b === 24)) {
      cd.data[idx + 3] = 0;
    }
  }
}
cc.putImageData(cd, 0, 0);

const chunPoses = [
  { x: 63, y: 17, w: 29, h: 95, label: 'High guard / extended' },
  { x: 98, y: 18, w: 35, h: 58, label: 'Low hands / apex tuck' },
  { x: 9, y: 46, w: 43, h: 64, label: 'Landing squat' },
];

const panelW = 240;
const panelH = 260;
const bg = '#182831';
const headerBg = '#101b22';
const board = createCanvas(3 * panelW, 2 * panelH + 124);
const bctx = board.getContext('2d');
bctx.fillStyle = headerBg;
bctx.fillRect(0, 0, board.width, board.height);
bctx.fillStyle = '#f1f5f9';
bctx.font = 'bold 18px sans-serif';
bctx.fillText('Chun-Li  /  Super Street Fighter II Jump', 16, 25);
bctx.fillText(
  `Luscious Lorena  /  Gameplay (${frameHoldCounts.join(' / ')} ticks at 60 Hz + 5 tick landing)`,
  16,
  panelH + 61
);

const lorenaCards = [
  { canvas: jumpFrames[0], yOff: 22 },
  { canvas: jumpFrames[1], yOff: 22 },
  { canvas: landFrames[0], yOff: 32 },
];

for (let i = 0; i < 3; i++) {
  const cp = chunPoses[i];
  const chunPanel = createCanvas(panelW, panelH);
  const cctx = chunPanel.getContext('2d');
  cctx.fillStyle = bg;
  cctx.fillRect(0, 0, panelW, panelH);
  cctx.imageSmoothingEnabled = false;
  const scC = 2.35;
  const cy = i === 2 ? panelH - 18 - cp.h * scC : 20;
  cctx.drawImage(
    chunClean,
    cp.x, cp.y, cp.w, cp.h,
    Math.round(panelW / 2 - (cp.w * scC) / 2),
    Math.round(cy),
    Math.round(cp.w * scC),
    Math.round(cp.h * scC)
  );
  if (i === 2) {
    cctx.strokeStyle = '#74b5be';
    cctx.lineWidth = 2;
    cctx.beginPath();
    cctx.moveTo(16, panelH - 16);
    cctx.lineTo(panelW - 16, panelH - 16);
    cctx.stroke();
  }

  const lorenaPanel = createCanvas(panelW, panelH);
  const lctx = lorenaPanel.getContext('2d');
  lctx.fillStyle = bg;
  lctx.fillRect(0, 0, panelW, panelH);
  const lc = lorenaCards[i];
  lctx.drawImage(
    lc.canvas,
    0, 0, w, h,
    Math.round(panelW / 2 - w * 0.5 * 0.56),
    i === 2 ? Math.round(panelH - 18 - 374 * 0.56) : lc.yOff,
    Math.round(w * 0.56),
    Math.round(h * 0.56)
  );
  if (i === 2) {
    lctx.strokeStyle = '#74b5be';
    lctx.lineWidth = 2;
    lctx.beginPath();
    lctx.moveTo(16, panelH - 16);
    lctx.lineTo(panelW - 16, panelH - 16);
    lctx.stroke();
  }

  bctx.drawImage(chunPanel, i * panelW, 36);
  bctx.drawImage(lorenaPanel, i * panelW, panelH + 72);
  bctx.fillStyle = '#e2e8f0';
  bctx.font = 'bold 15px sans-serif';
  bctx.fillText(cp.label, 16 + i * panelW, panelH * 2 + 96);
}

await writeFile('output/lorena-jump-comparison.png', board.toBuffer('image/png'));

// Build side-by-side animated GIF along Lorena's measured game arc at half speed (sample every 2nd tick + hold landing + brief idle pause)
const gifW = 260;
const gifH = 380;
const gifFloor = 358;
const gifFramePaths: string[] = [];

const timeline = [
  ...arcSamples.filter((_, idx) => idx % 2 === 0),
  { tick: 90, yOffset: 0, animId: 'jumpLand', frame: 0 },
  { tick: 91, yOffset: 0, animId: 'jumpLand', frame: 0 },
  { tick: 92, yOffset: 0, animId: 'jumpLand', frame: 0 },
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

  // Chun-Li pose matching state
  const cp = sample.animId === 'jumpLand' ? chunPoses[2] : chunPoses[sample.frame];
  const scC = 2.35;
  const yArc = sample.yOffset * 0.92;
  gc.imageSmoothingEnabled = false;
  gc.drawImage(
    chunClean,
    cp.x, cp.y, cp.w, cp.h,
    Math.round(gifW / 2 - (cp.w * scC) / 2),
    Math.round(32 + gifFloor - yArc - cp.h * scC),
    Math.round(cp.w * scC),
    Math.round(cp.h * scC)
  );

  // Lorena gameplay sprite matching state
  gc.imageSmoothingEnabled = true;
  const sprite = sample.animId === 'jumpLand' ? landFrames[0] : jumpFrames[sample.frame];
  const scL = 0.56;
  gc.drawImage(
    sprite,
    0, 0, w, h,
    Math.round(gifW + gifW / 2 - w * 0.5 * scL),
    Math.round(32 + gifFloor - yArc - 374 * scL),
    Math.round(w * scL),
    Math.round(h * scL)
  );

  gc.strokeStyle = '#74b5be';
  gc.lineWidth = 2;
  gc.beginPath();
  gc.moveTo(14, 32 + gifFloor + 2);
  gc.lineTo(gifW - 14, 32 + gifFloor + 2);
  gc.moveTo(gifW + 14, 32 + gifFloor + 2);
  gc.lineTo(gifW * 2 - 14, 32 + gifFloor + 2);
  gc.stroke();

  gc.fillStyle = '#cbd5e1';
  gc.font = '14px sans-serif';
  gc.fillText('Neutral jump  /  Measured game arc at half speed', 16, gifH + 54);
  const fpath = `output/lorena-jump-gif-frame-${String(k).padStart(2, '0')}.png`;
  await writeFile(fpath, gf.toBuffer('image/png'));
  gifFramePaths.push(fpath);
}

execFileSync('convert', [
  '-delay', '7',
  '-loop', '0',
  ...gifFramePaths,
  'output/lorena-jump.gif',
]);

await writeFile(
  'output/lorena-jump-review.json',
  JSON.stringify(
    {
      atlasMatchesGameplayAndInspector: true,
      mirrored: true,
      noClipping: true,
      frameHoldTicks60Hz: frameHoldCounts,
      jumpBounds,
      landBounds,
    },
    null,
    2
  ) + '\n'
);

console.log('Lorena Jump verification passed:', { frameHoldCounts, jumpBounds, landBounds });
