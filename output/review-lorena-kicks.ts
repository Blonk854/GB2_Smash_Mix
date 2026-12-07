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

const lkMeta = animationFor('lorena', 'attack2L');
const mkMeta = animationFor('lorena', 'attack2M');
for (const [label, meta] of [
  ['attack2L', lkMeta],
  ['attack2M', mkMeta],
] as const) {
  assert.equal(meta.frameCount, 5, `Lorena ${label} must have 5 frames`);
  assert.equal(meta.frameWidth, 224, `Lorena ${label} logical width must be 224`);
  assert.equal(meta.frameHeight, 216, `Lorena ${label} logical height must be 216`);
  assert.equal(meta.footPivotX, 96, `Lorena ${label} footPivotX must be 96`);
  assert.equal(meta.footPivotY, 200, `Lorena ${label} footPivotY must be 200`);
}

const w = lkMeta.frameWidth * 2;
const h = lkMeta.frameHeight * 2;
const px = lkMeta.footPivotX * 2;
const py = lkMeta.footPivotY * 2;
const floorY2x = 406;

const lkSrc = await loadImage('public/assets/animations/lorena/light-kick.png');
const mkSrc = await loadImage('public/assets/animations/lorena/medium-kick.png');
const standIdleSrc = await loadImage('public/assets/animations/lorena/idle.png');
assert.equal(lkSrc.width, w * 5);
assert.equal(lkSrc.height, h);
assert.equal(mkSrc.width, w * 5);
assert.equal(mkSrc.height, h);

const bytes = (c: Canvas, cw = w, ch = h) => Buffer.from(c.getContext('2d').getImageData(0, 0, cw, ch).data);

const drawExpected = (img: Image, frameIdx: number, cw = w, ch = h) => {
  const c = createCanvas(cw, ch);
  c.getContext('2d').drawImage(img, frameIdx * cw, 0, cw, ch, 0, 0, cw, ch);
  return c;
};

type FrameBound = {
  frame: number;
  left: number;
  top: number;
  right: number;
  bottom: number;
  rearFoot: number;
  frontFoot: number;
  footMid: number;
};

function verifySheet(animId: 'attack2L' | 'attack2M', srcImg: Image) {
  const frames: Canvas[] = [];
  const bounds: FrameBound[] = [];

  for (let i = 0; i < 5; i++) {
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
    let rearFoot = w,
      frontFoot = 0;
    for (let y = bottom - 16; y <= bottom; y++) {
      for (let x = 0; x < w; x++) {
        if (p[(y * w + x) * 4 + 3] < 32) continue;
        rearFoot = Math.min(rearFoot, x);
        frontFoot = Math.max(frontFoot, x);
      }
    }
    assert(left > 0 && top > 0 && right < w - 1 && bottom < h - 1, `Clipped ${animId} frame ${i}`);
    bounds.push({
      frame: i,
      left,
      top,
      right,
      bottom,
      rearFoot,
      frontFoot,
      footMid: Number(((rearFoot + frontFoot) / 2).toFixed(1)),
    });
    frames.push(game);
  }

  assert(bytes(frames[3]).equals(bytes(frames[1])), `${animId} frame 3 must equal frame 1`);
  assert(bytes(frames[4]).equals(bytes(frames[0])), `${animId} frame 4 must equal frame 0`);
  for (let i = 1; i < 5; i++) {
    assert(
      Math.abs(bounds[i].footMid - bounds[0].footMid) <= 3,
      `${animId} planted rear sneaker must stay locked on frame ${i} (${bounds[i].footMid} vs ${bounds[0].footMid})`
    );
  }
  return { frames, bounds };
}

const lkData = verifySheet('attack2L', lkSrc);
const mkData = verifySheet('attack2M', mkSrc);
assert(bytes(lkData.frames[0]).equals(bytes(mkData.frames[0])), 'L. Kick and M. Kick share pose 0');
assert(bytes(lkData.frames[1]).equals(bytes(mkData.frames[1])), 'L. Kick and M. Kick share pose 1');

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

const a2LMove = CHARACTERS.lorena.moves.a2L;
const a2MMove = CHARACTERS.lorena.moves.a2M;

