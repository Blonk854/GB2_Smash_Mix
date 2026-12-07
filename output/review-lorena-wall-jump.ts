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
const { ARENA_LEFT, ARENA_RIGHT, GROUND_Y } = await import('../src/game/engine/constants');

await spriteRegistry.ensureInitialized();
await mkdir('output', { recursive: true });

const meta = animationFor('lorena', 'wallJump');
assert.equal(meta.frameCount, 1, 'Lorena wallJump must have 1 frame');
assert.equal(meta.frameDuration, 6, 'Lorena wallJump frameDuration must be 6 ticks');
assert.equal(meta.frameWidth, 192, 'Lorena wallJump logical width must be 192');
assert.equal(meta.frameHeight, 200, 'Lorena wallJump logical height must be 200');

const w = meta.frameWidth * 2;
const h = meta.frameHeight * 2;
const px = meta.footPivotX * 2;
const py = meta.footPivotY * 2;

const wjSrc = await loadImage('public/assets/animations/lorena/wall-jump.png');
const fwdJumpSrc = await loadImage('public/assets/animations/lorena/forward-jump.png');
const landSrc = await loadImage('public/assets/animations/lorena/jump-land.png');
const idleSrc = await loadImage('public/assets/animations/lorena/idle.png');
assert.equal(wjSrc.width, w);
assert.equal(wjSrc.height, h);

const bytes = (c: Canvas) => Buffer.from(c.getContext('2d').getImageData(0, 0, w, h).data);

const drawExpected = (img: Image, frameIdx = 0) => {
  const c = createCanvas(w, h);
  c.getContext('2d').drawImage(img, frameIdx * w, 0, w, h, 0, 0, w, h);
  return c;
};

const expected = drawExpected(wjSrc, 0);
const game = createCanvas(w, h);
const inspector = createCanvas(w, h);

spriteRegistry.drawSpriteFrame(
  game.getContext('2d') as unknown as CanvasRenderingContext2D,
  'lorena',
  'wallJump',
  0,
  px,
  py,
  1,
  2
);
renderCharacterInspectorFrame(inspector as unknown as HTMLCanvasElement, 'lorena', 'wallJump', 0, false, 2);

assert(bytes(expected).equals(bytes(game)), 'Game wallJump frame 0 differs from painted atlas');
assert(bytes(expected).equals(bytes(inspector)), 'Inspector wallJump frame 0 differs from painted atlas');

// Verify mirrored right-wall facing (-1)
const flipped = createCanvas(w, h);
const refFlip = createCanvas(w, h);
const rc = refFlip.getContext('2d');
rc.translate(w, 0);
rc.scale(-1, 1);
rc.drawImage(expected, 0, 0);
spriteRegistry.drawSpriteFrame(
  flipped.getContext('2d') as unknown as CanvasRenderingContext2D,
  'lorena',
  'wallJump',
  0,
  w - px,
  py,
  -1,
  2
);
assert(bytes(flipped).equals(bytes(refFlip)), 'Mirrored wallJump frame 0 differs');

