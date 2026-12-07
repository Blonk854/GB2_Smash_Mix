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

const standMeta = animationFor('lorena', 'blockStand');
const crouchMeta = animationFor('lorena', 'blockCrouch');
for (const [label, meta] of [
  ['blockStand', standMeta],
  ['blockCrouch', crouchMeta],
] as const) {
  assert.equal(meta.frameCount, 1, `Lorena ${label} must have 1 frame`);
  assert.equal(meta.frameDuration, 6, `Lorena ${label} frameDuration must be 6`);
  assert.equal(meta.frameWidth, 192, `Lorena ${label} logical width must be 192`);
  assert.equal(meta.frameHeight, 200, `Lorena ${label} logical height must be 200`);
  assert.equal(meta.footPivotX, 96);
  assert.equal(meta.footPivotY, 184);
}

const w = standMeta.frameWidth * 2;
const h = standMeta.frameHeight * 2;
const px = standMeta.footPivotX * 2;
const py = standMeta.footPivotY * 2;

const standSrc = await loadImage('public/assets/animations/lorena/block-stand.png');
const crouchSrc = await loadImage('public/assets/animations/lorena/block-crouch.png');
const idleSrc = await loadImage('public/assets/animations/lorena/idle.png');
const crouchIdleSrc = await loadImage('public/assets/animations/lorena/crouch.png');
assert.equal(standSrc.width, w);
assert.equal(standSrc.height, h);
assert.equal(crouchSrc.width, w);
assert.equal(crouchSrc.height, h);

const bytes = (c: Canvas) => Buffer.from(c.getContext('2d').getImageData(0, 0, w, h).data);

function verifyAtlasParity(animId: 'blockStand' | 'blockCrouch', src: Image) {
  const expected = createCanvas(w, h);
  expected.getContext('2d').drawImage(src, 0, 0, w, h, 0, 0, w, h);

  const game = createCanvas(w, h);
  const inspector = createCanvas(w, h);
  spriteRegistry.drawSpriteFrame(
    game.getContext('2d') as unknown as CanvasRenderingContext2D,
    'lorena',
    animId,
    0,
    px,
    py,
    1,
    2
  );
  renderCharacterInspectorFrame(
    inspector as unknown as HTMLCanvasElement,
    'lorena',
    animId,
    0,
    false,
    2
  );

  assert(bytes(expected).equals(bytes(game)), `Game ${animId} frame 0 differs from painted atlas`);
  assert(
    bytes(expected).equals(bytes(inspector)),
    `Inspector ${animId} frame 0 differs from painted atlas`
  );

  // Verify mirrored facing (-1)
  const flipped = createCanvas(w, h);
  const refFlip = createCanvas(w, h);
  const rc = refFlip.getContext('2d');
  rc.translate(w, 0);
  rc.scale(-1, 1);
  rc.drawImage(expected, 0, 0);
  spriteRegistry.drawSpriteFrame(
    flipped.getContext('2d') as unknown as CanvasRenderingContext2D,
    'lorena',
    animId,
    0,
    w - px,
    py,
    -1,
    2
  );
  assert(bytes(flipped).equals(bytes(refFlip)), `Mirrored ${animId} frame 0 differs`);

  // Bounds & zero clipping check
  const pix = bytes(game);
  let left = w,
    top = h,
    right = 0,
    bottom = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (pix[(y * w + x) * 4 + 3] < 32) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  }
  assert(left > 0 && top > 0 && right < w - 1 && bottom < h - 1, `Clipped ${animId} frame 0`);
  assert(bottom >= 371 && bottom <= 375, `Floor registration drift for ${animId}: bottom=${bottom}`);

  return {
    game,
    flipped,
    bounds: { left, top, right, bottom, width: right - left + 1, height: bottom - top + 1 },
  };
}

const standRes = verifyAtlasParity('blockStand', standSrc);
const crouchRes = verifyAtlasParity('blockCrouch', crouchSrc);

