import { createCanvas, loadImage } from '@napi-rs/canvas';
import { mkdir, writeFile } from 'node:fs/promises';

const sourcePath = process.argv[2] ?? 'src/assets/images/lorena_wall_jump_a_1796626188458.jpg';
const targetHeight = Number(process.argv[3] ?? 286); // matches idle[0] hair-bun head width (78-79px)
const targetMidY = Number(process.argv[4] ?? 198);

const source = await loadImage(sourcePath);
const w = source.width;
const h = source.height;
console.log(`Source dimensions: ${w} x ${h}`);

const crop = createCanvas(w, h);
const cctx = crop.getContext('2d');
cctx.drawImage(source, 0, 0);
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

// Inspect all enclosed bright-neutral components carefully before deciding which are background gaps.
// Note: BOTH upper and lower ice-white high-top sneakers have cool blue tint (avgB > avgR + 3).
// Pure-white enclosed background slivers have avgR >= 248, avgB >= 248, and avgR >= avgB.
const compVis = new Uint8Array(w * h);
const cleared = [];
const preserved = [];
for (let y = 0; y < h; y++) {
  for (let x = 0; x < w; x++) {
    const p = y * w + x;
    if (visited[p] || compVis[p] || !isBgCandidate(p * 4)) continue;
    const comp = [p];
    compVis[p] = 1;
    let cx0 = x, cx1 = x, cy0 = y, cy1 = y;
    let sumR = 0, sumG = 0, sumB = 0;
    for (let k = 0; k < comp.length; k++) {
      const cur = comp[k];
      const ci = cur * 4;
      sumR += d[ci];
      sumG += d[ci + 1];
      sumB += d[ci + 2];
      const cx = cur % w, cy = (cur - cx) / w;
      cx0 = Math.min(cx0, cx); cx1 = Math.max(cx1, cx);
      cy0 = Math.min(cy0, cy); cy1 = Math.max(cy1, cy);
      for (const [nx, ny] of [[cx - 1, cy], [cx + 1, cy], [cx, cy - 1], [cx, cy + 1]]) {
        if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
        const np = ny * w + nx;
        if (visited[np] || compVis[np] || !isBgCandidate(np * 4)) continue;
        compVis[np] = 1;
        comp.push(np);
      }
    }
    const avgR = Math.round(sumR / comp.length);
    const avgG = Math.round(sumG / comp.length);
    const avgB = Math.round(sumB / comp.length);
    const info = { len: comp.length, cx0, cx1, cy0, cy1, avg: [avgR, avgG, avgB] };
    const inEyeBox = cy0 >= Math.round(h * 0.21) && cy1 <= Math.round(h * 0.28) && cx0 >= Math.round(w * 0.50);
    const isCoolSneakerWhite = avgB > avgR + 2;
    const isPureWhiteBgSliver = avgR >= 248 && avgG >= 242 && avgB >= 248 && avgR >= avgB;

    if (!inEyeBox && !isCoolSneakerWhite && isPureWhiteBgSliver && comp.length >= 12) {
      for (const cp of comp) visited[cp] = 1;
      cleared.push(info);
    } else if (comp.length > 12) {
      preserved.push(info);
    }
  }
}

console.log('Cleared interior white:', cleared);
console.log('Preserved interior white >12px:', preserved);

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
const rawW = right - left + 1;
const rawH = bottom - top + 1;
console.log('Raw opaque bounds:', { left, top, right, bottom, rawW, rawH });

// Measure sole left edge (upper & lower sneakers)
let upperSoleX = w, lowerSoleX = w, palmLeftX = w;
for (let y = Math.round(h * 0.47); y <= Math.round(h * 0.62); y++) {
  for (let x = left; x <= right; x++) {
    if (d[(y * w + x) * 4 + 3] >= 32) { upperSoleX = Math.min(upperSoleX, x); break; }
  }
}
for (let y = Math.round(h * 0.72); y <= Math.round(h * 0.89); y++) {
  for (let x = left; x <= right; x++) {
    if (d[(y * w + x) * 4 + 3] >= 32) { lowerSoleX = Math.min(lowerSoleX, x); break; }
  }
}
for (let y = Math.round(h * 0.28); y <= Math.round(h * 0.41); y++) {
  for (let x = left; x <= right; x++) {
    if (d[(y * w + x) * 4 + 3] >= 32) { palmLeftX = Math.min(palmLeftX, x); break; }
  }
}
console.log('Wall contact left edges (raw px):', { palmLeftX, upperSoleX, lowerSoleX });

// Pack into single 384 x 400 cell at 2x (192 x 200 logical, pivot 192, 368).
// Snugging midX to 184 places the vertical wall-contact soles at x≈116 (7.6 world px from stage edge at ARENA_LEFT=54).
const cellW = 384;
const cellH = 400;
const pivotX = 192;
const targetMidX = 184;
const scale = targetHeight / rawH;
const dw = Math.round(w * scale);
const dh = Math.round(h * scale);
const rawMidX = (left + right) / 2;
const rawMidY = (top + bottom) / 2;
const dx = Math.round(targetMidX - rawMidX * scale);
const dy = Math.round(targetMidY - rawMidY * scale);

