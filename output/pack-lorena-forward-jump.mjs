import { createCanvas, loadImage } from '@napi-rs/canvas';
import { mkdir, writeFile } from 'node:fs/promises';

const sourcePath = process.argv[2] ?? 'src/assets/images/lorena_fwd_jump_clean_1796599974075.jpg';
const source = await loadImage(sourcePath);
const jumpSheet = await loadImage('public/assets/animations/lorena/jump.png');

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
if (spans.length !== 5) {
  throw new Error(`Expected 5 pose spans, found ${spans.length}: ${JSON.stringify(spans)}`);
}

function extractTransparentPose(x0, x1, poseIndex) {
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

  // Clear trapped interior white pocket (chin/collar/wrist triangle on upside-down pose 2) without touching sneakers
  const compVis = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      if (visited[p] || compVis[p] || !isBgCandidate(p * 4)) continue;
      const comp = [p];
      compVis[p] = 1;
      let minY = y;
      for (let k = 0; k < comp.length; k++) {
        const cur = comp[k];
        const cx = cur % w, cy = (cur - cx) / w;
        minY = Math.min(minY, cy);
        for (const [nx, ny] of [[cx - 1, cy], [cx + 1, cy], [cx, cy - 1], [cx, cy + 1]]) {
          if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
          const np = ny * w + nx;
          if (visited[np] || compVis[np] || !isBgCandidate(np * 4)) continue;
          compVis[np] = 1;
          comp.push(np);
        }
      }
      if (poseIndex === 2 && comp.length > 60 && minY > 420) {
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

const poses = spans.map(([x0, x1], i) => extractTransparentPose(x0, x1, i));
const cellW = 384;
const cellH = 400;
const scale = 1.03;

// 7 cells: [Lift (jump.png cell 0), Dive, Diag Invert, Vertical Invert, Roll-Out, Open Out, High Guard (jump.png cell 0)]
const atlas = createCanvas(cellW * 7, cellH);
const ctx = atlas.getContext('2d');
ctx.imageSmoothingQuality = 'high';

// Cell 0 & Cell 6: exact copy of jump.png cell 0
ctx.drawImage(jumpSheet, 0, 0, cellW, cellH, 0, 0, cellW, cellH);
ctx.drawImage(jumpSheet, 0, 0, cellW, cellH, cellW * 6, 0, cellW, cellH);

// Target vertical midpoints matching Chun-Li's flip elevation offsets relative to jump cell 0 (midY = 197)
const targetMidY = [180, 189, 188, 210, 216];

for (let i = 0; i < 5; i++) {
  const p = poses[i];
  const centerX = (p.left + p.right) / 2;
  const centerY = (p.top + p.bottom) / 2;
  const dx = cellW * (i + 1) + Math.round(192 - centerX * scale);
  const dy = Math.round(targetMidY[i] - centerY * scale);
  ctx.drawImage(
    p.canvas,
    0, 0, p.canvas.width, p.canvas.height,
    dx, dy, Math.round(p.canvas.width * scale), Math.round(p.canvas.height * scale)
  );
}

// Verify bounds for all 7 cells
const ad = ctx.getImageData(0, 0, cellW * 7, cellH).data;
for (let c = 0; c < 7; c++) {
  let l = cellW, t = cellH, r = 0, b = 0;
  for (let y = 0; y < cellH; y++) {
    for (let x = 0; x < cellW; x++) {
      const gx = c * cellW + x;
      if (ad[(y * cellW * 7 + gx) * 4 + 3] < 32) continue;
      l = Math.min(l, x);
      r = Math.max(r, x);
      t = Math.min(t, y);
      b = Math.max(b, y);
    }
  }
  console.log(`Cell ${c}:`, { l, t, r, b, w: r - l + 1, h: b - t + 1, midY: ((t + b) / 2).toFixed(1) });
  if (l <= 0 || t <= 0 || r >= cellW - 1 || b >= cellH - 1) {
    throw new Error(`Cell ${c} clips boundary: ${JSON.stringify({ l, t, r, b })}`);
  }
}

await mkdir('public/assets/animations/lorena', { recursive: true });
await writeFile('public/assets/animations/lorena/forward-jump.png', atlas.toBuffer('image/png'));

const check = createCanvas(cellW * 7, cellH);
const cctx = check.getContext('2d');
cctx.fillStyle = '#182831';
cctx.fillRect(0, 0, check.width, check.height);
cctx.drawImage(atlas, 0, 0);
await writeFile('output/lorena_fwd_jump_zoom.png', check.toBuffer('image/png'));

console.log('Packed forward-jump.png (2688x400)');
