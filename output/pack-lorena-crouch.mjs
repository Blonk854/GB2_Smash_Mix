import { createCanvas, loadImage } from '@napi-rs/canvas';
import { mkdir, writeFile } from 'node:fs/promises';

const sourcePath = process.argv[2] ?? 'src/assets/images/lorena_crouch_clean_1796601102292.jpg';
const source = await loadImage(sourcePath);
const landSheet = await loadImage('public/assets/animations/lorena/jump-land.png');

const w = source.width;
const h = source.height;
const srcCanvas = createCanvas(w, h);
const sctx = srcCanvas.getContext('2d');
sctx.drawImage(source, 0, 0);
const img = sctx.getImageData(0, 0, w, h);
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

// Log any interior white components >80px so we can verify no background gaps exist
const compVis = new Uint8Array(w * h);
const largeInterior = [];
for (let y = 0; y < h; y++) {
  for (let x = 0; x < w; x++) {
    const p = y * w + x;
    if (visited[p] || compVis[p] || !isBgCandidate(p * 4)) continue;
    const comp = [p];
    compVis[p] = 1;
    let x0 = x, x1 = x, y0 = y, y1 = y;
    for (let k = 0; k < comp.length; k++) {
      const cur = comp[k];
      const cx = cur % w, cy = (cur - cx) / w;
      x0 = Math.min(x0, cx); x1 = Math.max(x1, cx);
      y0 = Math.min(y0, cy); y1 = Math.max(y1, cy);
      for (const [nx, ny] of [[cx - 1, cy], [cx + 1, cy], [cx, cy - 1], [cx, cy + 1]]) {
        if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
        const np = ny * w + nx;
        if (visited[np] || compVis[np] || !isBgCandidate(np * 4)) continue;
        compVis[np] = 1;
        comp.push(np);
      }
    }
    if (comp.length > 350 && y1 < 750) {
      for (const cp of comp) visited[cp] = 1;
    } else if (comp.length > 80) {
      largeInterior.push({ len: comp.length, x0, x1, y0, y1 });
    }
  }
}
console.log('Preserved interior white components >80px:', largeInterior);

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
sctx.putImageData(img, 0, 0);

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

// Scale deep crouch pose to match Chun-Li's 58/64 height ratio relative to jump-land.png (h=249 -> 226)
const cellW = 384;
const cellH = 400;
const scale = 226 / (bottom - top + 1);

const crouchCanvas = createCanvas(cellW, cellH);
const cctx = crouchCanvas.getContext('2d');
cctx.imageSmoothingQuality = 'high';
const centerX = (left + right) / 2;
const dx = Math.round(192 - centerX * scale);
const dy = Math.round(374 - bottom * scale);
cctx.drawImage(srcCanvas, 0, 0, w, h, dx, dy, Math.round(w * scale), Math.round(h * scale));

const crouchDownCanvas = createCanvas(cellW * 2, cellH);
const dctx = crouchDownCanvas.getContext('2d');
dctx.drawImage(landSheet, 0, 0, cellW, cellH, 0, 0, cellW, cellH);
dctx.drawImage(crouchCanvas, 0, 0, cellW, cellH, cellW, 0, cellW, cellH);

await mkdir('public/assets/animations/lorena', { recursive: true });
await writeFile('public/assets/animations/lorena/crouch.png', crouchCanvas.toBuffer('image/png'));
await writeFile('public/assets/animations/lorena/crouch-down.png', crouchDownCanvas.toBuffer('image/png'));

const check = createCanvas(cellW * 2, cellH);
const kctx = check.getContext('2d');
kctx.fillStyle = '#182831';
kctx.fillRect(0, 0, check.width, check.height);
kctx.drawImage(crouchDownCanvas, 0, 0);
kctx.strokeStyle = '#74b5be';
kctx.lineWidth = 2;
kctx.beginPath();
kctx.moveTo(0, 374);
kctx.lineTo(check.width, 374);
kctx.stroke();
await writeFile('output/lorena_crouch_zoom.png', check.toBuffer('image/png'));

console.log('Packed crouch.png (384x400) and crouch-down.png (768x400)');