const sheet = createCanvas(cellW, cellH);
const sctx = sheet.getContext('2d');
sctx.imageSmoothingQuality = 'high';
sctx.drawImage(crop, 0, 0, w, h, dx, dy, dw, dh);

const sImg = sctx.getImageData(0, 0, cellW, cellH).data;
let pl = cellW, pt = cellH, pr = 0, pb = 0;
for (let y = 0; y < cellH; y++) {
  for (let x = 0; x < cellW; x++) {
    if (sImg[(y * cellW + x) * 4 + 3] < 32) continue;
    pl = Math.min(pl, x);
    pr = Math.max(pr, x);
    pt = Math.min(pt, y);
    pb = Math.max(pb, y);
  }
}
console.log('Packed bounds:', {
  cellW,
  cellH,
  scale: Number(scale.toFixed(4)),
  left: pl,
  top: pt,
  right: pr,
  bottom: pb,
  w: pr - pl + 1,
  h: pb - pt + 1,
  midX: Number(((pl + pr) / 2).toFixed(1)),
  midY: Number(((pt + pb) / 2).toFixed(1)),
  upperSole2x: Math.round(dx + upperSoleX * scale),
  lowerSole2x: Math.round(dx + lowerSoleX * scale),
  palmLeft2x: Math.round(dx + palmLeftX * scale),
});

await mkdir('public/assets/animations/lorena', { recursive: true });
await writeFile('public/assets/animations/lorena/wall-jump.png', sheet.toBuffer('image/png'));

// Visual dark-bg inspection strip: idle[0] | jump[0] | jump[1] | wallJump[0] | wallJump[0] mirrored | 2x zoomed cutout
const idleImg = await loadImage('public/assets/animations/lorena/idle.png');
const jumpImg = await loadImage('public/assets/animations/lorena/jump.png');
const check = createCanvas(cellW * 5, cellH);
const kctx = check.getContext('2d');
kctx.fillStyle = '#182831';
kctx.fillRect(0, 0, check.width, check.height);

kctx.drawImage(idleImg, 0, 0, cellW, cellH, 0, 0, cellW, cellH);
kctx.drawImage(jumpImg, 0, 0, cellW, cellH, cellW, 0, cellW, cellH);
kctx.drawImage(jumpImg, cellW, 0, cellW, cellH, cellW * 2, 0, cellW, cellH);
kctx.drawImage(sheet, cellW * 3, 0);

// Mirrored right-wall cling
kctx.save();
kctx.translate(cellW * 5, 0);
kctx.scale(-1, 1);
kctx.drawImage(sheet, 0, 0);
kctx.restore();

// Guides
kctx.strokeStyle = '#74b5be';
kctx.lineWidth = 2;
kctx.beginPath();
kctx.moveTo(0, 374);
kctx.lineTo(check.width, 374);
kctx.stroke();

// Center pivot lines
kctx.strokeStyle = 'rgba(244, 114, 182, 0.35)';
kctx.lineWidth = 1;
for (let i = 0; i < 5; i++) {
  kctx.beginPath();
  kctx.moveTo(i * cellW + pivotX, 0);
  kctx.lineTo(i * cellW + pivotX, cellH);
  kctx.stroke();
}

// Vertical wall contact lines on wallJump & mirrored wallJump
const wallXLeft = cellW * 3 + Math.min(Math.round(dx + upperSoleX * scale), Math.round(dx + lowerSoleX * scale)) - 2;
const wallXRight = cellW * 5 - (Math.min(Math.round(dx + upperSoleX * scale), Math.round(dx + lowerSoleX * scale)) - 2);
kctx.strokeStyle = 'rgba(52, 211, 153, 0.8)';
kctx.lineWidth = 3;
kctx.beginPath();
kctx.moveTo(wallXLeft, 30);
kctx.lineTo(wallXLeft, 374);
kctx.moveTo(wallXRight, 30);
kctx.lineTo(wallXRight, 374);
kctx.stroke();

// Horizontal midY guide
kctx.strokeStyle = 'rgba(251, 191, 36, 0.3)';
kctx.lineWidth = 1;
kctx.beginPath();
kctx.moveTo(0, 196);
kctx.lineTo(check.width, 196);
kctx.stroke();

kctx.fillStyle = '#cbd5e1';
kctx.font = 'bold 14px sans-serif';
kctx.fillText('idle[0] (h=325)', 12, 22);
kctx.fillText('jump[0] (h=369)', cellW + 12, 22);
kctx.fillText('jump[1] tuck (h=226)', cellW * 2 + 12, 22);
kctx.fillText(`wallJump[0] left wall (h=${pb - pt + 1})`, cellW * 3 + 12, 22);
kctx.fillText('wallJump[0] right wall (mirrored)', cellW * 4 + 12, 22);

await writeFile('output/lorena_wall_jump_zoom.png', check.toBuffer('image/png'));
console.log('Saved public/assets/animations/lorena/wall-jump.png & output/lorena_wall_jump_zoom.png');
