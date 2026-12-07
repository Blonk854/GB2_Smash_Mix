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

const fkMeta = animationFor('lorena', 'forwardAttack2M');
const nbMeta = animationFor('lorena', 'forwardAttack2H');
assert.equal(fkMeta.frameCount, 5);
assert.equal(nbMeta.frameCount, 6);
for (const m of [fkMeta, nbMeta]) {
  assert.equal(m.frameWidth, 224);
  assert.equal(m.frameHeight, 216);
  assert.equal(m.footPivotX, 96);
  assert.equal(m.footPivotY, 200);
}

const w = fkMeta.frameWidth * 2;
const h = fkMeta.frameHeight * 2;
const px = fkMeta.footPivotX * 2;
const py = fkMeta.footPivotY * 2;
const floorY2x = 406;

const fkSrc = await loadImage('public/assets/animations/lorena/forward-medium-kick.png');
const nbSrc = await loadImage('public/assets/animations/lorena/forward-heavy-kick.png');
const standIdleSrc = await loadImage('public/assets/animations/lorena/idle.png');
assert.equal(fkSrc.width, w * 5);
assert.equal(nbSrc.width, w * 6);

const bytes = (c: Canvas, cw = w, ch = h) => Buffer.from(c.getContext('2d').getImageData(0, 0, cw, ch).data);

const drawExpected = (img: Image, frameIdx: number, cw = w, ch = h) => {
  const c = createCanvas(cw, ch);
  c.getContext('2d').drawImage(img, frameIdx * cw, 0, cw, ch, 0, 0, cw, ch);
  return c;
};

function verifySheet(animId: 'forwardAttack2M' | 'forwardAttack2H', srcImg: Image, count: number) {
  const frames: Canvas[] = [];
  const bounds: Array<{ frame: number; left: number; top: number; right: number; bottom: number }> = [];

  for (let i = 0; i < count; i++) {
    const expected = drawExpected(srcImg, i);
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
    assert(bytes(expected).equals(bytes(game)), `Game ${animId} frame ${i} differs`);
    assert(bytes(expected).equals(bytes(inspector)), `Inspector ${animId} frame ${i} differs`);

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
    assert(left > 0 && top > 0 && right < w - 1 && bottom < h - 1, `Clipped ${animId} frame ${i}`);
    bounds.push({ frame: i, left, top, right, bottom });
    frames.push(game);
  }
  return { frames, bounds };
}

const fkData = verifySheet('forwardAttack2M', fkSrc, 5);
const nbData = verifySheet('forwardAttack2H', nbSrc, 6);

// Verify shared mid-flip poses match byte-for-byte
assert(bytes(fkData.frames[2]).equals(bytes(nbData.frames[3])), 'Flip Kick[2] and Neck Breaker[3] share vertical invert');
assert(bytes(fkData.frames[3]).equals(bytes(nbData.frames[2])), 'Flip Kick[3] and Neck Breaker[2] share 45deg split');
assert(bytes(fkData.frames[4]).equals(bytes(nbData.frames[1])), 'Flip Kick[4] and Neck Breaker[1] share tuck invert');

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

type TraceItem = { animId: 'idle' | 'forwardAttack2M' | 'forwardAttack2H'; frame: number; phase: string; dx: number };
function traceMove(button: 'a2M' | 'a2H', animId: 'forwardAttack2M' | 'forwardAttack2H', totalTicks: number, activeFrameIdx: number) {
  const trace: TraceItem[] = [];
  const state = makeFixture();
  const [lorena, opp] = state.fighters;
  lorena.x = 500;
  opp.x = 860;
  const empty = createEmptyInput();
  let capturedHitbox = { x: 0, y: 0, w: 0, h: 0 };

  for (let i = 0; i < 5; i++) {
    stepMatch(state, empty, empty);
    trace.push({ animId: 'idle', frame: 0, phase: 'idle', dx: 0 });
  }

  const seen = new Set<number>();
  for (let t = 0; t < totalTicks; t++) {
    stepMatch(state, t === 0 ? { ...empty, right: true, [button]: true } : empty, empty);
    assert.equal(lorena.animId, animId);
    if (lorena.currentMove && t === 0) capturedHitbox = lorena.currentMove.hitbox;
    seen.add(lorena.animFrame);
    const phase =
      lorena.animFrame === activeFrameIdx
        ? 'active'
        : lorena.animFrame < activeFrameIdx
          ? 'startup'
          : 'recovery';
    trace.push({ animId, frame: lorena.animFrame, phase, dx: lorena.x - 500 });
  }
  assert.equal(seen.size, animId === 'forwardAttack2M' ? 5 : 6);
  const endDx = lorena.x - 500;
  for (let i = 0; i < 5; i++) {
    stepMatch(state, empty, empty);
    trace.push({ animId: 'idle', frame: 0, phase: 'idle', dx: endDx });
  }
  return { trace, capturedHitbox };
}