// Bounds & zero clipping check
const pix = bytes(game);
let left = w, top = h, right = 0, bottom = 0;
for (let y = 0; y < h; y++) {
  for (let x = 0; x < w; x++) {
    if (pix[(y * w + x) * 4 + 3] < 32) continue;
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
}
assert(left > 0 && top > 0 && right < w - 1 && bottom < h - 1, 'Clipped wallJump frame 0');

// Simulate real 60 Hz wall-jump sequence off left wall -> forwardJump flip -> jumpLand -> idle
const state = createMatchState('lorena', 'damian', 'medium');
state.phase = 'FIGHTING';
const [lorena, opp] = state.fighters;
lorena.state = 'JUMP';
lorena.stateFrame = 8;
lorena.animId = 'jumpAscent';
lorena.animFrame = 0;
lorena.x = ARENA_LEFT + 8;
lorena.y = GROUND_Y - 84;
lorena.vx = -3;
lorena.vy = -1.5;
lorena.facing = -1;
lorena.wallJumpUsed = false;
opp.x = ARENA_RIGHT - 160;
opp.state = 'IDLE';
opp.animId = 'idle';

const empty = createEmptyInput();
type Sample = {
  tick: number;
  x: number;
  yOffset: number;
  state: string;
  animId: string;
  frame: number;
};
const samples: Sample[] = [];
let clingTicks = 0;
const flipOrder: number[] = [];

for (let t = 0; t < 80; t++) {
  stepMatch(state, t === 0 ? { ...empty, up: true } : empty, empty);
  const curState: string = lorena.state;
  const curAnim: string = lorena.animId;
  if (curState === 'WALL_JUMP') clingTicks++;
  if (curAnim === 'forwardJump' && flipOrder[flipOrder.length - 1] !== lorena.animFrame) {
    flipOrder.push(lorena.animFrame);
  }
  samples.push({
    tick: t,
    x: lorena.x - ARENA_LEFT,
    yOffset: GROUND_Y - lorena.y,
    state: curState,
    animId: curAnim,
    frame: lorena.animFrame,
  });
  if (curState === 'IDLE' && t > 20) break;
}
// Pad a few idle ticks for clean GIF loop
for (let i = 0; i < 6; i++) {
  samples.push({
    tick: samples.length,
    x: lorena.x - ARENA_LEFT,
    yOffset: 0,
    state: 'IDLE',
    animId: 'idle',
    frame: 0,
  });
}

assert.equal(clingTicks, 6, 'Wall jump must cling for 6 ticks');
assert.deepEqual(flipOrder, [0, 1, 2, 3, 4, 5, 6], 'Post-cling launch must play all 7 forwardJump frames');

// Load & clean Chun-Li reference sprites (Wall Jump row 2 box, Forward Jump row 1 box, Idle[0])
const chunSheet = await loadImage('public/assets/aistudio/chun_li_sprite_a70759d6.png');

const cleanCrop = (sx: number, sy: number, sw: number, sh: number, skipTop = 0) => {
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

const chunWjClean = cleanCrop(1118, 118, 63, 111, 18);
const chunWjPose = { x: 19, y: 32, w: 27, h: 54 };

const chunFwdClean = cleanCrop(850, 0, 460, 120, 0);
const chunFwdPoses = [
  { x: 62, y: 17, w: 29, h: 95 },
  { x: 100, y: 22, w: 52, h: 74 },
  { x: 163, y: 24, w: 64, h: 77 },
  { x: 236, y: 17, w: 31, h: 90 },
  { x: 275, y: 33, w: 63, h: 71 },
  { x: 344, y: 39, w: 71, h: 63 },
  { x: 422, y: 17, w: 29, h: 95 },
];
const chunLandPose = { x: 8, y: 46, w: 43, h: 64 };
const chunIdleClean = cleanCrop(0, 0, 60, 117, 18);
const chunIdlePose = { x: 8, y: 35, w: 42, h: 75 };

// 1. Export side-by-side comparison PNG:
//    Top row: 3 large panels — Chun-Li Wall Jump (left wall) | Lorena Wall Jump (left wall) | Lorena Wall Jump (right wall, mirrored)
//    Bottom strip: Compact gameplay transition preview (wallJump cling -> forwardJump[0,2,4,6] -> jumpLand)
const bg = '#182831';
const headerBg = '#101b22';
const panelW = 340;
const panelH = 340;
const stripH = 190;
const boardW = panelW * 3;
const boardH = 40 + panelH + 36 + 34 + stripH + 28;
const board = createCanvas(boardW, boardH);
const bctx = board.getContext('2d');

bctx.fillStyle = headerBg;
bctx.fillRect(0, 0, boardW, boardH);
bctx.fillStyle = '#f1f5f9';
bctx.font = 'bold 18px sans-serif';
bctx.fillText('Wall Jump Comparison  /  Chun-Li (SSF2, 1 frame)  vs  Luscious Lorena (wallJump, 6t cling)', 16, 26);

const wallColor = '#34d399';
const midY = 40 + Math.round(panelH * 0.5);

// Panel backgrounds
for (let i = 0; i < 3; i++) {
  bctx.fillStyle = bg;
  bctx.fillRect(i * panelW + (i > 0 ? 2 : 0), 40, panelW - (i > 0 ? 2 : 0), panelH);
}

// Panel 0: Chun-Li Wall Jump (scaled visually to match Lorena's height for silhouette comparison)
const chunScale = 4.2;
const chunDrawW = Math.round(chunWjPose.w * chunScale);
const chunDrawH = Math.round(chunWjPose.h * chunScale);
const chunWallX = Math.round(panelW * 0.34);
bctx.imageSmoothingEnabled = false;
bctx.drawImage(
  chunWjClean,
  chunWjPose.x, chunWjPose.y, chunWjPose.w, chunWjPose.h,
  chunWallX + 2,
  Math.round(midY - chunDrawH / 2),
  chunDrawW,
  chunDrawH
);
bctx.strokeStyle = wallColor;
bctx.lineWidth = 4;
bctx.beginPath();
bctx.moveTo(chunWallX, 66);
bctx.lineTo(chunWallX, 40 + panelH - 26);
bctx.stroke();

// Panel 1: Lorena Wall Jump (left wall, facing = 1)
const lScale = 0.88;
const lWallX = panelW + Math.round(panelW * 0.34);
const lSpriteLeftScaled = Math.round(left * lScale);
const lMidYScaled = Math.round(((top + bottom) / 2) * lScale);
bctx.imageSmoothingEnabled = true;
bctx.imageSmoothingQuality = 'high';
bctx.drawImage(
  game,
  0, 0, w, h,
  lWallX + 2 - lSpriteLeftScaled,
  Math.round(midY - lMidYScaled),
  Math.round(w * lScale),
  Math.round(h * lScale)
);
bctx.strokeStyle = wallColor;
bctx.lineWidth = 4;
bctx.beginPath();
bctx.moveTo(lWallX, 66);
bctx.lineTo(lWallX, 40 + panelH - 26);
bctx.stroke();

// Panel 2: Lorena Wall Jump (right wall, facing = -1 mirrored)
const rWallX = panelW * 2 + Math.round(panelW * 0.66);
const rSpriteRightScaled = Math.round((w - 1 - left) * lScale);
bctx.drawImage(
  flipped,
  0, 0, w, h,
  rWallX - 2 - rSpriteRightScaled,
  Math.round(midY - lMidYScaled),
  Math.round(w * lScale),
  Math.round(h * lScale)
);
bctx.strokeStyle = wallColor;
bctx.lineWidth = 4;
bctx.beginPath();
bctx.moveTo(rWallX, 66);
bctx.lineTo(rWallX, 40 + panelH - 26);
bctx.stroke();

// Panel captions
bctx.fillStyle = '#e2e8f0';
bctx.font = 'bold 14px sans-serif';
bctx.fillText('Chun-Li — Wall Jump (27×54 ref)', 18, 40 + panelH + 22);
bctx.fillText('Lorena — Left Wall Cling (facing +1)', panelW + 18, 40 + panelH + 22);
bctx.fillText('Lorena — Right Wall Cling (mirrored -1)', panelW * 2 + 18, 40 + panelH + 22);

// Bottom transition strip header
const stripHeaderY = 40 + panelH + 36;
bctx.fillStyle = '#cbd5e1';
bctx.font = 'bold 15px sans-serif';
bctx.fillText('Gameplay Transition  /  wallJump (6t cling)  →  forwardJump (7-frame painted flip)  →  jumpLand', 16, stripHeaderY + 22);

const stripY = stripHeaderY + 34;
bctx.fillStyle = bg;
bctx.fillRect(0, stripY, boardW, stripH);
const stripCols = [
  { img: wjSrc, idx: 0, label: 'wallJump (6t)', wall: true },
  { img: fwdJumpSrc, idx: 0, label: 'fwdJump 1' },
  { img: fwdJumpSrc, idx: 2, label: 'fwdJump 3' },
  { img: fwdJumpSrc, idx: 3, label: 'fwdJump 4' },
  { img: fwdJumpSrc, idx: 4, label: 'fwdJump 5' },
  { img: fwdJumpSrc, idx: 6, label: 'fwdJump 7' },
  { img: landSrc, idx: 0, label: 'jumpLand' },
];
const colW = boardW / stripCols.length;
const sSc = 0.42;
for (let i = 0; i < stripCols.length; i++) {
  const sc = stripCols[i];
  const cx = Math.round(i * colW + colW / 2);
  const cy = stripY + Math.round(stripH * 0.48);
  bctx.drawImage(
    sc.img,
    sc.idx * w, 0, w, h,
    Math.round(cx - px * sSc),
    Math.round(cy - 198 * sSc),
    Math.round(w * sSc),
    Math.round(h * sSc)
  );
  if (sc.wall) {
    const wx = Math.round(cx - px * sSc + left * sSc) - 2;
    bctx.strokeStyle = wallColor;
    bctx.lineWidth = 3;
    bctx.beginPath();
    bctx.moveTo(wx, stripY + 18);
    bctx.lineTo(wx, stripY + stripH - 22);
    bctx.stroke();
  }
  bctx.fillStyle = '#94a3b8';
  bctx.font = '12px sans-serif';
  bctx.textAlign = 'center';
  bctx.fillText(sc.label, cx, stripY + stripH + 17);
}
bctx.textAlign = 'left';

await writeFile('output/lorena-wall-jump-comparison.png', board.toBuffer('image/png'));

// 2. Export half-speed looping side-by-side animated GIF:
//    Chun-Li (left panel) vs Lorena (right panel) executing the simulated wall-jump arc off a vertical wall
const gifPanelW = 420;
const gifPanelH = 330;
const gifFloor = 300;
const gifWallX = 48;
const worldScaleX = 0.85;
const worldScaleY = 0.62;
const cGifScale = 1.65;
const lGifScale = 0.40;

const gifFramePaths: string[] = [];
// Sample every 2nd tick (plus extra hold on first/cling frames for readable half-speed motion)
const pickedSamples: Sample[] = [];
for (let i = 0; i < samples.length; i++) {
  if (samples[i].state === 'WALL_JUMP') {
    pickedSamples.push(samples[i]);
  } else if (i % 2 === 0) {
    pickedSamples.push(samples[i]);
  }
}

for (let k = 0; k < pickedSamples.length; k++) {
  const s = pickedSamples[k];
  const gf = createCanvas(gifPanelW * 2, gifPanelH + 66);
  const gc = gf.getContext('2d');

  gc.fillStyle = headerBg;
  gc.fillRect(0, 0, gf.width, gf.height);
  gc.fillStyle = '#f1f5f9';
  gc.font = 'bold 17px sans-serif';
  gc.fillText('Chun-Li (SSF2 ref)', 16, 23);
  gc.fillText('Luscious Lorena (gameplay)', gifPanelW + 16, 23);

  gc.fillStyle = bg;
  gc.fillRect(0, 32, gifPanelW - 1, gifPanelH);
  gc.fillRect(gifPanelW + 1, 32, gifPanelW - 1, gifPanelH);

  // Draw walls & floor on both panels
  for (let p = 0; p < 2; p++) {
    const ox = p * gifPanelW;
    gc.strokeStyle = wallColor;
    gc.lineWidth = 4;
    gc.beginPath();
    gc.moveTo(ox + gifWallX, 46);
    gc.lineTo(ox + gifWallX, 32 + gifFloor + 2);
    gc.stroke();

    gc.strokeStyle = '#74b5be';
    gc.lineWidth = 2;
    gc.beginPath();
    gc.moveTo(ox + 16, 32 + gifFloor + 2);
    gc.lineTo(ox + gifPanelW - 16, 32 + gifFloor + 2);
    gc.stroke();
  }

  const footY = 32 + gifFloor - Math.round(s.yOffset * worldScaleY);
  const dxWorld = Math.round(s.x * worldScaleX);

  // Chun-Li
  gc.imageSmoothingEnabled = false;
  if (s.animId === 'wallJump') {
    const cw = Math.round(chunWjPose.w * cGifScale);
    const ch = Math.round(chunWjPose.h * cGifScale);
    gc.drawImage(
      chunWjClean,
      chunWjPose.x, chunWjPose.y, chunWjPose.w, chunWjPose.h,
      gifWallX + 2,
      footY - ch - 26,
      cw,
      ch
    );
  } else if (s.animId === 'forwardJump') {
    const cp = chunFwdPoses[s.frame];
    const cw = Math.round(cp.w * cGifScale);
    const ch = Math.round(cp.h * cGifScale);
    gc.drawImage(
      chunFwdClean,
      cp.x, cp.y, cp.w, cp.h,
      gifWallX + 32 + dxWorld - Math.round(cw / 2),
      footY - 75 - Math.round(ch / 2),
      cw,
      ch
    );
  } else if (s.animId === 'jumpLand') {
    const cw = Math.round(chunLandPose.w * cGifScale);
    const ch = Math.round(chunLandPose.h * cGifScale);
    gc.drawImage(
      chunFwdClean,
      chunLandPose.x, chunLandPose.y, chunLandPose.w, chunLandPose.h,
      gifWallX + 32 + dxWorld - Math.round(cw / 2),
      32 + gifFloor - ch,
      cw,
      ch
    );
  } else {
    const cw = Math.round(chunIdlePose.w * cGifScale);
    const ch = Math.round(chunIdlePose.h * cGifScale);
    gc.drawImage(
      chunIdleClean,
      chunIdlePose.x, chunIdlePose.y, chunIdlePose.w, chunIdlePose.h,
      gifWallX + 32 + dxWorld - Math.round(cw / 2),
      32 + gifFloor - ch,
      cw,
      ch
    );
  }

  // Lorena
  gc.imageSmoothingEnabled = true;
  gc.imageSmoothingQuality = 'high';
  const lSheet =
    s.animId === 'wallJump'
      ? wjSrc
      : s.animId === 'forwardJump'
        ? fwdJumpSrc
        : s.animId === 'jumpLand'
          ? landSrc
          : idleSrc;
  const lIdx = s.animId === 'forwardJump' ? s.frame : 0;
  const lBaseX =
    s.animId === 'wallJump'
      ? gifPanelW + gifWallX + 2 - Math.round(left * lGifScale)
      : gifPanelW + gifWallX + 32 + dxWorld - Math.round(px * lGifScale);
  gc.drawImage(
    lSheet,
    lIdx * w, 0, w, h,
    lBaseX,
    footY - Math.round(374 * lGifScale),
    Math.round(w * lGifScale),
    Math.round(h * lGifScale)
  );

  // Subtle status footer
  const phaseLabel =
    s.animId === 'wallJump'
      ? `wallJump cling (tick ${s.tick + 1}/6)`
      : s.animId === 'forwardJump'
        ? `forwardJump flip (${s.frame + 1}/7)`
        : s.animId;
  gc.fillStyle = '#cbd5e1';
  gc.font = '14px sans-serif';
  gc.fillText(`Wall Cling → Forward Jump Flip → Land   /   ${phaseLabel}`, 16, gifPanelH + 54);

  const fpath = `output/lorena-wall-jump-gif-frame-${String(k).padStart(2, '0')}.png`;
  await writeFile(fpath, gf.toBuffer('image/png'));
  gifFramePaths.push(fpath);
}

execFileSync('convert', [
  '-delay', '6',
  '-loop', '0',
  ...gifFramePaths,
  'output/lorena-wall-jump.gif',
]);

await writeFile(
  'output/lorena-wall-jump-review.json',
  JSON.stringify(
    {
      atlasMatchesGameplayAndInspector: true,
      mirrored: true,
      noClipping: true,
      cellSize2x: { width: w, height: h, footPivotX: px, footPivotY: py },
      timing: { clingTicks, frameDuration: meta.frameDuration, launchTransition: 'forwardJump', flipOrder },
      bounds: { left, top, right, bottom, width: right - left + 1, height: bottom - top + 1 },
      gifFrames: pickedSamples.length,
    },
    null,
    2
  ) + '\n'
);

console.log('Lorena Wall Jump verification passed:', {
  bounds: { left, top, right, bottom, width: right - left + 1, height: bottom - top + 1 },
  clingTicks,
  flipOrder,
  gifFrames: pickedSamples.length,
});
