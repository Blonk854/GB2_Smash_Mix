import { createCanvas, loadImage } from '@napi-rs/canvas';
import { mkdir, writeFile } from 'node:fs/promises';

const sourcePath = process.argv[2] ?? 'src/assets/images/lorena_walk_fixed_1796598846317.jpg';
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
if (spans.length !== 5) {
  throw new Error(`Expected 5 pose spans, found ${spans.length}: ${JSON.stringify(spans)}`);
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

  // Also clear any enclosed white background gaps (e.g. between ribbon tails & neck or between thighs/ankles),
  // preserving small eye sclera (< 65 px) and white sneakers (y >= 510).
  const compVis = new Uint8Array(w * h);
  for (let y = 0; y < 520; y++) {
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
      if (comp.length > 80 && maxY < 520) {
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

  // Anchor horizontally on torso/pelvis center so head & body glide steadily across the stride
  const ph = bottom - top + 1;
  let torsoSum = 0, torsoCount = 0;
  const ty0 = Math.round(top + ph * 0.30);
  const ty1 = Math.round(top + ph * 0.55);
  for (let y = ty0; y <= ty1; y++) {
    for (let x = left; x <= right; x++) {
      if (d[(y * w + x) * 4 + 3] < 32) continue;
      torsoSum += x;
      torsoCount++;
    }
  }

  return {
    canvas: crop,
    left,
    top,
    right,
    bottom,
    torsoCenterX: torsoSum / Math.max(1, torsoCount),
  };
}

const poses = spans.map(([x0, x1]) => extractTransparentPose(x0, x1));

const cellW = 384;
const cellH = 400;
const targetTorsoX = 172;
const targetFloorY = 374;
const scale = 0.795;

// 8-frame Chun-Li Walking cycle: [P0, P1, P2, P3, P4, P3, P2, P1]
const order = [0, 1, 2, 3, 4, 3, 2, 1];
const atlas = createCanvas(cellW * order.length, cellH);
const actx = atlas.getContext('2d');
actx.imageSmoothingQuality = 'high';

for (let cellIdx = 0; cellIdx < order.length; cellIdx++) {
  if (cellIdx === 5) {
    actx.drawImage(atlas, 3 * cellW, 0, cellW, cellH, 5 * cellW, 0, cellW, cellH);
    continue;
  }
  if (cellIdx === 6) {
    actx.drawImage(atlas, 2 * cellW, 0, cellW, cellH, 6 * cellW, 0, cellW, cellH);
    continue;
  }
  if (cellIdx === 7) {
    actx.drawImage(atlas, 1 * cellW, 0, cellW, cellH, 7 * cellW, 0, cellW, cellH);
    continue;
  }
  const pose = poses[order[cellIdx]];
  const dx = cellIdx * cellW + Math.round(targetTorsoX - pose.torsoCenterX * scale);
  const dy = Math.round(targetFloorY - pose.bottom * scale);
  actx.drawImage(
    pose.canvas,
    0, 0, pose.canvas.width, pose.canvas.height,
    dx, dy, Math.round(pose.canvas.width * scale), Math.round(pose.canvas.height * scale)
  );
}

await mkdir('public/assets/animations/lorena', { recursive: true });
await writeFile('public/assets/animations/lorena/walking.png', atlas.toBuffer('image/png'));

const check = createCanvas(384 * 5, 400);
const cctx = check.getContext('2d');
cctx.fillStyle = '#182831';
cctx.fillRect(0, 0, check.width, check.height);
cctx.drawImage(atlas, 0, 0, 384 * 5, 400, 0, 0, 384 * 5, 400);
await writeFile('output/lorena_walk_zoom.png', check.toBuffer('image/png'));

console.log('Packed public/assets/animations/lorena/walking.png:', atlas.width, 'x', atlas.height);
console.log('Poses:', poses.map((p, i) => ({
  i,
  srcH: p.bottom - p.top + 1,
  outH: Math.round((p.bottom - p.top + 1) * scale),
  outTop: Math.round(targetFloorY - (p.bottom - p.top + 1) * scale),
  outBottom: targetFloorY,
})));