const fkRun = traceMove('a2M', 'forwardAttack2M', 30, 3);
const nbRun = traceMove('a2H', 'forwardAttack2H', 35, 4);

const hbToCell = (val: number) => (val * VISUAL_HITBOX_SCALE) / CHARACTERS.lorena.spriteScale * 2;
async function exportHitbox(frameCanvas: Canvas, hitbox: { x: number; y: number; w: number; h: number }, outPath: string, label: string) {
  const c = createCanvas(w, h);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#182831';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(frameCanvas, 0, 0);
  ctx.strokeStyle = '#f43f5e';
  ctx.fillStyle = 'rgba(244, 63, 94, 0.24)';
  ctx.lineWidth = 3;
  const x = px + hbToCell(hitbox.x);
  const y = py + hbToCell(hitbox.y);
  const hw = hbToCell(hitbox.w);
  const hh = hbToCell(hitbox.h);
  ctx.fillRect(x, y, hw, hh);
  ctx.strokeRect(x, y, hw, hh);
  ctx.strokeStyle = '#74b5be';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(0, floorY2x);
  ctx.lineTo(w, floorY2x);
  ctx.stroke();
  ctx.fillStyle = '#f1f5f9';
  ctx.font = 'bold 13px sans-serif';
  ctx.fillText(`${label} { x:${hitbox.x}, y:${hitbox.y}, w:${hitbox.w}, h:${hitbox.h} }`, 12, 22);
  await writeFile(outPath, c.toBuffer('image/png'));
}

await exportHitbox(
  fkData.frames[3],
  fkRun.capturedHitbox,
  'output/lorena-forward-medium-kick-hitbox.png',
  'Lorena Forward M. Kick'
);
await exportHitbox(
  nbData.frames[4],
  nbRun.capturedHitbox,
  'output/lorena-forward-heavy-kick-hitbox.png',
  'Lorena Forward H. Kick'
);

// Clean Chun-Li Row 3 Flip Kick (x: 677..969) & Neck Breaker Kick (x: 980..1318)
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
      const isBlueBg = r === 0 && g === 0 && (b === 128 || b === 136);
      if (y < skipTop || isBlueBg || (r === 0 && g === 0 && b === 0) || (r === 112 && g === 72 && b === 24)) {
        d.data[i + 3] = 0;
      }
    }
  }
  ctx.putImageData(d, 0, 0);
  return c;
};

const chunRow3Fk = cleanCrop(670, 228, 660, 112, 18);
const chunIdleClean = cleanCrop(0, 0, 60, 117, 18);
const chunIdlePose = { x: 8, y: 35, w: 42, h: 75, midX: 21, bottomLift: 0 };

// Coordinates relative to sx=670, sy=228 (floor y=111)
const chunFkPoses = [
  { x: 7, y: 33, w: 40, h: 78, bottomLift: 1, label: '1. Prep (4t)' },
  { x: 81, y: 31, w: 51, h: 80, bottomLift: 1, label: '2. Thrust (4t)' },
  { x: 137, y: 18, w: 31, h: 90, bottomLift: 4, label: '3. Invert Crest (4t)' },
  { x: 174, y: 25, w: 64, h: 77, bottomLift: 10, label: '4. Active Overhead (6t)' },
  { x: 247, y: 24, w: 52, h: 74, bottomLift: 14, label: '5. Tuck Drop (12t)' },
];

