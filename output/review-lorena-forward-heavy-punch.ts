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

const meta = animationFor('lorena', 'forwardAttack1H');
assert.equal(meta.frameCount, 3, 'Lorena forwardAttack1H must have 3 frames');
assert.equal(meta.frameWidth, 192, 'Lorena forwardAttack1H logical width must be 192');
assert.equal(meta.frameHeight, 200, 'Lorena forwardAttack1H logical height must be 200');

const w = meta.frameWidth * 2;
const h = meta.frameHeight * 2;
const px = meta.footPivotX * 2;
const py = meta.footPivotY * 2;

const fhpSrc = await loadImage('public/assets/animations/lorena/forward-heavy-punch.png');
const standIdleSrc = await loadImage('public/assets/animations/lorena/idle.png');
assert.equal(fhpSrc.width, w * 3);
assert.equal(fhpSrc.height, h);

const bytes = (c: Canvas) => Buffer.from(c.getContext('2d').getImageData(0, 0, w, h).data);

const drawExpected = (img: Image, frameIdx: number) => {
  const c = createCanvas(w, h);
  c.getContext('2d').drawImage(img, frameIdx * w, 0, w, h, 0, 0, w, h);
  return c;
};

const frames: Canvas[] = [];
const bounds: Array<{ frame: number; left: number; top: number; right: number; bottom: number; rearFoot: number; frontFoot: number }> = [];

for (let i = 0; i < 3; i++) {
  const expected = drawExpected(fhpSrc, i);
  const game = createCanvas(w, h);
  const inspector = createCanvas(w, h);
  spriteRegistry.drawSpriteFrame(
    game.getContext('2d') as unknown as CanvasRenderingContext2D,
    'lorena',
    'forwardAttack1H',
    i,
    px,
    py,
    1,
    2
  );
  renderCharacterInspectorFrame(inspector as unknown as HTMLCanvasElement, 'lorena', 'forwardAttack1H', i, false, 2);
  assert(bytes(expected).equals(bytes(game)), `Game forwardAttack1H frame ${i} differs from painted atlas`);
  assert(bytes(expected).equals(bytes(inspector)), `Inspector forwardAttack1H frame ${i} differs from painted atlas`);

  const flipped = createCanvas(w, h);
  const ref = createCanvas(w, h);
  const rc = ref.getContext('2d');
  rc.translate(w, 0);
  rc.scale(-1, 1);
  rc.drawImage(expected, 0, 0);
  spriteRegistry.drawSpriteFrame(
    flipped.getContext('2d') as unknown as CanvasRenderingContext2D,
    'lorena',
    'forwardAttack1H',
    i,
    w - px,
    py,
    -1,
    2
  );
  assert(bytes(flipped).equals(bytes(ref)), `Mirrored forwardAttack1H frame ${i} differs`);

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
  let rearFoot = w, frontFoot = 0;
  for (let y = bottom - 32; y <= bottom; y++) {
    for (let x = 0; x < w; x++) {
      if (p[(y * w + x) * 4 + 3] < 32) continue;
      rearFoot = Math.min(rearFoot, x);
      frontFoot = Math.max(frontFoot, x);
    }
  }
  assert(left > 0 && top > 0 && right < w - 1 && bottom < h - 1, `Clipped forwardAttack1H frame ${i}`);
  bounds.push({ frame: i, left, top, right, bottom, rearFoot, frontFoot });
  frames.push(game);
}

assert(bytes(frames[0]).equals(bytes(frames[2])), 'forwardAttack1H frame 2 must equal frame 0');
assert(Math.abs(bounds[0].rearFoot - bounds[1].rearFoot) <= 2, 'Rear sneaker must stay planted between frames 0 and 1');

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

const baseMove = CHARACTERS.lorena.moves.a1H;
const totalTicks = baseMove.startup + baseMove.active + baseMove.recovery;
const expectedHitbox = { x: 22, y: -138, w: 54, h: 38 };
const trace: Array<{ animId: string; frame: number; phase: string }> = [];