// Quick live gameplay check for both blocking states
{
  const state = createMatchState('lorena', 'damian', 'medium');
  state.phase = 'FIGHTING';
  const [lorena, opp] = state.fighters;
  lorena.state = 'IDLE';
  lorena.animId = 'idle';
  lorena.x = 360;
  lorena.y = GROUND_Y;
  lorena.facing = 1;
  opp.state = 'ATTACK';
  opp.stateFrame = 0;
  opp.x = 445;
  opp.y = GROUND_Y;
  opp.facing = -1;
  opp.moveHasHit = false;
  const testMidMove = {
    id: 'a1M' as const,
    name: 'Test Mid',
    anim: 'attack1M' as const,
    startup: 1,
    active: 3,
    recovery: 8,
    damage: 60,
    chipDamage: 6,
    hitstun: 12,
    blockstun: 8,
    hitstop: 4,
    knockbackX: 5,
    knockbackY: 0,
    knockdown: false,
    hitLevel: 'mid' as const,
    cancelable: false,
    hitbox: { x: 10, y: -110, w: 110, h: 105 },
  };
  opp.currentMove = testMidMove;
  const empty = createEmptyInput();
  stepMatch(state, { ...empty, left: true }, empty);
  assert.equal(lorena.state, 'BLOCK_STAND');
  assert.equal(lorena.animId, 'blockStand');
  assert.equal(lorena.animFrame, 0);

  state.hitstopFrames = 0;
  opp.state = 'ATTACK';
  opp.stateFrame = 0;
  opp.moveHasHit = false;
  opp.currentMove = { ...testMidMove, hitLevel: 'low', hitbox: { x: 10, y: -48, w: 110, h: 48 } };
  stepMatch(state, { ...empty, down: true, left: true }, empty);
  assert.equal(lorena.state, 'BLOCK_CROUCH');
  assert.equal(lorena.animId, 'blockCrouch');
  assert.equal(lorena.animFrame, 0);
}

// Load & clean Chun-Li reference sprites (Blocking row 2 box, Idle[0], Crouch[1])
const chunSheet = await loadImage('public/assets/aistudio/chun_li_sprite_a70759d6.png');

const cleanCrop = (sx: number, sy: number, sw: number, sh: number, skipTop = 0) => {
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
      if (y < skipTop || (r === 0 && g === 0 && b === 0) || (r === 112 && g === 72 && b === 24)) {
        d.data[i + 3] = 0;
      }
    }
  }
  ctx.putImageData(d, 0, 0);
  return c;
};

const chunBlkClean = cleanCrop(1007, 118, 110, 111, 18);
const chunStandPose = { x: 4, y: 30, w: 49, h: 74 };
const chunCrouchPose = { x: 62, y: 45, w: 44, h: 59 };
const chunIdleClean = cleanCrop(0, 0, 60, 117, 18);
const chunIdlePose = { x: 8, y: 35, w: 42, h: 75 };
const chunCrouchClean = cleanCrop(1310, 0, 110, 117, 18);
// Find deep crouch pose bounds in top-right Crouch box
let ccL = 110,
  ccR = 0,
  ccT = 117,
  ccB = 0;
const ccd = chunCrouchClean.getContext('2d').getImageData(0, 0, 110, 117).data;
for (let y = 18; y < 117; y++) {
  for (let x = 55; x < 110; x++) {
    if (ccd[(y * 110 + x) * 4 + 3] > 0) {
      ccL = Math.min(ccL, x);
      ccR = Math.max(ccR, x);
      ccT = Math.min(ccT, y);
      ccB = Math.max(ccB, y);
    }
  }
}
const chunCrouchIdlePose = { x: ccL, y: ccT, w: ccR - ccL + 1, h: ccB - ccT + 1 };

// -----------------------------------------------------------------------------
// 1. Export side-by-side comparison PNG matching repo's exact review layout:
//    Row 1: Chun-Li SSF2 Blocking (Standing Block | Crouching Block)
//    Row 2: Luscious Lorena Gameplay (blockStand +1 | blockStand -1 | blockCrouch +1 | blockCrouch -1)
//    Row 3: Compact guard transition strip (idle -> blockStand -> crouchIdle -> blockCrouch)
// -----------------------------------------------------------------------------
const bg = '#182831';
const headerBg = '#101b22';
const floorColor = '#74b5be';
const panelW = 280;
const topRowH = 290;
const botRowH = 310;
const stripH = 195;
const boardW = panelW * 4;
const boardH = 40 + topRowH + 34 + botRowH + 34 + 32 + stripH + 28;
const board = createCanvas(boardW, boardH);
const bctx = board.getContext('2d');

bctx.fillStyle = headerBg;
bctx.fillRect(0, 0, boardW, boardH);
bctx.fillStyle = '#f1f5f9';
bctx.font = 'bold 18px sans-serif';
bctx.fillText(
  'Blocking Comparison  /  Chun-Li (SSF2, 2 poses)  vs  Luscious Lorena (blockStand & blockCrouch)',
  16,
  26
);

