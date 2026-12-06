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
const { advanceAnimation } = await import('../src/game/engine/combatHelpers');
await spriteRegistry.ensureInitialized();
await mkdir('output', { recursive: true });

const id = 'walkForward';
const meta = animationFor('lorena', id);
assert.equal(meta.frameCount, 8);
const backMeta = animationFor('lorena', 'walkBackward');
assert.equal(backMeta.frameCount, 8);

const w = meta.frameWidth * 2;
const h = meta.frameHeight * 2;
const px = meta.footPivotX * 2;
const py = meta.footPivotY * 2;

const source = await loadImage('public/assets/animations/lorena/walking.png');
assert.equal(source.width, w * 8);
assert.equal(source.height, h);

const bytes = (c: Canvas) => Buffer.from(c.getContext('2d').getImageData(0, 0, w, h).data);
const frames: Canvas[] = [];
const bounds: Array<{ frame: number; left: number; top: number; right: number; bottom: number }> = [];

for (let i = 0; i < 8; i++) {
  const expected = createCanvas(w, h);
  const game = createCanvas(w, h);
  const inspector = createCanvas(w, h);
  expected.getContext('2d').drawImage(source, i * w, 0, w, h, 0, 0, w, h);
  spriteRegistry.drawSpriteFrame(
    game.getContext('2d') as unknown as CanvasRenderingContext2D,
    'lorena',
    id,
    i,
    px,
    py,
    1,
    2
  );
  renderCharacterInspectorFrame(inspector as unknown as HTMLCanvasElement, 'lorena', id, i, false, 2);
  assert(bytes(expected).equals(bytes(game)), `Game walkForward frame ${i} differs from painted atlas`);
  assert(bytes(expected).equals(bytes(inspector)), `Inspector walkForward frame ${i} differs from painted atlas`);

  // Verify walkBackward reverses the atlas cleanly
  const backGame = createCanvas(w, h);
  const backExpected = createCanvas(w, h);
  backExpected.getContext('2d').drawImage(source, (7 - i) * w, 0, w, h, 0, 0, w, h);
  spriteRegistry.drawSpriteFrame(
    backGame.getContext('2d') as unknown as CanvasRenderingContext2D,
    'lorena',
    'walkBackward',
    i,
    px,
    py,
    1,
    2
  );
  assert(bytes(backExpected).equals(bytes(backGame)), `Game walkBackward frame ${i} differs from reversed atlas`);

  const flipped = createCanvas(w, h);
  const ref = createCanvas(w, h);
  const rc = ref.getContext('2d');
  rc.translate(w, 0);
  rc.scale(-1, 1);
  rc.drawImage(expected, 0, 0);
  spriteRegistry.drawSpriteFrame(
    flipped.getContext('2d') as unknown as CanvasRenderingContext2D,
    'lorena',
    id,
    i,
    w - px,
    py,
    -1,
    2
  );
  assert(bytes(flipped).equals(bytes(ref)), `Mirrored walkForward frame ${i} differs`);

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
  assert(left > 0 && top > 0 && right < w - 1 && bottom < h - 1, `Clipped frame ${i}`);
  bounds.push({ frame: i, left, top, right, bottom });
  frames.push(game);
  await writeFile(`output/lorena-walk-baked-${i}.png`, game.toBuffer('image/png'));
}

// Verify palindrome repeats [0, 1, 2, 3, 4, 3, 2, 1]
assert(bytes(frames[5]).equals(bytes(frames[3])), 'Frame 5 should repeat frame 3');
assert(bytes(frames[6]).equals(bytes(frames[2])), 'Frame 6 should repeat frame 2');
assert(bytes(frames[7]).equals(bytes(frames[1])), 'Frame 7 should repeat frame 1');
assert(
  Math.max(...bounds.map((b) => b.bottom)) - Math.min(...bounds.map((b) => b.bottom)) <= 1,
  'Support floor drifts between walk frames'
);

// Verify engine loop progression for walkForward
const dummyFighter = {
  charId: 'lorena' as const,
  animId: 'walkForward' as const,
  animFrame: 0,
  animTick: 0,
  vy: 0,
  state: 'WALK_FWD' as const,
};
const seenFrames: number[] = [dummyFighter.animFrame];
for (let t = 0; t < meta.frameDuration * 8; t++) {
  if (advanceAnimation(dummyFighter as never)) {
    seenFrames.push(dummyFighter.animFrame);
  }
}
assert.deepEqual(seenFrames, [0, 1, 2, 3, 4, 5, 6, 7, 0]);

// Build 8-frame comparison board (Chun-Li top row vs Lorena bottom row) and animated comparison GIF
const chunSheet = await loadImage('public/assets/aistudio/chun_li_sprite_a70759d6.png');
const chunClean = createCanvas(480, 95);
const cc = chunClean.getContext('2d');
cc.drawImage(chunSheet, 208, 22, 480, 95, 0, 0, 480, 95);
const cd = cc.getImageData(0, 0, 480, 95);
for (let y = 0; y < 95; y++) {
  for (let x = 0; x < 480; x++) {
    const idx = (y * 480 + x) * 4;
    const r = cd.data[idx], g = cd.data[idx + 1], b = cd.data[idx + 2];
    if ((r === 0 && g === 0 && b === 0) || (r === 112 && g === 72 && b === 24)) {
      cd.data[idx + 3] = 0;
    }
  }
}
cc.putImageData(cd, 0, 0);

