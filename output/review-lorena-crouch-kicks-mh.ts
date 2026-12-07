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

const cmMeta = animationFor('lorena', 'crouchAttack2M');
const chMeta = animationFor('lorena', 'crouchAttack2');
for (const m of [cmMeta, chMeta]) {
  assert.equal(m.frameCount, 3);
  assert.equal(m.frameWidth, 224);
  assert.equal(m.frameHeight, 200);
  assert.equal(m.footPivotX, 96);
  assert.equal(m.footPivotY, 184);
}

const w = cmMeta.frameWidth * 2;
const h = cmMeta.frameHeight * 2;
const px = cmMeta.footPivotX * 2;
const py = cmMeta.footPivotY * 2;
const floorY2x = 374;

const cmSrc = await loadImage('public/assets/animations/lorena/crouch-medium-kick.png');
const chSrc = await loadImage('public/assets/animations/lorena/crouch-heavy-kick.png');
const crouchSrc = await loadImage('public/assets/animations/lorena/crouch.png');
assert.equal(cmSrc.width, w * 3);
assert.equal(chSrc.width, w * 3);

const bytes = (c: Canvas, cw = w, ch = h) => Buffer.from(c.getContext('2d').getImageData(0, 0, cw, ch).data);

const drawExpected = (img: Image, frameIdx: number, cw = w, ch = h) => {
  const c = createCanvas(cw, ch);
  c.getContext('2d').drawImage(img, frameIdx * cw, 0, cw, ch, 0, 0, cw, ch);
  return c;
};

function verifySheet(animId: 'crouchAttack2M' | 'crouchAttack2', srcImg: Image) {
  const frames: Canvas[] = [];
  const bounds: Array<{ frame: number; left: number; top: number; right: number; bottom: number }> = [];

  for (let i = 0; i < 3; i++) {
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

const cmData = verifySheet('crouchAttack2M', cmSrc);
const chData = verifySheet('crouchAttack2', chSrc);

assert(bytes(chData.frames[0]).equals(bytes(chData.frames[2])), 'Crouch H. Kick frame 0 and 2 match');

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

type TraceItem = { animId: 'crouchIdle' | 'crouchAttack2M' | 'crouchAttack2'; frame: number; phase: string };
function traceCrouchMove(button: 'a2M' | 'a2H', animId: 'crouchAttack2M' | 'crouchAttack2', totalTicks: number) {
  const trace: TraceItem[] = [];
  const state = makeFixture();
  const [lorena, opp] = state.fighters;
  lorena.x = 500;
  opp.x = 860;
  const empty = createEmptyInput();
  let capturedHitbox = { x: 0, y: 0, w: 0, h: 0 };

  for (let i = 0; i < 6; i++) {
    stepMatch(state, { ...empty, down: true }, empty);
    trace.push({ animId: 'crouchIdle', frame: 0, phase: 'crouch' });
  }

  const seen = new Set<number>();
  for (let t = 0; t < totalTicks; t++) {
    stepMatch(state, t === 0 ? { ...empty, down: true, [button]: true } : { ...empty, down: true }, empty);
    assert.equal(lorena.animId, animId);
    if (lorena.currentMove && t === 0) capturedHitbox = lorena.currentMove.hitbox;
    seen.add(lorena.animFrame);
    const phase = lorena.animFrame === 1 ? 'active' : lorena.animFrame === 0 ? 'startup' : 'recovery';
    trace.push({ animId, frame: lorena.animFrame, phase });
  }
  assert.equal(seen.size, 3);

  for (let i = 0; i < 6; i++) {
    stepMatch(state, { ...empty, down: true }, empty);
    trace.push({ animId: 'crouchIdle', frame: 0, phase: 'crouch' });
  }
  return { trace, capturedHitbox };
}

const cmRun = traceCrouchMove('a2M', 'crouchAttack2M', 22);
const chRun = traceCrouchMove('a2H', 'crouchAttack2', 30);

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
  cmData.frames[1],
  cmRun.capturedHitbox,
  'output/lorena-crouch-medium-kick-hitbox.png',
  'Lorena Crouch M. Kick'
);
await exportHitbox(
  chData.frames[1],
  chRun.capturedHitbox,
  'output/lorena-crouch-heavy-kick-hitbox.png',
  'Lorena Crouch H. Kick'
);

// Clean Chun-Li Row 4 Crouch M. Kick (x: 394..588) & Crouch H. Kick (x: 591..799) plus Row 1 deep Crouch pose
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
      const isBrownShadow = Math.abs(r - 112) <= 10 && Math.abs(g - 72) <= 10 && Math.abs(b - 24) <= 10;
      if (y < skipTop || (r <= 8 && g <= 8 && b <= 8) || isBrownShadow) {
        d.data[i + 3] = 0;
      }
    }
  }
  ctx.putImageData(d, 0, 0);
  return c;
};