// Top row: Chun-Li reference (2 wide columns spanning 2*panelW each)
bctx.fillStyle = bg;
bctx.fillRect(0, 40, panelW * 2 - 1, topRowH);
bctx.fillRect(panelW * 2 + 1, 40, panelW * 2 - 1, topRowH);
const topFloorY = 40 + topRowH - 26;
bctx.strokeStyle = floorColor;
bctx.lineWidth = 2;
bctx.beginPath();
bctx.moveTo(40, topFloorY);
bctx.lineTo(panelW * 2 - 40, topFloorY);
bctx.moveTo(panelW * 2 + 40, topFloorY);
bctx.lineTo(boardW - 40, topFloorY);
bctx.stroke();

const cScale = 3.1;
bctx.imageSmoothingEnabled = false;
for (const [idx, pose, label] of [
  [0, chunStandPose, 'Chun-Li — Standing Block (49×74 ref)'],
  [1, chunCrouchPose, 'Chun-Li — Crouching Block (44×59 ref)'],
] as const) {
  const dw = Math.round(pose.w * cScale);
  const dh = Math.round(pose.h * cScale);
  const cx = idx * panelW * 2 + panelW;
  bctx.drawImage(
    chunBlkClean,
    pose.x,
    pose.y,
    pose.w,
    pose.h,
    Math.round(cx - dw / 2),
    topFloorY - dh,
    dw,
    dh
  );
  bctx.fillStyle = '#e2e8f0';
  bctx.font = 'bold 14px sans-serif';
  bctx.textAlign = 'center';
  bctx.fillText(label, cx, 40 + topRowH + 22);
}
bctx.textAlign = 'left';

// Row 2: Lorena right & mirrored for both blockStand and blockCrouch
const row2Y = 40 + topRowH + 34;
const row2FloorY = row2Y + botRowH - 26;
const lScale = 0.72;
bctx.imageSmoothingEnabled = true;
bctx.imageSmoothingQuality = 'high';

const lorenaPanels = [
  { canvas: standRes.game, label: `blockStand (+1) — h=${standRes.bounds.height}px` },
  { canvas: standRes.flipped, label: 'blockStand mirrored (-1)' },
  { canvas: crouchRes.game, label: `blockCrouch (+1) — h=${crouchRes.bounds.height}px` },
  { canvas: crouchRes.flipped, label: 'blockCrouch mirrored (-1)' },
];

for (let i = 0; i < 4; i++) {
  const ox = i * panelW;
  bctx.fillStyle = bg;
  bctx.fillRect(ox + (i > 0 ? 2 : 0), row2Y, panelW - (i > 0 ? 2 : 0), botRowH);
  bctx.strokeStyle = floorColor;
  bctx.lineWidth = 2;
  bctx.beginPath();
  bctx.moveTo(ox + 22, row2FloorY);
  bctx.lineTo(ox + panelW - 22, row2FloorY);
  bctx.stroke();

  const cx = ox + panelW / 2;
  bctx.drawImage(
    lorenaPanels[i].canvas,
    0,
    0,
    w,
    h,
    Math.round(cx - px * lScale),
    Math.round(row2FloorY - 374 * lScale),
    Math.round(w * lScale),
    Math.round(h * lScale)
  );
  bctx.fillStyle = '#e2e8f0';
  bctx.font = 'bold 13px sans-serif';
  bctx.textAlign = 'center';
  bctx.fillText(lorenaPanels[i].label, cx, row2Y + botRowH + 21);
}
bctx.textAlign = 'left';

// Row 3: Guard height & stance transition check strip
const stripHdrY = row2Y + botRowH + 34;
bctx.fillStyle = '#cbd5e1';
bctx.font = 'bold 15px sans-serif';
bctx.fillText(
  'Stance Continuity  /  idle → blockStand  &  crouchIdle → blockCrouch  (same floor & identical upper-body guard)',
  16,
  stripHdrY + 21
);
const stripY = stripHdrY + 32;
bctx.fillStyle = bg;
bctx.fillRect(0, stripY, boardW, stripH);
const stripFloorY = stripY + stripH - 18;
bctx.strokeStyle = floorColor;
bctx.lineWidth = 2;
bctx.beginPath();
bctx.moveTo(20, stripFloorY);
bctx.lineTo(boardW - 20, stripFloorY);
bctx.stroke();