function runTraceAndVerify(button: 'a2L' | 'a2M', animId: 'attack2L' | 'attack2M', distances: number[]) {
  const move = CHARACTERS.lorena.moves[button];
  const totalTicks = move.startup + move.active + move.recovery;
  const trace: Array<{ animId: 'idle' | 'attack2L' | 'attack2M'; frame: number; phase: string }> = [];

  for (const facing of [1, -1] as const) {
    const state = makeFixture();
    const [lorena, opp] = state.fighters;
    lorena.x = 500;
    opp.x = lorena.x + facing * 300;
    const empty = createEmptyInput();

    for (let i = 0; i < 5; i++) {
      stepMatch(state, empty, empty);
      assert.equal(lorena.animId, 'idle');
      if (facing === 1) trace.push({ animId: 'idle', frame: 0, phase: 'idle' });
    }

    const seen = new Set<number>();
    for (let t = 0; t < totalTicks; t++) {
      stepMatch(state, t === 0 ? { ...empty, [button]: true } : empty, empty);
      assert.equal(lorena.state, 'ATTACK', `${animId} tick ${t} facing ${facing} should be ATTACK`);
      assert.equal(lorena.animId, animId, `${animId} tick ${t} facing ${facing} should be ${animId}`);
      const sf = lorena.stateFrame;
      const expected =
        sf < move.startup / 2
          ? 0
          : sf < move.startup
            ? 1
            : sf < move.startup + move.active
              ? 2
              : sf - (move.startup + move.active) < move.recovery / 2
                ? 3
                : 4;
      assert.equal(lorena.animFrame, expected, `${animId} tick ${t} expected frame ${expected}, got ${lorena.animFrame}`);
      seen.add(lorena.animFrame);
      if (facing === 1) {
        const phase = expected <= 1 ? 'startup' : expected === 2 ? 'active' : 'recovery';
        trace.push({ animId, frame: lorena.animFrame, phase });
      }
    }
    assert.equal(seen.size, 5, `${animId} must display all 5 frames`);

    for (let i = 0; i < 5; i++) {
      stepMatch(state, empty, empty);
      assert.equal(lorena.state, 'IDLE');
      assert.equal(lorena.animId, 'idle');
      if (facing === 1) trace.push({ animId: 'idle', frame: 0, phase: 'idle' });
    }
  }

  for (const facing of [1, -1] as const) {
    for (const dist of distances) {
      const state = makeFixture();
      const [lorena, opp] = state.fighters;
      lorena.x = 500;
      opp.x = lorena.x + facing * dist;
      const startHp = opp.health;
      const empty = createEmptyInput();
      let hitFrame = -1;

      for (let t = 0; t < totalTicks + 2; t++) {
        stepMatch(state, t === 0 ? { ...empty, [button]: true } : empty, empty);
        if (opp.health < startHp && hitFrame < 0) {
          hitFrame = lorena.animFrame;
          break;
        }
      }
      assert.equal(startHp - opp.health, move.damage, `${animId} must deal ${move.damage} dmg (facing ${facing}, dist ${dist})`);
      assert.equal(hitFrame, 2, `${animId} must connect on frame 2 (facing ${facing}, dist ${dist}), got ${hitFrame}`);
    }
  }
  return trace;
}

const lkTrace = runTraceAndVerify('a2L', 'attack2L', [100, 128]);
const mkTrace = runTraceAndVerify('a2M', 'attack2M', [95, 120]);

// Export hitbox visual overlays on active frame 2
const hbToCell = (val: number) => (val * VISUAL_HITBOX_SCALE) / CHARACTERS.lorena.spriteScale * 2;
async function exportHitbox(frameCanvas: Canvas, move: typeof a2LMove, outPath: string, title: string) {
  const hbCanvas = createCanvas(w, h);
  const hctx = hbCanvas.getContext('2d');
  hctx.fillStyle = '#182831';
  hctx.fillRect(0, 0, w, h);
  hctx.drawImage(frameCanvas, 0, 0);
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
  hctx.moveTo(0, floorY2x);
  hctx.lineTo(w, floorY2x);
  hctx.stroke();
  hctx.fillStyle = '#f1f5f9';
  hctx.font = 'bold 14px sans-serif';
  hctx.fillText(title, 12, 22);
  await writeFile(outPath, hbCanvas.toBuffer('image/png'));
}

await exportHitbox(
  lkData.frames[2],
  a2LMove,
  'output/lorena-light-kick-hitbox.png',
  `Lorena a2L Hitbox { x:${a2LMove.hitbox.x}, y:${a2LMove.hitbox.y}, w:${a2LMove.hitbox.w}, h:${a2LMove.hitbox.h} }`
);
await exportHitbox(
  mkData.frames[2],
  a2MMove,
  'output/lorena-medium-kick-hitbox.png',
  `Lorena a2M Hitbox { x:${a2MMove.hitbox.x}, y:${a2MMove.hitbox.y}, w:${a2MMove.hitbox.w}, h:${a2MMove.hitbox.h} }`
);