const chunBoxes = [
  { x: 14, y: 14, w: 46, h: 74, label: '1. Stride A' },
  { x: 75, y: 11, w: 42, h: 77, label: '2. Close A' },
  { x: 142, y: 10, w: 37, h: 78, label: '3. Passing' },
  { x: 195, y: 11, w: 42, h: 77, label: '4. Open B' },
  { x: 247, y: 12, w: 48, h: 76, label: '5. Stride B' },
  { x: 310, y: 11, w: 42, h: 77, label: '6. Close B' },
  { x: 370, y: 10, w: 37, h: 78, label: '7. Passing' },
  { x: 421, y: 11, w: 42, h: 77, label: '8. Open A' },
];

const panelW = 196;
const panelH = 240;
const floorY = 224;
const anchorX = 98;
const bg = '#182831';
const headerBg = '#101b22';
const board = createCanvas(8 * panelW, 2 * panelH + 124);
const bctx = board.getContext('2d');
bctx.fillStyle = headerBg;
bctx.fillRect(0, 0, board.width, board.height);
bctx.fillStyle = '#f1f5f9';
bctx.font = 'bold 20px sans-serif';
bctx.fillText('Chun-Li  /  Super Street Fighter II Walking (8-frame cycle)', 16, 25);
bctx.fillText('Luscious Lorena  /  Gameplay frames (192x200 logical, 8 frames @ 4 ticks; walkBackward reversed)', 16, panelH + 61);

const gifW = 240;
const gifH = 240;
for (let i = 0; i < 8; i++) {
  const b = chunBoxes[i];
  const chunPanel = createCanvas(panelW, panelH);
  const cp = chunPanel.getContext('2d');
  cp.fillStyle = bg;
  cp.fillRect(0, 0, panelW, panelH);
  cp.imageSmoothingEnabled = false;
  const scaleC = 2.4;
  cp.drawImage(
    chunClean,
    b.x, b.y, b.w, b.h,
    Math.round(anchorX - (b.w * scaleC) / 2),
    Math.round(floorY - b.h * scaleC),
    Math.round(b.w * scaleC),
    Math.round(b.h * scaleC)
  );
  cp.strokeStyle = '#74b5be';
  cp.lineWidth = 2;
  cp.beginPath();
  cp.moveTo(10, floorY + 2);
  cp.lineTo(panelW - 10, floorY + 2);
  cp.stroke();

  const lorenaPanel = createCanvas(panelW, panelH);
  const lp = lorenaPanel.getContext('2d');
  lp.fillStyle = bg;
  lp.fillRect(0, 0, panelW, panelH);
  lp.drawImage(
    frames[i],
    0, 0, w, h,
    Math.round(anchorX - w * 0.5 * 0.56),
    Math.round(floorY - 374 * 0.56),
    Math.round(w * 0.56),
    Math.round(h * 0.56)
  );
  lp.strokeStyle = '#74b5be';
  lp.lineWidth = 2;
  lp.beginPath();
  lp.moveTo(10, floorY + 2);
  lp.lineTo(panelW - 10, floorY + 2);
  lp.stroke();

  bctx.drawImage(chunPanel, i * panelW, 36);
  bctx.drawImage(lorenaPanel, i * panelW, panelH + 72);
  bctx.fillStyle = '#e2e8f0';
  bctx.font = 'bold 14px sans-serif';
  bctx.fillText(b.label, 12 + i * panelW, panelH * 2 + 96);

  // Side-by-side frame for GIF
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
  gc.drawImage(
    chunClean,
    b.x, b.y, b.w, b.h,
    Math.round(gifW / 2 - (b.w * scaleC) / 2),
    Math.round(32 + floorY - b.h * scaleC),
    Math.round(b.w * scaleC),
    Math.round(b.h * scaleC)
  );
  gc.imageSmoothingEnabled = true;
  gc.drawImage(
    frames[i],
    0, 0, w, h,
    Math.round(gifW + gifW / 2 - w * 0.5 * 0.56),
    Math.round(32 + floorY - 374 * 0.56),
    Math.round(w * 0.56),
    Math.round(h * 0.56)
  );
  gc.strokeStyle = '#74b5be';
  gc.lineWidth = 2;
  gc.beginPath();
  gc.moveTo(12, 32 + floorY + 2);
  gc.lineTo(gifW - 12, 32 + floorY + 2);
  gc.moveTo(gifW + 12, 32 + floorY + 2);
  gc.lineTo(gifW * 2 - 12, 32 + floorY + 2);
  gc.stroke();
  gc.fillStyle = '#cbd5e1';
  gc.font = '14px sans-serif';
  gc.fillText(`Walking  /  ${b.label}`, 16, gifH + 54);
  await writeFile(`output/lorena-walk-gif-frame-${i}.png`, gf.toBuffer('image/png'));
}

await writeFile('output/lorena-walk-comparison.png', board.toBuffer('image/png'));

execFileSync('convert', [
  '-delay', '12',
  '-loop', '0',
  ...Array.from({ length: 8 }, (_, i) => `output/lorena-walk-gif-frame-${i}.png`),
  'output/lorena-walk.gif',
]);

await writeFile(
  'output/lorena-walk-review.json',
  JSON.stringify(
    {
      atlasMatchesGameplayAndInspector: true,
      walkBackwardReversed: true,
      mirrored: true,
      noClipping: true,
      stableFloor: true,
      palindromeFramesMatch: true,
      animationLoop: seenFrames,
      bounds,
    },
    null,
    2
  ) + '\n'
);

console.log('Lorena Walking verification passed:', bounds);