const chunNbPoses = [
  { x: 310, y: 18, w: 29, h: 94, bottomLift: 0, label: '1. Launch (4t)' },
  { x: 348, y: 23, w: 52, h: 74, bottomLift: 15, label: '2. Tuck Invert (3t)' },
  { x: 411, y: 25, w: 64, h: 77, bottomLift: 10, label: '3. Split Invert (3t)' },
  { x: 484, y: 18, w: 31, h: 90, bottomLift: 4, label: '4. Invert Crest (3t)' },
  { x: 522, y: 26, w: 64, h: 86, bottomLift: 0, label: '5. Active Dive (6t)' },
  { x: 595, y: 35, w: 53, h: 70, bottomLift: 7, label: '6. Pounce Land (16t)' },
];

const panelW = 260;
const panelH = 290;
const bg = '#182831';
const headerBg = '#101b22';
const board = createCanvas(6 * panelW, 4 * panelH + 220);
const bctx = board.getContext('2d');
bctx.fillStyle = headerBg;
bctx.fillRect(0, 0, board.width, board.height);

const scC = 2.86;
const scL = 0.66;
const floorPanelY = panelH - 18;
const centerPanelX = panelW / 2;

function drawRow(
  yTop: number,
  title: string,
  chunList: typeof chunFkPoses,
  lorenaList: Canvas[],
  isChun: boolean
) {
  bctx.fillStyle = '#f1f5f9';
  bctx.font = 'bold 17px sans-serif';
  bctx.fillText(title, 16, yTop + 24);
  for (let i = 0; i < chunList.length; i++) {
    const pan = createCanvas(panelW, panelH);
    const ctx = pan.getContext('2d');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, panelW, panelH);
    if (isChun) {
      const cp = chunList[i];
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(
        chunRow3Fk,
        cp.x,
        cp.y,
        cp.w,
        cp.h,
        Math.round(centerPanelX - (cp.w / 2) * scC),
        Math.round(floorPanelY - (cp.h + cp.bottomLift) * scC),
        Math.round(cp.w * scC),
        Math.round(cp.h * scC)
      );
    } else {
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(
        lorenaList[i],
        0,
        0,
        w,
        h,
        Math.round(centerPanelX - (w / 2) * scL),
        Math.round(floorPanelY - floorY2x * scL),
        Math.round(w * scL),
        Math.round(h * scL)
      );
    }
    ctx.strokeStyle = '#74b5be';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(14, floorPanelY + 2);
    ctx.lineTo(panelW - 14, floorPanelY + 2);
    ctx.stroke();
    bctx.drawImage(pan, i * panelW, yTop + 34);
  }
}

const r1 = 0;
const r2 = panelH + 40;
const r3 = 2 * panelH + 108;
const r4 = 3 * panelH + 148;

drawRow(r1, 'Chun-Li  /  Super Street Fighter II Forward M. Kick - Flip Kick (5 frames)', chunFkPoses, fkData.frames, true);
drawRow(r2, 'Luscious Lorena  /  Gameplay forwardAttack2M - Flip Kick (12t, 6t, 12t overhead)', chunFkPoses, fkData.frames, false);
bctx.fillStyle = '#e2e8f0';
bctx.font = 'bold 13px sans-serif';
chunFkPoses.forEach((p, i) => bctx.fillText(p.label, 14 + i * panelW, r2 + panelH + 54));

drawRow(r3, 'Chun-Li  /  Super Street Fighter II Forward H. Kick - Neck Breaker Kick (6 frames)', chunNbPoses, nbData.frames, true);
drawRow(r4, 'Luscious Lorena  /  Gameplay forwardAttack2H - Neck Breaker Kick (13t, 6t, 16t)', chunNbPoses, nbData.frames, false);
chunNbPoses.forEach((p, i) => bctx.fillText(p.label, 14 + i * panelW, r4 + panelH + 54));

await writeFile('output/lorena-forward-kicks-comparison.png', board.toBuffer('image/png'));