// Clean Chun-Li Row 3 L. Kick & M. Kick (y: 228..339, x: 0..405) & idle[0] (x: 0..60, y: 0..117)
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
      if (y < skipTop || (r === 0 && g === 0 && b === 0) || (r === 112 && g === 72 && b === 24)) {
        d.data[i + 3] = 0;
      }
    }
  }
  ctx.putImageData(d, 0, 0);
  return c;
};

const chunRow3Clean = cleanCrop(0, 228, 405, 112, 18);
const chunIdleClean = cleanCrop(0, 0, 60, 117, 18);

const chunPose0 = { x: 10, y: 33, w: 40, h: 78, anchorX: 11 };
const chunPose1 = { x: 66, y: 29, w: 43, h: 82, anchorX: 12.5 };
const chunPose2L = { x: 135, y: 26, w: 62, h: 85, anchorX: 4.5 };
const chunPose2M = { x: 210, y: 28, w: 64, h: 83, anchorX: 19 };
const chunIdlePose = { x: 8, y: 35, w: 42, h: 75, anchorX: 20.5 };

const chunLkSeq = [
  { ...chunPose0, label: '1. Startup A (2t)' },
  { ...chunPose1, label: '2. Startup B (2t)' },
  { ...chunPose2L, label: '3. Active L.Kick (4t)' },
  { ...chunPose1, label: '4. Recovery A (4t)' },
  { ...chunPose0, label: '5. Recovery B (4t)' },
];
const chunMkSeq = [
  { ...chunPose0, label: '1. Startup A (4t)' },
  { ...chunPose1, label: '2. Startup B (3t)' },
  { ...chunPose2M, label: '3. Active M.Kick (4t)' },
  { ...chunPose1, label: '4. Recovery A (7t)' },
  { ...chunPose0, label: '5. Recovery B (6t)' },
];

// Build 4-row comparison board (Chun-Li L.Kick, Lorena L.Kick, Chun-Li M.Kick, Lorena M.Kick)
const panelW = 280;
const panelH = 290;
const bg = '#182831';
const headerBg = '#101b22';
const board = createCanvas(5 * panelW, 4 * panelH + 220);
const bctx = board.getContext('2d');
bctx.fillStyle = headerBg;
bctx.fillRect(0, 0, board.width, board.height);

const scC = 2.86;
const scL = 0.66;
const floorPanelY = panelH - 18;
const plantedPanelX = 112; // Leaves ~168px forward kick clearance inside 280px panel

function drawCompareRow(
  yTop: number,
  title: string,
  chunSeq: typeof chunLkSeq,
  lorenaFrames: Canvas[],
  isChun: boolean
) {
  bctx.fillStyle = '#f1f5f9';
  bctx.font = 'bold 17px sans-serif';
  bctx.fillText(title, 16, yTop + 24);
  for (let i = 0; i < 5; i++) {
    const pan = createCanvas(panelW, panelH);
    const ctx = pan.getContext('2d');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, panelW, panelH);
    if (isChun) {
      const cp = chunSeq[i];
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(
        chunRow3Clean,
        cp.x,
        cp.y,
        cp.w,
        cp.h,
        Math.round(plantedPanelX - cp.anchorX * scC),
        Math.round(floorPanelY - cp.h * scC),
        Math.round(cp.w * scC),
        Math.round(cp.h * scC)
      );
    } else {
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(
        lorenaFrames[i],
        0,
        0,
        w,
        h,
        Math.round(plantedPanelX - 151 * scL),
        Math.round(floorPanelY - floorY2x * scL),
        Math.round(w * scL),
        Math.round(h * scL)
      );
    }
    ctx.strokeStyle = '#74b5be';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(16, floorPanelY + 2);
    ctx.lineTo(panelW - 16, floorPanelY + 2);
    ctx.stroke();

    bctx.drawImage(pan, i * panelW, yTop + 34);
  }
}

const row1Y = 0;
const row2Y = panelH + 40;
const row3Y = 2 * panelH + 108;
const row4Y = 3 * panelH + 148;

drawCompareRow(row1Y, 'Chun-Li  /  Super Street Fighter II Standing L. Kick (5 frames)', chunLkSeq, lkData.frames, true);
drawCompareRow(
  row2Y,
  `Luscious Lorena  /  Gameplay attack2L (${a2LMove.startup}t startup, ${a2LMove.active}t active, ${a2LMove.recovery}t recovery)`,
  chunLkSeq,
  lkData.frames,
  false
);
bctx.fillStyle = '#e2e8f0';
bctx.font = 'bold 13px sans-serif';
for (let i = 0; i < 5; i++) {
  bctx.fillText(chunLkSeq[i].label, 14 + i * panelW, row2Y + panelH + 54);
}

