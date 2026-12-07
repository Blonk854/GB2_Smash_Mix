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

await spriteRegistry.ensureInitialized();
await mkdir('output', { recursive: true });

const downMeta = animationFor('lorena', 'crouchDown');
const idleMeta = animationFor('lorena', 'crouchIdle');
const upMeta = animationFor('lorena', 'crouchUp');
assert.equal(downMeta.frameCount, 2);
assert.equal(idleMeta.frameCount, 1);
assert.equal(upMeta.frameCount, 2);

const w = idleMeta.frameWidth * 2;
const h = idleMeta.frameHeight * 2;
const px = idleMeta.footPivotX * 2;
const py = idleMeta.footPivotY * 2;

const crouchSrc = await loadImage('public/assets/animations/lorena/crouch.png');
const crouchDownSrc = await loadImage('public/assets/animations/lorena/crouch-down.png');
const landSrc = await loadImage('public/assets/animations/lorena/jump-land.png');
const standIdleSrc = await loadImage('public/assets/animations/lorena/idle.png');
assert.equal(crouchSrc.width, w);
assert.equal(crouchSrc.height, h);
assert.equal(crouchDownSrc.width, w * 2);
assert.equal(crouchDownSrc.height, h);

const bytes = (c: Canvas) => Buffer.from(c.getContext('2d').getImageData(0, 0, w, h).data);

const drawExpected = (img: Image, frameIdx: number) => {
  const c = createCanvas(w, h);
  c.getContext('2d').drawImage(img, frameIdx * w, 0, w, h, 0, 0, w, h);
  return c;
};

const checkParity = (animId: 'crouchDown' | 'crouchIdle' | 'crouchUp', srcImg: Image, count: number, reverse = false) => {
  const frames: Canvas[] = [];
  const bounds: Array<{ frame: number; left: number; top: number; right: number; bottom: number }> = [];
  for (let i = 0; i < count; i++) {
    const atlasIdx = reverse ? count - 1 - i : i;
    const expected = drawExpected(srcImg, atlasIdx);
    const game = createCanvas(w, h);
    const inspector = createCanvas(w, h);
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
    frames.push(game);
  }
  return { frames, bounds };
};

const { frames: downFrames, bounds: downBounds } = checkParity('crouchDown', crouchDownSrc, 2);
const { frames: crouchFrames, bounds: crouchBounds } = checkParity('crouchIdle', crouchSrc, 1);
const { frames: upFrames } = checkParity('crouchUp', crouchDownSrc, 2, true);
assert(bytes(downFrames[0]).equals(bytes(drawExpected(landSrc, 0))), 'crouchDown[0] must equal jumpLand[0]');
assert(bytes(downFrames[1]).equals(bytes(crouchFrames[0])), 'crouchDown[1] must equal crouchIdle[0]');
assert(bytes(upFrames[0]).equals(bytes(crouchFrames[0])), 'crouchUp[0] must equal crouchIdle[0]');
assert(bytes(upFrames[1]).equals(bytes(downFrames[0])), 'crouchUp[1] must equal crouchDown[0]');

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

const trace: Array<{ animId: string; frame: number }> = [];

for (const facing of [1, -1] as const) {
  const state = makeFixture();
  const [lorena, opp] = state.fighters;
  lorena.x = 600;
  opp.x = lorena.x + facing * 250;
  const empty = createEmptyInput();

  for (let i = 0; i < 6; i++) {
    stepMatch(state, empty, empty);
    assert.equal(lorena.animId, 'idle');
    if (facing === 1 && i < 4) trace.push({ animId: 'idle', frame: 0 });
  }
  for (let i = 0; i < 14; i++) {
    stepMatch(state, { ...empty, down: true }, empty);
    if (i < 6) {
      assert.equal(lorena.state, 'CROUCH_DOWN');
      assert.equal(lorena.animId, 'crouchDown');
      assert.equal(lorena.animFrame, i < 2 ? 0 : 1);
    } else {
      assert.equal(lorena.state, 'CROUCH');
      assert.equal(lorena.animId, 'crouchIdle');
      assert.equal(lorena.animFrame, 0);
    }
    if (facing === 1) trace.push({ animId: lorena.animId, frame: lorena.animFrame });
  }
  for (let i = 0; i < 10; i++) {
    stepMatch(state, empty, empty);
    if (i < 6) {
      assert.equal(lorena.state, 'CROUCH_UP');
      assert.equal(lorena.animId, 'crouchUp');
      assert.equal(lorena.animFrame, i < 2 ? 0 : 1);
    } else {
      assert.equal(lorena.state, 'IDLE');
      assert.equal(lorena.animId, 'idle');
    }
    if (facing === 1) trace.push({ animId: lorena.animId, frame: lorena.animFrame });
  }

  // Test mid-transition crouch cancel continuity
  stepMatch(state, { ...empty, down: true }, empty);
  assert.equal(lorena.animId, 'crouchDown');
  assert.equal(lorena.animFrame, 0);
  stepMatch(state, empty, empty);
  assert.equal(lorena.animId, 'crouchUp');
  assert.equal(lorena.animFrame, 1, 'Releasing early must hold half-crouch seamlessly');
}

