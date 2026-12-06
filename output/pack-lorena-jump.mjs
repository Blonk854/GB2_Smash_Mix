import { createCanvas, loadImage } from '@napi-rs/canvas';
import { mkdir, writeFile } from 'node:fs/promises';

const sourcePath = process.argv[2] ?? 'src/assets/images/lorena_jump_clean_1796599340242.jpg';
const source = await loadImage(sourcePath);

const srcCanvas = createCanvas(source.width, source.height);
const sctx = srcCanvas.getContext('2d');
sctx.drawImage(source, 0, 0);
const srcData = sctx.getImageData(0, 0, source.width, source.height);

const colHas = new Uint8Array(source.width);
for (let x = 0; x < source.width; x++) {
  for (let y = 0; y < source.height; y++) {
    const i = (y * source.width + x) * 4;
    if (srcData.data[i] < 240 || srcData.data[i + 1] < 240 || srcData.data[i + 2] < 240) {
      colHas[x] = 1;
      break;
    }
  }
}

const spans = [];
let spanStart = -1;
for (let x = 0; x < source.width; x++) {
  if (colHas[x] && spanStart < 0) spanStart = x;
  if (!colHas[x] && spanStart >= 0) {
    spans.push([spanStart, x - 1]);
    spanStart = -1;
  }
}
if (spanStart >= 0) spans.push([spanStart, source.width - 1]);
if (spans.length !== 3) {
  throw new Error(`Expected 3 pose spans, found ${spans.length}: ${JSON.stringify(spans)}`);
}

function extractTransparentPose(x0, x1) {
  const pad = 12;
  const rx0 = Math.max(0, x0 - pad);
  const rx1 = Math.min(source.width - 1, x1 + pad);
  const w = rx1 - rx0 + 1;
  const h = source.height;

  const crop = createCanvas(w, h);
  const cctx = crop.getContext('2d');
  cctx.drawImage(srcCanvas, rx0, 0, w, h, 0, 0, w, h);
  const img = cctx.getImageData(0, 0, w, h);
  const d = img.data;

  const isBgCandidate = (idx) => {
    const r = d[idx], g = d[idx + 1], b = d[idx + 2];
    const minC = Math.min(r, g, b);
    const maxC = Math.max(r, g, b);
    return minC >= 232 && (maxC - minC) <= 18;
  };

  const visited = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  let head = 0, tail = 0;

  const push = (x, y) => {
    if (x < 0 || x >= w || y < 0 || y >= h) return;
    const p = y * w + x;
    if (visited[p]) return;
    if (!isBgCandidate(p * 4)) return;
    visited[p] = 1;
    queue[tail++] = p;
  };

  for (let x = 0; x < w; x++) {
    push(x, 0);
    push(x, h - 1);
  }
  for (let y = 0; y < h; y++) {
    push(0, y);
    push(w - 1, y);
  }
  while (head < tail) {
    const p = queue[head++];
    const x = p % w;
    const y = (p - x) / w;
    push(x - 1, y);
    push(x + 1, y);
    push(x, y - 1);
    push(x, y + 1);
  }

  // Clear enclosed white background gaps around upper ribbons/arms/neck (preserving eye sclera < 75 px and sneakers)
  const compVis = new Uint8Array(w * h);
  for (let y = 0; y < 440; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      if (visited[p] || compVis[p] || !isBgCandidate(p * 4)) continue;
      const comp = [p];
      compVis[p] = 1;
      let maxY = y;
      for (let k = 0; k < comp.length; k++) {
        const cur = comp[k];
        const cx = cur % w, cy = (cur - cx) / w;
        maxY = Math.max(maxY, cy);
        for (const [nx, ny] of [[cx - 1, cy], [cx + 1, cy], [cx, cy - 1], [cx, cy + 1]]) {
          if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
          const np = ny * w + nx;
          if (visited[np] || compVis[np] || !isBgCandidate(np * 4)) continue;
          compVis[np] = 1;
          comp.push(np);
        }
      }
      if (comp.length > 85 && maxY < 440) {
        for (const cp of comp) visited[cp] = 1;
      }
    }
  }

  // De-fringe 2px JPEG halo around dark outer ink boundary
  const bgDist = new Uint8Array(w * h);
  for (let p = 0; p < w * h; p++) {
    bgDist[p] = visited[p] ? 0 : 255;
  }
  for (let pass = 0; pass < 2; pass++) {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const p = y * w + x;
        if (bgDist[p] <= pass) continue;
        const near =
          (x > 0 && bgDist[p - 1] === pass) ||
          (x < w - 1 && bgDist[p + 1] === pass) ||
          (y > 0 && bgDist[p - w] === pass) ||
          (y < h - 1 && bgDist[p + w] === pass);
        if (near) bgDist[p] = pass + 1;
      }
    }
  }

  for (let p = 0; p < w * h; p++) {
    const i = p * 4;
    if (bgDist[p] === 0) {
      d[i + 3] = 0;
      continue;
    }
    if (bgDist[p] <= 2) {
      const r = d[i], g = d[i + 1], b = d[i + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const thresh = bgDist[p] === 1 ? 82 : 160;
      if (lum > thresh) {
        const a = Math.max(0, Math.min(1, (238 - lum) / (238 - thresh)));
        if (a < 0.15) {
          d[i + 3] = 0;
        } else {
          d[i + 3] = Math.round(a * 255);
          d[i] = Math.max(20, Math.min(255, Math.round((r - 255 * (1 - a)) / a)));
          d[i + 1] = Math.max(8, Math.min(255, Math.round((g - 255 * (1 - a)) / a)));
          d[i + 2] = Math.max(20, Math.min(255, Math.round((b - 255 * (1 - a)) / a)));
        }
      }
    }
  }

  cctx.putImageData(img, 0, 0);

  let left = w, top = h, right = 0, bottom = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (d[(y * w + x) * 4 + 3] < 32) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  }

  return { canvas: crop, rx0, left, top, right, bottom };
}