// Subtle head-top guides for standing (y=50) and crouching (y=148)
const sSc = 0.46;
bctx.strokeStyle = 'rgba(251, 191, 36, 0.35)';
bctx.lineWidth = 1;
bctx.beginPath();
bctx.moveTo(20, Math.round(stripFloorY - (374 - 50) * sSc));
bctx.lineTo(boardW / 2 - 20, Math.round(stripFloorY - (374 - 50) * sSc));
bctx.moveTo(boardW / 2 + 20, Math.round(stripFloorY - (374 - 148) * sSc));
bctx.lineTo(boardW - 20, Math.round(stripFloorY - (374 - 148) * sSc));
bctx.stroke();

const stripItems = [
  { img: idleSrc, label: 'idle[0] (h=325)' },
  { img: standSrc, label: `blockStand (h=${standRes.bounds.height})` },
  { img: crouchIdleSrc, label: 'crouchIdle (h=226)' },
  { img: crouchSrc, label: `blockCrouch (h=${crouchRes.bounds.height})` },
];
for (let i = 0; i < stripItems.length; i++) {
  const cx = i * panelW + panelW / 2;
  bctx.drawImage(
    stripItems[i].img,
    0,
    0,
    w,
    h,
    Math.round(cx - px * sSc),
    Math.round(stripFloorY - 374 * sSc),
    Math.round(w * sSc),
    Math.round(h * sSc)
  );
  bctx.fillStyle = '#94a3b8';
  bctx.font = '12px sans-serif';
  bctx.textAlign = 'center';
  bctx.fillText(stripItems[i].label, cx, stripY + stripH + 17);
}
bctx.textAlign = 'left';

await writeFile('output/lorena-blocking-comparison.png', board.toBuffer('image/png'));

// -----------------------------------------------------------------------------
// 2. Export side-by-side looping animated GIF:
//    Chun-Li (left) vs Luscious Lorena (right) cycling:
//    idle -> blockStand (with brief impact recoil spark) -> idle -> crouch -> blockCrouch -> crouch
// -----------------------------------------------------------------------------
type GifStep = {
  phase: 'idle' | 'blockStand' | 'crouch' | 'blockCrouch';
  shakeX: number;
  spark: number; // 0 = none, 1..3 = expanding blue guard ring
  label: string;
};

const seq: GifStep[] = [
  ...Array.from({ length: 6 }, () => ({ phase: 'idle' as const, shakeX: 0, spark: 0, label: 'Standing Neutral (idle)' })),
  { phase: 'blockStand', shakeX: -5, spark: 1, label: 'Standing Block — Impact! (blockStand)' },
  { phase: 'blockStand', shakeX: 3, spark: 2, label: 'Standing Block — Recoil (blockStand)' },
  { phase: 'blockStand', shakeX: -2, spark: 3, label: 'Standing Block — Blockstun (blockStand)' },
  ...Array.from({ length: 7 }, () => ({ phase: 'blockStand' as const, shakeX: 0, spark: 0, label: 'Standing Block — Guard Hold (blockStand)' })),
  ...Array.from({ length: 4 }, () => ({ phase: 'idle' as const, shakeX: 0, spark: 0, label: 'Recover to Neutral (idle)' })),
  ...Array.from({ length: 5 }, () => ({ phase: 'crouch' as const, shakeX: 0, spark: 0, label: 'Crouching Neutral (crouchIdle)' })),
  { phase: 'blockCrouch', shakeX: -5, spark: 1, label: 'Crouching Block — Impact! (blockCrouch)' },
  { phase: 'blockCrouch', shakeX: 3, spark: 2, label: 'Crouching Block — Recoil (blockCrouch)' },
  { phase: 'blockCrouch', shakeX: -2, spark: 3, label: 'Crouching Block — Blockstun (blockCrouch)' },
  ...Array.from({ length: 7 }, () => ({ phase: 'blockCrouch' as const, shakeX: 0, spark: 0, label: 'Crouching Block — Low Guard Hold (blockCrouch)' })),
  ...Array.from({ length: 4 }, () => ({ phase: 'crouch' as const, shakeX: 0, spark: 0, label: 'Recover to Crouch (crouchIdle)' })),
];

const gpW = 360;
const gpH = 310;
const gFloor = 32 + gpH - 28;
const cGifSc = 3.0;
const lGifSc = 0.69;
const gifFramePaths: string[] = [];

