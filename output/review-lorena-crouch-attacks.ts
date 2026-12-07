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

const cpMeta = animationFor('lorena', 'crouchAttack1');
const clkMeta = animationFor('lorena', 'crouchAttack2L');
for (const m of [cpMeta, clkMeta]) {
  assert.equal(m.frameCount, 3);
  assert.equal(m.frameWidth, 224);
  assert.equal(m.frameHeight, 200);
  assert.equal(m.footPivotX, 96);
  assert.equal(m.footPivotY, 184);
}

const w = cpMeta.frameWidth * 2;
const h = cpMeta.frameHeight * 2;
const px = cpMeta.footPivotX * 2;
const py = cpMeta.footPivotY * 2;
const floorY2x = 374;

const cpSrc = await loadImage('public/assets/animations/lorena/crouch-punch.png');
const clkSrc = await loadImage('public/assets/animations/lorena/crouch-light-kick.png');
const crouchSrc = await loadImage('public/assets/animations/lorena/crouch.png');
assert.equal(cpSrc.width, w * 3);
assert.equal(clkSrc.width, w * 3);

const bytes = (c: Canvas, cw = w, ch = h) => Buffer.from(c.getContext('2d').getImageData(0, 0, cw, ch).data);

const drawExpected = (img: Image, frameIdx: number, cw = w, ch = h) => {
  const c = createCanvas(cw, ch);
  c.getContext('2d').drawImage(img, frameIdx * cw, 0, cw, ch, 0, 0, cw, ch);
  return c;
};