const chunRow4Mh = cleanCrop(394, 365, 406, 85, 0);
const chunCrouchIdleClean = cleanCrop(635, 55, 92, 66, 0);

// Coordinates relative to chunRow4Mh (sx=394, sy=365, floor y=77)
const chunCmPoses = [
  { x: 5, y: 23, w: 47, h: 55, bottomLift: 0, label: '1. Spin Windup (6t)' },
  { x: 66, y: 29, w: 67, h: 49, bottomLift: 0, label: '2. Back-Turn Sweep (4t)' },
  { x: 147, y: 24, w: 44, h: 54, bottomLift: 0, label: '3. Follow-Through (12t)' },
];

const chunChPoses = [
  { x: 208, y: 21, w: 43, h: 54, bottomLift: 2, label: '1. Hand-Plant Tuck (7t)' },
  { x: 269, y: 20, w: 75, h: 61, bottomLift: -3, label: '2. Split Sweep Knockdown (5t)' },
  { x: 359, y: 21, w: 43, h: 54, bottomLift: 2, label: '3. Hand-Plant Recoil (18t)' },
];

const panelW = 280;
const panelH = 260;
const bg = '#182831';
const headerBg = '#101b22';
const board = createCanvas(3 * panelW, 4 * panelH + 220);
const bctx = board.getContext('2d');
bctx.fillStyle = headerBg;
bctx.fillRect(0, 0, board.width, board.height);

const scC = 2.86;
const scL = 0.72;
const floorPanelY = panelH - 18;
const centerPanelX = panelW / 2;

