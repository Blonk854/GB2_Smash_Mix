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

const id = 'idle';
const meta = animationFor('lorena', id);
assert.equal(meta.frameCount, 4);
const w = meta.frameWidth * 2;
const h = meta.frameHeight * 2;
const px = meta.footPivotX * 2;
const py = meta.footPivotY * 2;

const source = await loadImage('public/assets/animations/lorena/idle.png');
assert.equal(source.width, w * 4);
assert.equal(source.height, h);

const bytes = (c: Canvas) => Buffer.from(c.getContext('2d').getImageData(0, 0, w, h).data);
const frames: Canvas[] = [];
const bounds: Array<{ frame: number; left: number; top: number; right: number; bottom: number }> = [];

for (let i = 0; i < 4; i++) {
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
  assert(bytes(expected).equals(bytes(game)), `Game frame ${i} differs from painted atlas`);
  assert(bytes(expected).equals(bytes(inspector)), `Inspector frame ${i} differs from painted atlas`);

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
  assert(bytes(flipped).equals(bytes(ref)), `Mirrored frame ${i} differs`);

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
  await writeFile(`output/lorena-idle-baked-${i}.png`, game.toBuffer('image/png'));
  await writeFile(`output/lorena-idle-left-${i}.png`, flipped.toBuffer('image/png'));
}

assert(bytes(frames[1]).equals(bytes(frames[3])), 'Frame 3 should repeat mid frame 1');
assert(bounds[0].top > bounds[1].top && bounds[1].top > bounds[2].top, 'Idle bounce should rise 0 -> 1 -> 2');
assert(
  Math.max(...bounds.map((b) => b.bottom)) - Math.min(...bounds.map((b) => b.bottom)) <= 1,
  'Support floor drifts between idle frames'
);

// Verify engine idle loop progression
const dummyFighter = {
  charId: 'lorena' as const,
  animId: 'idle' as const,
  animFrame: 0,
  animTick: 0,
  vy: 0,
  state: 'IDLE' as const,
};
const seenFrames: number[] = [dummyFighter.animFrame];
for (let t = 0; t < meta.frameDuration * 4; t++) {
  if (advanceAnimation(dummyFighter as never)) {
    seenFrames.push(dummyFighter.animFrame);
  }
}
assert.deepEqual(seenFrames, [0, 1, 2, 3, 0]);

// Build still comparison board (Chun-Li top row vs Lorena bottom row) and 4-frame comparison GIF
const chunSheet = await loadImage('public/assets/aistudio/chun_li_sprite_a70759d6.png');
const chunClean = createCanvas(210, 82);
const cc = chunClean.getContext('2d');
cc.drawImage(chunSheet, 0, 28, 210, 82, 0, 0, 210, 82);
const cd = cc.getImageData(0, 0, 210, 82);
for (let y = 0; y < 82; y++) {
  for (let x = 0; x < 210; x++) {
    const idx = (y * 210 + x) * 4;
    const r = cd.data[idx], g = cd.data[idx + 1], b = cd.data[idx + 2];
    if ((r === 0 && g === 0 && b === 0) || (r === 112 && g === 72 && b === 24)) {
      cd.data[idx + 3] = 0;
    }
  }
}
cc.putImageData(cd, 0, 0);

const panelW = 226;
const panelH = 252;
const floorY = 236;
const anchorX = 113;
const bg = '#182831';
const headerBg = '#101b22';
const board = createCanvas(4 * panelW, 2 * panelH + 124);
const bctx = board.getContext('2d');
bctx.fillStyle = headerBg;
bctx.fillRect(0, 0, board.width, board.height);
bctx.fillStyle = '#f1f5f9';
bctx.font = 'bold 18px sans-serif';
bctx.fillText('Chun-Li  /  Super Street Fighter II Idle (4-frame loop: Low -> Mid -> High -> Mid)', 14, 24);
bctx.fillText('Luscious Lorena  /  Gameplay frames (192x200 logical, 4 frames @ 7 ticks)', 14, panelH + 60);

const chunSpans = [
  { x0: 8, x1: 45, label: '1. Low (Compress)' },
  { x0: 61, x1: 98, label: '2. Mid (Rise)' },
  { x0: 113, x1: 150, label: '3. High (Apex)' },
  { x0: 166, x1: 203, label: '4. Mid (Return)' },
];

for (let i = 0; i < 4; i++) {
  const { x0, x1, label } = chunSpans[i];
  const cw = x1 - x0;
  const chunPanel = createCanvas(panelW, panelH);
  const cp = chunPanel.getContext('2d');
  cp.fillStyle = bg;
  cp.fillRect(0, 0, panelW, panelH);
  cp.imageSmoothingEnabled = false;
  const scaleC = 2.4;
  cp.drawImage(
    chunClean,
    x0, 0, cw, 81,
    Math.round(anchorX - (cw * scaleC) / 2),
    Math.round(floorY - 81 * scaleC),
    Math.round(cw * scaleC),
    Math.round(81 * scaleC)
  );
  cp.strokeStyle = '#74b5be';
  cp.lineWidth = 2;
  cp.beginPath();
  cp.moveTo(12, floorY + 2);
  cp.lineTo(panelW - 12, floorY + 2);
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
  lp.moveTo(12, floorY + 2);
  lp.lineTo(panelW - 12, floorY + 2);
  lp.stroke();

  bctx.drawImage(chunPanel, i * panelW, 36);
  bctx.drawImage(lorenaPanel, i * panelW, panelH + 72);
  bctx.fillStyle = '#e2e8f0';
  bctx.font = 'bold 15px sans-serif';
  bctx.fillText(label, 14 + i * panelW, panelH * 2 + 96);

  // Also save side-by-side frame for GIF
  const gf = createCanvas(panelW * 2, panelH + 68);
  const gc = gf.getContext('2d');
  gc.fillStyle = headerBg;
  gc.fillRect(0, 0, gf.width, gf.height);
  gc.fillStyle = '#f1f5f9';
  gc.font = 'bold 17px sans-serif';
  gc.fillText('Chun-Li', 14, 23);
  gc.fillText('Luscious Lorena', 14 + panelW, 23);
  gc.drawImage(chunPanel, 0, 32);
  gc.drawImage(lorenaPanel, panelW, 32);
  gc.fillStyle = '#cbd5e1';
  gc.font = '14px sans-serif';
  gc.fillText(`Idle  /  ${label}`, 14, panelH + 54);
  await writeFile(`output/lorena-idle-gif-frame-${i}.png`, gf.toBuffer('image/png'));
}

await writeFile('output/lorena-idle-comparison.png', board.toBuffer('image/png'));

// Encode smooth looping comparison GIF at 180ms/frame (~1.5x slowed for visual inspection; game runs 7 ticks = 117ms)
execFileSync('convert', [
  '-delay', '18',
  '-loop', '0',
  'output/lorena-idle-gif-frame-0.png',
  'output/lorena-idle-gif-frame-1.png',
  'output/lorena-idle-gif-frame-2.png',
  'output/lorena-idle-gif-frame-3.png',
  'output/lorena-idle.gif',
]);

await writeFile(
  'output/lorena-idle-review.json',
  JSON.stringify(
    {
      atlasMatchesGameplayAndInspector: true,
      mirrored: true,
      noClipping: true,
      stableFloor: true,
      frame3RepeatsFrame1: true,
      animationLoop: seenFrames,
      bounds,
    },
    null,
    2
  ) + '\n'
);

console.log('Lorena Idle verification passed:', bounds);