// Build still comparison board
const chunSheet = await loadImage('public/assets/aistudio/chun_li_sprite_a70759d6.png');
const chunClean = createCanvas(150, 120);
const cc = chunClean.getContext('2d');
cc.drawImage(chunSheet, 1300, 0, 150, 120, 0, 0, 150, 120);
const cd = cc.getImageData(0, 0, 150, 120);
for (let y = 0; y < 120; y++) {
  for (let x = 0; x < 150; x++) {
    const idx = (y * 150 + x) * 4;
    const r = cd.data[idx], g = cd.data[idx + 1], b = cd.data[idx + 2];
    if ((r === 0 && g === 0 && b === 0) || (r === 112 && g === 72 && b === 24)) {
      cd.data[idx + 3] = 0;
    }
  }
}
cc.putImageData(cd, 0, 0);

// Chun-Li idle frame 0 from x=0..60 for GIF cycle
const chunIdleClean = createCanvas(60, 120);
const cic = chunIdleClean.getContext('2d');
cic.drawImage(chunSheet, 0, 0, 60, 120, 0, 0, 60, 120);
const cid = cic.getImageData(0, 0, 60, 120);
for (let i = 0; i < cid.data.length; i += 4) {
  const r = cid.data[i], g = cid.data[i + 1], b = cid.data[i + 2];
  if ((r === 0 && g === 0 && b === 0) || (r === 112 && g === 72 && b === 24)) cid.data[i + 3] = 0;
}
cic.putImageData(cid, 0, 0);

const chunPoses = [
  { x: 13, y: 46, w: 43, h: 64, label: '1. Half-crouch transition' },
  { x: 66, y: 52, w: 42, h: 58, label: '2. Deep crouch idle' },
];

const panelW = 340;
const panelH = 260;
const bg = '#182831';
const headerBg = '#101b22';
const board = createCanvas(2 * panelW, 2 * panelH + 124);
const bctx = board.getContext('2d');
bctx.fillStyle = headerBg;
bctx.fillRect(0, 0, board.width, board.height);
bctx.fillStyle = '#f1f5f9';
bctx.font = 'bold 18px sans-serif';
bctx.fillText('Chun-Li  /  Super Street Fighter II Crouch', 16, 25);
bctx.fillText('Luscious Lorena  /  Gameplay (6-tick transition + 1-frame crouchIdle)', 16, panelH + 61);

const scC = 2.6;
const scL = 0.62;
const floorY = panelH - 18;

for (let i = 0; i < 2; i++) {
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
    downFrames[i],
    0, 0, w, h,
    Math.round(panelW / 2 - w * 0.5 * scL),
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

await writeFile('output/lorena-crouch-comparison.png', board.toBuffer('image/png'));

// Build side-by-side animated GIF: Stand -> Crouch Down -> Hold Crouch -> Stand Up -> Stand
const gifW = 260;
const gifH = 320;
const gifFloor = 296;
const gifFramePaths: string[] = [];
const lorenaIdle0 = drawExpected(standIdleSrc, 0);
const chunIdlePose = { x: 10, y: 27, w: 39, h: 83 };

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

  let cp = chunIdlePose;
  let cSrc = chunIdleClean;
  if (s.animId === 'crouchIdle' || (s.animId === 'crouchDown' && s.frame === 1) || (s.animId === 'crouchUp' && s.frame === 0)) {
    cp = chunPoses[1];
    cSrc = chunClean;
  } else if (s.animId === 'crouchDown' || s.animId === 'crouchUp') {
    cp = chunPoses[0];
    cSrc = chunClean;
  }

  gc.imageSmoothingEnabled = false;
  gc.drawImage(
    cSrc,
    cp.x, cp.y, cp.w, cp.h,
    Math.round(gifW / 2 - (cp.w * scC) / 2),
    Math.round(32 + gifFloor - cp.h * scC),
    Math.round(cp.w * scC),
    Math.round(cp.h * scC)
  );

  let lCanvas = lorenaIdle0;
  if (s.animId === 'crouchIdle') lCanvas = crouchFrames[0];
  else if (s.animId === 'crouchDown') lCanvas = downFrames[s.frame];
  else if (s.animId === 'crouchUp') lCanvas = upFrames[s.frame];

  gc.imageSmoothingEnabled = true;
  gc.drawImage(
    lCanvas,
    0, 0, w, h,
    Math.round(gifW + gifW / 2 - w * 0.5 * scL),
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
  gc.fillText('Stand -> Crouch -> Stand  /  Half speed (60 Hz tick steps)', 16, gifH + 54);
  const fpath = `output/lorena-crouch-gif-frame-${String(k).padStart(2, '0')}.png`;
  await writeFile(fpath, gf.toBuffer('image/png'));
  gifFramePaths.push(fpath);
}

execFileSync('convert', [
  '-delay', '6',
  '-loop', '0',
  ...gifFramePaths,
  'output/lorena-crouch.gif',
]);

await writeFile(
  'output/lorena-crouch-review.json',
  JSON.stringify(
    {
      atlasMatchesGameplayAndInspector: true,
      mirrored: true,
      noClipping: true,
      downBounds,
      crouchBounds,
    },
    null,
    2
  ) + '\n'
);

console.log('Lorena Crouch verification passed:', { downBounds, crouchBounds });