function drawRow(
  yTop: number,
  title: string,
  chunList: typeof chunCmPoses,
  lorenaList: Canvas[],
  isChun: boolean
) {
  bctx.fillStyle = '#f1f5f9';
  bctx.font = 'bold 17px sans-serif';
  bctx.fillText(title, 16, yTop + 24);
  for (let i = 0; i < 3; i++) {
    const pan = createCanvas(panelW, panelH);
    const ctx = pan.getContext('2d');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, panelW, panelH);
    if (isChun) {
      const cp = chunList[i];
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(
        chunRow4Mh,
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

drawRow(r1, 'Chun-Li  /  SSF2 Crouch M. Kick (3 frames)', chunCmPoses, cmData.frames, true);
drawRow(r2, 'Luscious Lorena  /  Gameplay crouchAttack2M (6t, 4t, 12t low)', chunCmPoses, cmData.frames, false);
bctx.fillStyle = '#e2e8f0';
bctx.font = 'bold 13px sans-serif';
chunCmPoses.forEach((p, i) => bctx.fillText(p.label, 14 + i * panelW, r2 + panelH + 54));

drawRow(r3, 'Chun-Li  /  SSF2 Crouch H. Kick (3 frames)', chunChPoses, chData.frames, true);
drawRow(r4, 'Luscious Lorena  /  Gameplay crouchAttack2 - Low Sweep (7t, 5t, 18t)', chunChPoses, chData.frames, false);
chunChPoses.forEach((p, i) => bctx.fillText(p.label, 14 + i * panelW, r4 + panelH + 54));

await writeFile('output/lorena-crouch-m-h-kick-comparison.png', board.toBuffer('image/png'));

// Side-by-side animated GIF: Crouch -> Crouch M. Kick -> Crouch -> Crouch H. Kick -> Crouch
const combinedTrace = [...cmRun.trace, ...chRun.trace];
const gifW = 360;
const gifH = 270;
const gifFloor = 248;
const gifStartX = 148;
const gifFramePaths: string[] = [];
const lorenaCrouch0 = drawExpected(crouchSrc, 0, 384, 400);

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

  gc.imageSmoothingEnabled = false;
  if (s.animId === 'crouchAttack2M' || s.animId === 'crouchAttack2') {
    const cp = s.animId === 'crouchAttack2M' ? chunCmPoses[s.frame] : chunChPoses[s.frame];
    gc.drawImage(
      chunRow4Mh,
      cp.x,
      cp.y,
      cp.w,
      cp.h,
      Math.round(gifStartX - 24 * scC),
      Math.round(32 + gifFloor - (cp.h + cp.bottomLift) * scC),
      Math.round(cp.w * scC),
      Math.round(cp.h * scC)
    );
  } else {
    gc.drawImage(
      chunCrouchIdleClean,
      0,
      4,
      92,
      60,
      Math.round(gifStartX - 42 * scC),
      Math.round(32 + gifFloor - 60 * scC),
      Math.round(92 * scC),
      Math.round(60 * scC)
    );
  }

  gc.imageSmoothingEnabled = true;
  if (s.animId === 'crouchAttack2M' || s.animId === 'crouchAttack2') {
    const lorenaFrame = (s.animId === 'crouchAttack2M' ? cmData : chData).frames[s.frame];
    gc.drawImage(
      lorenaFrame,
      0,
      0,
      w,
      h,
      Math.round(gifW + gifStartX - px * scL),
      Math.round(32 + gifFloor - floorY2x * scL),
      Math.round(w * scL),
      Math.round(h * scL)
    );
  } else {
    gc.drawImage(
      lorenaCrouch0,
      0,
      0,
      384,
      400,
      Math.round(gifW + gifStartX - 192 * scL),
      Math.round(32 + gifFloor - floorY2x * scL),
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
    s.animId === 'crouchAttack2M'
      ? 'Crouch M. Kick (S + I)'
      : s.animId === 'crouchAttack2'
        ? 'Crouch H. Kick Sweep (S + O)'
        : 'Crouch';
  gc.fillStyle = '#cbd5e1';
  gc.font = '14px sans-serif';
  gc.fillText(`${labelMove} · ${s.phase}  /  Half speed`, 16, gifH + 54);
  const fpath = `output/lorena-crouch-mh-gif-frame-${String(k).padStart(2, '0')}.png`;
  await writeFile(fpath, gf.toBuffer('image/png'));
  gifFramePaths.push(fpath);
}

execFileSync('convert', [
  '-delay',
  '6',
  '-loop',
  '0',
  ...gifFramePaths,
  'output/lorena-crouch-m-h-kick.gif',
]);

await writeFile(
  'output/lorena-crouch-m-h-kick-review.json',
  JSON.stringify(
    {
      atlasMatchesGameplayAndInspector: true,
      mirrored: true,
      noClipping: true,
      symmetricHeavySweepMatches: true,
      cellSize2x: { width: w, height: h, footPivotX: px, footPivotY: py },
      crouchAttack2M: {
        timing: { startup: 6, active: 4, recovery: 12, frameDurations: [6, 4, 12] },
        hitbox: cmRun.capturedHitbox,
        bounds: cmData.bounds,
      },
      crouchAttack2: {
        timing: { startup: 7, active: 5, recovery: 18, frameDurations: [7, 5, 18] },
        hitbox: chRun.capturedHitbox,
        bounds: chData.bounds,
      },
    },
    null,
    2
  ) + '\n'
);

console.log('Lorena Crouch M. Kick & Crouch H. Kick verification passed:', {
  cmHitbox: cmRun.capturedHitbox,
  chHitbox: chRun.capturedHitbox,
});