function verifySheet(animId: 'crouchAttack1' | 'crouchAttack2L', srcImg: Image) {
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

const cpData = verifySheet('crouchAttack1', cpSrc);
const clkData = verifySheet('crouchAttack2L', clkSrc);

// Shared symmetric coil/tuck frames match byte-for-byte
assert(bytes(cpData.frames[0]).equals(bytes(cpData.frames[2])), 'Crouch Punch frame 0 and 2 match');
assert(bytes(clkData.frames[0]).equals(bytes(clkData.frames[2])), 'Crouch L. Kick frame 0 and 2 match');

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

type TraceItem = { animId: 'crouchIdle' | 'crouchAttack1' | 'crouchAttack2L'; frame: number; phase: string };
function traceCrouchMove(button: 'a1L' | 'a2L', animId: 'crouchAttack1' | 'crouchAttack2L') {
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
  for (let t = 0; t < 16; t++) {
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

const cpRun = traceCrouchMove('a1L', 'crouchAttack1');
const clkRun = traceCrouchMove('a2L', 'crouchAttack2L');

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
  cpData.frames[1],
  cpRun.capturedHitbox,
  'output/lorena-crouch-punch-hitbox.png',
  'Lorena Crouch Punch'
);
await exportHitbox(
  clkData.frames[1],
  clkRun.capturedHitbox,
  'output/lorena-crouch-light-kick-hitbox.png',
  'Lorena Crouch L. Kick'
);

// Clean Chun-Li Row 4 Crouch Punch (x: 0..213) & Crouch L. Kick (x: 215..392) plus Row 1 deep Crouch pose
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

const chunRow4 = cleanCrop(0, 365, 393, 85, 0);
const chunCrouchIdleClean = cleanCrop(635, 55, 92, 66, 0);

// Coordinates relative to chunRow4 (sx=0, sy=365, floor y=78)
const chunCpPoses = [
  { x: 11, y: 20, w: 50, h: 59, bottomLift: 0, label: '1. Coil Prep (4t)' },
  { x: 76, y: 20, w: 73, h: 59, bottomLift: 0, label: '2. Straight Punch (4t)' },
  { x: 160, y: 20, w: 50, h: 59, bottomLift: 0, label: '3. Coil Recoil (8t)' },
];

const chunClkPoses = [
  { x: 226, y: 27, w: 38, h: 51, bottomLift: 0, label: '1. Compact Tuck (4t)' },
  { x: 277, y: 38, w: 62, h: 42, bottomLift: -1, label: '2. Low Ankle Poke (4t)' },
  { x: 351, y: 27, w: 38, h: 51, bottomLift: 0, label: '3. Tuck Retract (8t)' },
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
  chunList: typeof chunCpPoses,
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
        chunRow4,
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

drawRow(r1, 'Chun-Li  /  SSF2 Crouch L./M./H. Punch (3 frames)', chunCpPoses, cpData.frames, true);
drawRow(r2, 'Luscious Lorena  /  Gameplay crouchAttack1 (4t, 4t, 8t)', chunCpPoses, cpData.frames, false);
bctx.fillStyle = '#e2e8f0';
bctx.font = 'bold 13px sans-serif';
chunCpPoses.forEach((p, i) => bctx.fillText(p.label, 14 + i * panelW, r2 + panelH + 54));

drawRow(r3, 'Chun-Li  /  SSF2 Crouch L. Kick (3 frames)', chunClkPoses, clkData.frames, true);
drawRow(r4, 'Luscious Lorena  /  Gameplay crouchAttack2L (4t, 4t, 8t low)', chunClkPoses, clkData.frames, false);
chunClkPoses.forEach((p, i) => bctx.fillText(p.label, 14 + i * panelW, r4 + panelH + 54));

await writeFile('output/lorena-crouch-punch-light-kick-comparison.png', board.toBuffer('image/png'));

// Side-by-side animated GIF: Crouch -> Crouch Punch -> Crouch -> Crouch L. Kick -> Crouch
const combinedTrace = [...cpRun.trace, ...clkRun.trace];
const gifW = 360;
const gifH = 270;
const gifFloor = 248;
const gifStartX = 152;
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
  if (s.animId === 'crouchAttack1' || s.animId === 'crouchAttack2L') {
    const cp = s.animId === 'crouchAttack1' ? chunCpPoses[s.frame] : chunClkPoses[s.frame];
    gc.drawImage(
      chunRow4,
      cp.x,
      cp.y,
      cp.w,
      cp.h,
      Math.round(gifStartX - 25 * scC),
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
  if (s.animId === 'crouchAttack1' || s.animId === 'crouchAttack2L') {
    const lorenaFrame = (s.animId === 'crouchAttack1' ? cpData : clkData).frames[s.frame];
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
    s.animId === 'crouchAttack1'
      ? 'Crouch Punch (S + Punch)'
      : s.animId === 'crouchAttack2L'
        ? 'Crouch L. Kick (S + U)'
        : 'Crouch';
  gc.fillStyle = '#cbd5e1';
  gc.font = '14px sans-serif';
  gc.fillText(`${labelMove} · ${s.phase}  /  Half speed`, 16, gifH + 54);
  const fpath = `output/lorena-crouch-pk-gif-frame-${String(k).padStart(2, '0')}.png`;
  await writeFile(fpath, gf.toBuffer('image/png'));
  gifFramePaths.push(fpath);
}

execFileSync('convert', [
  '-delay',
  '6',
  '-loop',
  '0',
  ...gifFramePaths,
  'output/lorena-crouch-punch-light-kick.gif',
]);

await writeFile(
  'output/lorena-crouch-punch-light-kick-review.json',
  JSON.stringify(
    {
      atlasMatchesGameplayAndInspector: true,
      mirrored: true,
      noClipping: true,
      symmetricPosesMatch: true,
      cellSize2x: { width: w, height: h, footPivotX: px, footPivotY: py },
      crouchAttack1: {
        timing: { startup: 4, active: 4, recovery: 8, frameDurations: [4, 4, 8] },
        hitbox: cpRun.capturedHitbox,
        bounds: cpData.bounds,
      },
      crouchAttack2L: {
        timing: { startup: 4, active: 4, recovery: 8, frameDurations: [4, 4, 8] },
        hitbox: clkRun.capturedHitbox,
        bounds: clkData.bounds,
      },
    },
    null,
    2
  ) + '\n'
);

console.log('Lorena Crouch Punch & Crouch L. Kick verification passed:', {
  cpHitbox: cpRun.capturedHitbox,
  clkHitbox: clkRun.capturedHitbox,
});