const poses = spans.map(([x0, x1]) => extractTransparentPose(x0, x1));
const cellW = 384;
const cellH = 400;
const scale = 0.77;

// 1. Pack neutralJump atlas (2 cells: [Extended Guard (pose 1), Tucked Apex (pose 2)])
const jumpAtlas = createCanvas(cellW * 2, cellH);
const jctx = jumpAtlas.getContext('2d');
jctx.imageSmoothingQuality = 'high';

// Pose 1 (Extended Guard): register horizontally centered (x=192) and pointed toe at y=381 (top ~ 13)
{
  const p = poses[1];
  const centerX = (p.left + p.right) / 2;
  const dx = Math.round(192 - centerX * scale);
  const dy = Math.round(381 - p.bottom * scale);
  jctx.drawImage(
    p.canvas,
    0, 0, p.canvas.width, p.canvas.height,
    dx, dy, Math.round(p.canvas.width * scale), Math.round(p.canvas.height * scale)
  );
}

// Pose 2 (Tucked Apex): keep head/crown near top=26 and torso centered at x=192
{
  const p = poses[2];
  const centerX = (p.left + p.right) / 2;
  const dx = cellW + Math.round(192 - centerX * scale);
  const dy = Math.round(26 - p.top * scale);
  jctx.drawImage(
    p.canvas,
    0, 0, p.canvas.width, p.canvas.height,
    dx, dy, Math.round(p.canvas.width * scale), Math.round(p.canvas.height * scale)
  );
}

await mkdir('public/assets/animations/lorena', { recursive: true });
await writeFile('public/assets/animations/lorena/jump.png', jumpAtlas.toBuffer('image/png'));

// 2. Pack jumpLand atlas (1 cell: [Coiled Squat (pose 0)]) grounded at y=374
const landAtlas = createCanvas(cellW, cellH);
const lctx = landAtlas.getContext('2d');
lctx.imageSmoothingQuality = 'high';
{
  const p = poses[0];
  const centerX = (p.left + p.right) / 2;
  const dx = Math.round(192 - centerX * scale);
  const dy = Math.round(374 - p.bottom * scale);
  lctx.drawImage(
    p.canvas,
    0, 0, p.canvas.width, p.canvas.height,
    dx, dy, Math.round(p.canvas.width * scale), Math.round(p.canvas.height * scale)
  );
}
await writeFile('public/assets/animations/lorena/jump-land.png', landAtlas.toBuffer('image/png'));

const check = createCanvas(cellW * 3, cellH);
const cctx = check.getContext('2d');
cctx.fillStyle = '#182831';
cctx.fillRect(0, 0, check.width, check.height);
cctx.drawImage(landAtlas, 0, 0);
cctx.drawImage(jumpAtlas, 0, 0, cellW * 2, cellH, cellW, 0, cellW * 2, cellH);
await writeFile('output/lorena_jump_zoom.png', check.toBuffer('image/png'));

console.log('Packed jump.png (768x400) and jump-land.png (384x400)');