// Side-by-side animated GIF showing advancing Forward M. Kick & Forward H. Kick
const combinedTrace = [...fkRun.trace, ...nbRun.trace];
const gifW = 360;
const gifH = 310;
const gifFloor = 286;
const gifStartX = 126;
const gifFramePaths: string[] = [];
const lorenaIdle0 = drawExpected(standIdleSrc, 0, 384, 400);

for (let k = 0; k < combinedTrace.length; k++) {
  const s = combinedTrace[k];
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

  const shiftX = s.dx * scL * 0.9;
  gc.imageSmoothingEnabled = false;
  if (s.animId === 'forwardAttack2M' || s.animId === 'forwardAttack2H') {
    const cp = s.animId === 'forwardAttack2M' ? chunFkPoses[s.frame] : chunNbPoses[s.frame];
    gc.drawImage(
      chunRow3Fk,
      cp.x,
      cp.y,
      cp.w,
      cp.h,
      Math.round(gifStartX + shiftX - (cp.w / 2) * scC),
      Math.round(32 + gifFloor - (cp.h + cp.bottomLift) * scC),
      Math.round(cp.w * scC),
      Math.round(cp.h * scC)
    );
  } else {
    gc.drawImage(
      chunIdleClean,
      chunIdlePose.x,
      chunIdlePose.y,
      chunIdlePose.w,
      chunIdlePose.h,
      Math.round(gifStartX + shiftX - chunIdlePose.midX * scC),
      Math.round(32 + gifFloor - chunIdlePose.h * scC),
      Math.round(chunIdlePose.w * scC),
      Math.round(chunIdlePose.h * scC)
    );
  }

  gc.imageSmoothingEnabled = true;
  if (s.animId === 'forwardAttack2M' || s.animId === 'forwardAttack2H') {
    const lorenaFrame = (s.animId === 'forwardAttack2M' ? fkData : nbData).frames[s.frame];
    gc.drawImage(
      lorenaFrame,
      0,
      0,
      w,
      h,
      Math.round(gifW + gifStartX + shiftX - (w / 2) * scL),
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
      Math.round(gifW + gifStartX + shiftX - 192 * scL),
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

  const labelMove =
    s.animId === 'forwardAttack2M'
      ? 'Flip Kick (Fwd+M.Kick)'
      : s.animId === 'forwardAttack2H'
        ? 'Neck Breaker (Fwd+H.Kick)'
        : 'Stand';
  gc.fillStyle = '#cbd5e1';
  gc.font = '14px sans-serif';
  gc.fillText(`${labelMove} · ${s.phase}  /  Half speed`, 16, gifH + 54);
  const fpath = `output/lorena-fwdkick-gif-frame-${String(k).padStart(2, '0')}.png`;
  await writeFile(fpath, gf.toBuffer('image/png'));
  gifFramePaths.push(fpath);
}

execFileSync('convert', ['-delay', '6', '-loop', '0', ...gifFramePaths, 'output/lorena-forward-kicks.gif']);

await writeFile(
  'output/lorena-forward-kicks-review.json',
  JSON.stringify(
    {
      atlasMatchesGameplayAndInspector: true,
      mirrored: true,
      noClipping: true,
      sharedFlipPosesMatch: true,
      cellSize2x: { width: w, height: h, footPivotX: px, footPivotY: py },
      forwardAttack2M: {
        timing: { startup: 12, active: 6, recovery: 12, frameDurations: [4, 4, 4, 6, 12] },
        hitbox: fkRun.capturedHitbox,
        bounds: fkData.bounds,
      },
      forwardAttack2H: {
        timing: { startup: 13, active: 6, recovery: 16, frameDurations: [4, 3, 3, 3, 6, 16] },
        hitbox: nbRun.capturedHitbox,
        bounds: nbData.bounds,
      },
    },
    null,
    2
  ) + '\n'
);

console.log('Lorena Forward Kicks verification passed:', {
  fkHitbox: fkRun.capturedHitbox,
  nbHitbox: nbRun.capturedHitbox,
});