for (let k = 0; k < seq.length; k++) {
  const s = seq[k];
  const gf = createCanvas(gpW * 2, gpH + 64);
  const gc = gf.getContext('2d');

  gc.fillStyle = headerBg;
  gc.fillRect(0, 0, gf.width, gf.height);
  gc.fillStyle = '#f1f5f9';
  gc.font = 'bold 16px sans-serif';
  gc.fillText('Chun-Li (SSF2 ref)', 16, 22);
  gc.fillText('Luscious Lorena (gameplay)', gpW + 16, 22);

  gc.fillStyle = bg;
  gc.fillRect(0, 32, gpW - 1, gpH);
  gc.fillRect(gpW + 1, 32, gpW - 1, gpH);

  gc.strokeStyle = floorColor;
  gc.lineWidth = 2;
  for (let p = 0; p < 2; p++) {
    gc.beginPath();
    gc.moveTo(p * gpW + 24, gFloor);
    gc.lineTo((p + 1) * gpW - 24, gFloor);
    gc.stroke();
  }

  // Chun-Li panel
  gc.imageSmoothingEnabled = false;
  const [cImg, cPose] =
    s.phase === 'idle'
      ? [chunIdleClean, chunIdlePose]
      : s.phase === 'blockStand'
        ? [chunBlkClean, chunStandPose]
        : s.phase === 'crouch'
          ? [chunCrouchClean, chunCrouchIdlePose]
          : [chunBlkClean, chunCrouchPose];
  const cdw = Math.round(cPose.w * cGifSc);
  const cdh = Math.round(cPose.h * cGifSc);
  gc.drawImage(
    cImg,
    cPose.x,
    cPose.y,
    cPose.w,
    cPose.h,
    Math.round(gpW / 2 - cdw / 2 + s.shakeX),
    gFloor - cdh,
    cdw,
    cdh
  );

  // Lorena panel
  gc.imageSmoothingEnabled = true;
  gc.imageSmoothingQuality = 'high';
  const lImg =
    s.phase === 'idle'
      ? idleSrc
      : s.phase === 'blockStand'
        ? standSrc
        : s.phase === 'crouch'
          ? crouchIdleSrc
          : crouchSrc;
  gc.drawImage(
    lImg,
    0,
    0,
    w,
    h,
    Math.round(gpW + gpW / 2 - px * lGifSc + s.shakeX),
    Math.round(gFloor - 374 * lGifSc),
    Math.round(w * lGifSc),
    Math.round(h * lGifSc)
  );

  // Subtle blue block ring at guard height on impact ticks
  if (s.spark > 0) {
    const sy = s.phase === 'blockStand' ? gFloor - 150 : gFloor - 102;
    const rad = 10 + s.spark * 11;
    const alpha = 1 - (s.spark - 1) * 0.3;
    for (let p = 0; p < 2; p++) {
      const sx = p * gpW + gpW / 2 + 34;
      gc.strokeStyle = `rgba(96, 165, 250, ${alpha.toFixed(2)})`;
      gc.lineWidth = 4 - s.spark * 0.8;
      gc.beginPath();
      gc.arc(sx, sy, rad, 0, Math.PI * 2);
      gc.stroke();
    }
  }

  gc.fillStyle = '#cbd5e1';
  gc.font = '13px sans-serif';
  gc.fillText(`High & Low Guard Preview   /   ${s.label}`, 16, gpH + 52);

  const fp = `output/lorena-blocking-gif-frame-${String(k).padStart(2, '0')}.png`;
  await writeFile(fp, gf.toBuffer('image/png'));
  gifFramePaths.push(fp);
}

execFileSync('convert', ['-delay', '10', '-loop', '0', ...gifFramePaths, 'output/lorena-blocking.gif']);

await writeFile(
  'output/lorena-blocking-review.json',
  JSON.stringify(
    {
      atlasMatchesGameplayAndInspector: true,
      mirrored: true,
      noClipping: true,
      cellSize2x: { width: w, height: h, footPivotX: px, footPivotY: py },
      blockStand: {
        frameCount: standMeta.frameCount,
        frameDuration: standMeta.frameDuration,
        bounds: standRes.bounds,
      },
      blockCrouch: {
        frameCount: crouchMeta.frameCount,
        frameDuration: crouchMeta.frameDuration,
        bounds: crouchRes.bounds,
      },
      gifFrames: seq.length,
    },
    null,
    2
  ) + '\n'
);

console.log('Lorena Blocking verification passed:', {
  blockStand: standRes.bounds,
  blockCrouch: crouchRes.bounds,
  gifFrames: seq.length,
});