// Verify 60 Hz whiff timing & exact frame sync in both facing directions with Forward + L
for (const facing of [1, -1] as const) {
  const state = makeFixture();
  const [lorena, opp] = state.fighters;
  lorena.x = 500;
  opp.x = lorena.x + facing * 320;
  const empty = createEmptyInput();
  const fwdPress = facing === 1 ? { ...empty, right: true, a1H: true } : { ...empty, left: true, a1H: true };

  for (let i = 0; i < 6; i++) {
    stepMatch(state, empty, empty);
    assert.equal(lorena.animId, 'idle');
    if (facing === 1) trace.push({ animId: 'idle', frame: 0, phase: 'idle' });
  }

  for (let t = 0; t < totalTicks; t++) {
    stepMatch(state, t === 0 ? fwdPress : empty, empty);
    assert.equal(lorena.state, 'ATTACK', `Tick ${t} facing ${facing} should be ATTACK`);
    assert.equal(lorena.animId, 'forwardAttack1H', `Tick ${t} facing ${facing} should be forwardAttack1H`);
    const sf = lorena.stateFrame;
    const expectedFrame: number = sf < baseMove.startup ? 0 : sf < baseMove.startup + baseMove.active ? 1 : 2;
    assert.equal(
      lorena.animFrame,
      expectedFrame,
      `Tick ${t} (stateFrame=${sf}) expected frame ${expectedFrame}, got ${lorena.animFrame}`
    );
    if (facing === 1) {
      const phase = expectedFrame === 0 ? 'startup' : expectedFrame === 1 ? 'active' : 'recovery';
      trace.push({ animId: 'forwardAttack1H', frame: lorena.animFrame, phase });
    }
  }

  for (let i = 0; i < 6; i++) {
    stepMatch(state, empty, empty);
    assert.equal(lorena.state, 'IDLE');
    assert.equal(lorena.animId, 'idle');
    if (facing === 1) trace.push({ animId: 'idle', frame: 0, phase: 'idle' });
  }
}

// Verify hit detection connects during active frame 1 in both directions
for (const facing of [1, -1] as const) {
  const state = makeFixture();
  const [lorena, opp] = state.fighters;
  lorena.x = 500;
  opp.x = lorena.x + facing * 96;
  const startHp = opp.health;
  const empty = createEmptyInput();
  const fwdPress = facing === 1 ? { ...empty, right: true, a1H: true } : { ...empty, left: true, a1H: true };
  let hitFrame = -1;

  for (let t = 0; t < totalTicks + 2; t++) {
    stepMatch(state, t === 0 ? fwdPress : empty, empty);
    if (opp.health < startHp && hitFrame < 0) {
      hitFrame = lorena.animFrame;
      break;
    }
  }
  assert.equal(startHp - opp.health, baseMove.damage, `forwardAttack1H must deal ${baseMove.damage} dmg facing ${facing}`);
  assert.equal(hitFrame, 1, `forwardAttack1H must connect on frame 1 facing ${facing}, got ${hitFrame}`);
}

// Export hitbox overlay on active frame 1
const hbCanvas = createCanvas(w, h);
const hctx = hbCanvas.getContext('2d');
hctx.fillStyle = '#182831';
hctx.fillRect(0, 0, w, h);
hctx.drawImage(frames[1], 0, 0);
const hbToCell = (val: number) => ((val * VISUAL_HITBOX_SCALE) / CHARACTERS.lorena.spriteScale) * 2;
hctx.strokeStyle = '#f43f5e';
hctx.fillStyle = 'rgba(244, 63, 94, 0.24)';
hctx.lineWidth = 3;
const hbx = px + hbToCell(expectedHitbox.x);
const hby = py + hbToCell(expectedHitbox.y);
const hbw = hbToCell(expectedHitbox.w);
const hbh = hbToCell(expectedHitbox.h);
hctx.fillRect(hbx, hby, hbw, hbh);
hctx.strokeRect(hbx, hby, hbw, hbh);
hctx.strokeStyle = '#74b5be';
hctx.lineWidth = 2;
hctx.beginPath();
hctx.moveTo(0, 374);
hctx.lineTo(w, 374);
hctx.stroke();
await writeFile('output/lorena-forward-heavy-punch-hitbox.png', hbCanvas.toBuffer('image/png'));

// Clean Chun-Li Forward H. Punch box (x: 819..1005, y: 118..228) & idle[0] (x: 0..60, y: 0..117)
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

const chunFhpClean = cleanCrop(819, 118, 187, 111, 18);
const chunIdleClean = cleanCrop(0, 0, 60, 117, 18);