drawCompareRow(row3Y, 'Chun-Li  /  Super Street Fighter II Standing M. Kick (5 frames)', chunMkSeq, mkData.frames, true);
drawCompareRow(
  row4Y,
  `Luscious Lorena  /  Gameplay attack2M (${a2MMove.startup}t startup, ${a2MMove.active}t active, ${a2MMove.recovery}t recovery)`,
  chunMkSeq,
  mkData.frames,
  false
);
bctx.fillStyle = '#e2e8f0';
bctx.font = 'bold 13px sans-serif';
for (let i = 0; i < 5; i++) {
  bctx.fillText(chunMkSeq[i].label, 14 + i * panelW, row4Y + panelH + 54);
}

await writeFile('output/lorena-light-medium-kick-comparison.png', board.toBuffer('image/png'));

// Build side-by-side animated GIF: Idle -> L. Kick -> Idle -> M. Kick -> Idle
const combinedTrace = [...lkTrace, ...mkTrace];
const gifW = 320;
const gifH = 310;
const gifFloor = 286;
const gifCenter = 136;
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

  const cp =
    s.animId === 'attack2L'
      ? chunLkSeq[s.frame]
      : s.animId === 'attack2M'
        ? chunMkSeq[s.frame]
        : chunIdlePose;
  const cSrc = s.animId === 'idle' ? chunIdleClean : chunRow3Clean;

  gc.imageSmoothingEnabled = false;
  gc.drawImage(
    cSrc,
    cp.x,
    cp.y,
    cp.w,
    cp.h,
    Math.round(gifCenter - cp.anchorX * scC),
    Math.round(32 + gifFloor - cp.h * scC),
    Math.round(cp.w * scC),
    Math.round(cp.h * scC)
  );

  gc.imageSmoothingEnabled = true;
  if (s.animId === 'attack2L' || s.animId === 'attack2M') {
    const lorenaFrame = (s.animId === 'attack2L' ? lkData : mkData).frames[s.frame];
    gc.drawImage(
      lorenaFrame,
      0,
      0,
      w,
      h,
      Math.round(gifW + gifCenter - 151 * scL),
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
      Math.round(gifW + gifCenter - 192 * scL),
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

  const labelMove = s.animId === 'attack2L' ? 'L. Kick' : s.animId === 'attack2M' ? 'M. Kick' : 'Stand';
  gc.fillStyle = '#cbd5e1';
  gc.font = '14px sans-serif';
  gc.fillText(`Stand -> L. Kick -> Stand -> M. Kick (${labelMove}: ${s.phase})  /  Half speed`, 16, gifH + 54);
  const fpath = `output/lorena-lmkick-gif-frame-${String(k).padStart(2, '0')}.png`;
  await writeFile(fpath, gf.toBuffer('image/png'));
  gifFramePaths.push(fpath);
}

execFileSync('convert', ['-delay', '6', '-loop', '0', ...gifFramePaths, 'output/lorena-light-medium-kick.gif']);

await writeFile(
  'output/lorena-light-medium-kick-review.json',
  JSON.stringify(
    {
      atlasMatchesGameplayAndInspector: true,
      mirrored: true,
      noClipping: true,
      sharedStartupRecoveryPosesMatch: true,
      cellSize2x: { width: w, height: h, footPivotX: px, footPivotY: py },
      a2L: {
        timing: {
          startup: a2LMove.startup,
          active: a2LMove.active,
          recovery: a2LMove.recovery,
          totalTicks: a2LMove.startup + a2LMove.active + a2LMove.recovery,
          frameDurations: [2, 2, 4, 4, 4],
        },
        hitLevel: a2LMove.hitLevel,
        hitbox: a2LMove.hitbox,
        damage: a2LMove.damage,
        bounds: lkData.bounds,
      },
      a2M: {
        timing: {
          startup: a2MMove.startup,
          active: a2MMove.active,
          recovery: a2MMove.recovery,
          totalTicks: a2MMove.startup + a2MMove.active + a2MMove.recovery,
          frameDurations: [4, 3, 4, 7, 6],
        },
        hitLevel: a2MMove.hitLevel,
        hitbox: a2MMove.hitbox,
        damage: a2MMove.damage,
        bounds: mkData.bounds,
      },
      hitVerifiedBothDirectionsMidAndTipOnFrame2: true,
    },
    null,
    2
  ) + '\n'
);

console.log('Lorena L. Kick & M. Kick verification passed:', {
  a2L: { hitbox: a2LMove.hitbox, damage: a2LMove.damage, bounds: lkData.bounds },
  a2M: { hitbox: a2MMove.hitbox, damage: a2MMove.damage, bounds: mkData.bounds },
});