// Anchor pose 0 at foot midpoint (24.5), lock pose 1 rear boot at the exact same x (anchorX = 24.5 since both start at local x=0!)
const chunPoses = [
  { x: 5, y: 27, w: 50, h: 76, anchorX: 24.5, label: `1. Startup (${baseMove.startup}t) - Double-Palm Chamber` },
  { x: 63, y: 30, w: 60, h: 73, anchorX: 24.5, label: `2. Active (${baseMove.active}t) - Double Palm Strike` },
  { x: 131, y: 27, w: 50, h: 76, anchorX: 24.5, label: `3. Recovery (${baseMove.recovery}t) - Double-Palm Chamber` },
];
const chunIdlePose = { x: 8, y: 35, w: 42, h: 75, anchorX: 20.5 };

// Side-by-side 3-frame still comparison board
const panelW = 320;
const panelH = 290;
const bg = '#182831';
const headerBg = '#101b22';
const board = createCanvas(3 * panelW, 2 * panelH + 124);
const bctx = board.getContext('2d');
bctx.fillStyle = headerBg;
bctx.fillRect(0, 0, board.width, board.height);
bctx.fillStyle = '#f1f5f9';
bctx.font = 'bold 18px sans-serif';
bctx.fillText('Chun-Li  /  Super Street Fighter II Forward H. Punch (3 frames)', 16, 25);
bctx.fillText(
  `Luscious Lorena  /  Gameplay forwardAttack1H (Fwd + L · ${baseMove.startup}t / ${baseMove.active}t / ${baseMove.recovery}t)`,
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
    chunFhpClean,
    cp.x, cp.y, cp.w, cp.h,
    Math.round(panelW / 2 - cp.anchorX * scC),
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
    Math.round(panelW / 2 - px * scL),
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

await writeFile('output/lorena-forward-heavy-punch-comparison.png', board.toBuffer('image/png'));

// Side-by-side animated GIF: Idle -> Forward H. Punch -> Idle
const gifW = 300;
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

  const cp = s.animId === 'forwardAttack1H' ? chunPoses[s.frame] : chunIdlePose;
  const cSrc = s.animId === 'forwardAttack1H' ? chunFhpClean : chunIdleClean;

  gc.imageSmoothingEnabled = false;
  gc.drawImage(
    cSrc,
    cp.x, cp.y, cp.w, cp.h,
    Math.round(gifW / 2 - cp.anchorX * scC),
    Math.round(32 + gifFloor - cp.h * scC),
    Math.round(cp.w * scC),
    Math.round(cp.h * scC)
  );

  const lCanvas = s.animId === 'forwardAttack1H' ? frames[s.frame] : lorenaIdle0;
  gc.imageSmoothingEnabled = true;
  gc.drawImage(
    lCanvas,
    0, 0, w, h,
    Math.round(gifW + gifW / 2 - px * scL),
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
  gc.fillText(`Stand -> Fwd H. Punch (${s.phase}) -> Stand  /  Half speed`, 16, gifH + 54);
  const fpath = `output/lorena-fhpunch-gif-frame-${String(k).padStart(2, '0')}.png`;
  await writeFile(fpath, gf.toBuffer('image/png'));
  gifFramePaths.push(fpath);
}

execFileSync('convert', [
  '-delay', '4',
  '-loop', '0',
  ...gifFramePaths,
  'output/lorena-forward-heavy-punch.gif',
]);

await writeFile(
  'output/lorena-forward-heavy-punch-review.json',
  JSON.stringify(
    {
      atlasMatchesGameplayAndInspector: true,
      mirrored: true,
      noClipping: true,
      frame2EqualsFrame0: true,
      rearFootLocked: Math.abs(bounds[0].rearFoot - bounds[1].rearFoot) <= 2,
      cellSize2x: { width: w, height: h, footPivotX: px, footPivotY: py },
      timing: { startup: baseMove.startup, active: baseMove.active, recovery: baseMove.recovery, totalTicks },
      hitbox: expectedHitbox,
      damage: baseMove.damage,
      hitVerifiedBothDirectionsOnFrame1: true,
      bounds,
    },
    null,
    2
  ) + '\n'
);

console.log('Lorena Forward H. Punch verification passed:', { bounds, hitbox: expectedHitbox, damage: baseMove.damage });
