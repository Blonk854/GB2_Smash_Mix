import { createCanvas, loadImage } from '@napi-rs/canvas';
import { mkdir, writeFile } from 'node:fs/promises';

const p0Path = process.argv[2] ?? 'src/assets/images/lorena_hkick_p0_1796632370931.jpg';
const p1Path = process.argv[3] ?? 'src/assets/images/lorena_hkick_p1_v2_1796632393786.jpg';
const p2Path = process.argv[4] ?? 'src/assets/images/lorena_hkick_p2_v2_1796632395649.jpg';
const p3Path = process.argv[5] ?? 'src/assets/images/lorena_hkick_p3_v2_1796632396569.jpg';

function extractCutout(source, label) {
  const w = source.width;
  const h = source.height;
  const crop = createCanvas(w, h);
  const cctx = crop.getContext('2d');
  cctx.drawImage(source, 0, 0);
  const img = cctx.getImageData(0, 0, w, h);
  const d = img.data;

  const isBgCandidate = (idx) => {
    const r = d[idx],
      g = d[idx + 1],
      b = d[idx + 2];
    const minC = Math.min(r, g, b);
    const maxC = Math.max(r, g, b);
    return minC >= 232 && maxC - minC <= 18;
  };

  const visited = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  let head = 0,
    tail = 0;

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

  // Clear genuine enclosed pure-white gaps while keeping eyes & cool blue-tinted sneakers
  const compVis = new Uint8Array(w * h);
  const cleared = [];
  const preserved = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      if (visited[p] || compVis[p] || !isBgCandidate(p * 4)) continue;
      const comp = [p];
      compVis[p] = 1;
      let cx0 = x,
        cx1 = x,
        cy0 = y,
        cy1 = y;
      let sumR = 0,
        sumG = 0,
        sumB = 0;
      for (let k = 0; k < comp.length; k++) {
        const cur = comp[k];
        const ci = cur * 4;
        sumR += d[ci];
        sumG += d[ci + 1];
        sumB += d[ci + 2];
        const cx = cur % w,
          cy = (cur - cx) / w;
        cx0 = Math.min(cx0, cx);
        cx1 = Math.max(cx1, cx);
        cy0 = Math.min(cy0, cy);
        cy1 = Math.max(cy1, cy);
        for (const [nx, ny] of [
          [cx - 1, cy],
          [cx + 1, cy],
          [cx, cy - 1],
          [cx, cy + 1],
        ]) {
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
      const isCoolSneakerWhite = avgB > avgR + 2;
      const isPureWhiteBg = avgR >= 249 && avgG >= 249 && avgB >= 249 && Math.abs(avgR - avgB) <= 2;
      if (!isCoolSneakerWhite && isPureWhiteBg && comp.length > 80) {
        for (const cp of comp) visited[cp] = 1;
        cleared.push(info);
      } else if (comp.length > 25) {
        preserved.push(info);
      }
    }
  }
  console.log(`[${label}] Cleared interior white:`, cleared);
  console.log(`[${label}] Preserved interior white >25px:`, preserved);

  // De-fringe 2px halo around outer comic ink boundary
  const bgDist = new Uint8Array(w * h);
  for (let p = 0; p < w * h; p++) bgDist[p] = visited[p] ? 0 : 255;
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
      const r = d[i],
        g = d[i + 1],
        b = d[i + 2];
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

  let left = w,
    top = h,
    right = 0,
    bottom = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (d[(y * w + x) * 4 + 3] < 32) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  }

  let fx0 = w,
    fx1 = 0;
  for (let y = bottom - 36; y <= bottom; y++) {
    for (let x = left; x <= right; x++) {
      if (d[(y * w + x) * 4 + 3] < 32) continue;
      fx0 = Math.min(fx0, x);
      fx1 = Math.max(fx1, x);
    }
  }

  return {
    crop,
    w,
    h,
    left,
    top,
    right,
    bottom,
    crownH: bottom - top + 1,
    fx0,
    fx1,
    footMid: (fx0 + fx1) / 2,
  };
}

const [src0, src1, src2, src3] = await Promise.all([
  loadImage(p0Path),
  loadImage(p1Path),
  loadImage(p2Path),
  loadImage(p3Path),
]);

const p0 = extractCutout(src0, 'p0');
const p1 = extractCutout(src1, 'p1');
const p2 = extractCutout(src2, 'p2');
const p3 = extractCutout(src3, 'p3');

// Cell: 224 x 216 logical -> 448 x 432 at 2x, pivot (192, 400), floorY = 406
// Matches Chun-Li's H. Kick height ratios vs idle[0] (75px -> 325px):
//   p0: 79/75 * 325 = 342px
//   p1: 86/75 * 325 = 373px
//   p2: 74/75 * 325 = 321px
//   p3: 72/75 * 325 = 312px
const cellW = 448;
const cellH = 432;
const pivotX = 192;
const pivotY = 400;
const floorY = 406;
const plantedAnchorX = 184; // Keeps spinning pivot foot locked near center axis with generous left & right clearance

const specs = [
  { key: 'p0', pose: p0, targetH: 342 },
  { key: 'p1', pose: p1, targetH: 373 },
  { key: 'p2', pose: p2, targetH: 321 },
  { key: 'p3', pose: p3, targetH: 312 },
];

const cells = {};
for (const sp of specs) {
  const sc = sp.targetH / sp.pose.crownH;
  const cell = createCanvas(cellW, cellH);
  const cctx = cell.getContext('2d');
  cctx.imageSmoothingQuality = 'high';
  const dx = Math.round(plantedAnchorX - sp.pose.footMid * sc);
  const dy = Math.round(floorY - sp.pose.bottom * sc);
  cctx.drawImage(
    sp.pose.crop,
    0,
    0,
    sp.pose.w,
    sp.pose.h,
    dx,
    dy,
    Math.round(sp.pose.w * sc),
    Math.round(sp.pose.h * sc)
  );
  const d = cctx.getImageData(0, 0, cellW, cellH).data;
  let left = cellW,
    top = cellH,
    right = 0,
    bottom = 0;
  for (let y = 0; y < cellH; y++) {
    for (let x = 0; x < cellW; x++) {
      if (d[(y * cellW + x) * 4 + 3] < 32) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  }
  let rfx0 = cellW,
    rfx1 = 0;
  for (let y = bottom - 16; y <= bottom; y++) {
    for (let x = 0; x < cellW; x++) {
      if (d[(y * cellW + x) * 4 + 3] < 32) continue;
      rfx0 = Math.min(rfx0, x);
      rfx1 = Math.max(rfx1, x);
    }
  }
  cells[sp.key] = {
    cell,
    scale: Number(sc.toFixed(4)),
    bounds: { left, top, right, bottom, w: right - left + 1, h: bottom - top + 1 },
    plantedFoot: { rfx0, rfx1, mid: Number(((rfx0 + rfx1) / 2).toFixed(1)) },
  };
}

// Measure extended kicking leg/sneaker world bounds in active p1 (above waist/hip)
function measureKickBox(cellObj, xMin, yMax) {
  const d = cellObj.cell.getContext('2d').getImageData(0, 0, cellW, cellH).data;
  let kx0 = cellW,
    kx1 = 0,
    ky0 = cellH,
    ky1 = 0;
  for (let y = 0; y <= yMax; y++) {
    for (let x = xMin; x < cellW; x++) {
      if (d[(y * cellW + x) * 4 + 3] < 32) continue;
      kx0 = Math.min(kx0, x);
      kx1 = Math.max(kx1, x);
      ky0 = Math.min(ky0, y);
      ky1 = Math.max(ky1, y);
    }
  }
  const spriteScale = 1.22;
  const hbScale = 1.17;
  const toHbX = (cx) => Math.round((((cx - pivotX) / 2) * spriteScale) / hbScale);
  const toHbY = (cy) => Math.round((((cy - pivotY) / 2) * spriteScale) / hbScale);
  return {
    px2x: { kx0, kx1, ky0, ky1 },
    hitboxSuggestion: {
      x: toHbX(kx0),
      y: toHbY(ky0),
      w: toHbX(kx1) - toHbX(kx0),
      h: toHbY(ky1) - toHbY(ky0),
    },
  };
}

console.log('Packed H. Kick cells:', {
  p0: { scale: cells.p0.scale, bounds: cells.p0.bounds, plantedFoot: cells.p0.plantedFoot },
  p1: {
    scale: cells.p1.scale,
    bounds: cells.p1.bounds,
    plantedFoot: cells.p1.plantedFoot,
    kick: measureKickBox(cells.p1, 215, 225),
  },
  p2: { scale: cells.p2.scale, bounds: cells.p2.bounds, plantedFoot: cells.p2.plantedFoot },
  p3: { scale: cells.p3.scale, bounds: cells.p3.bounds, plantedFoot: cells.p3.plantedFoot },
});

// Pack 4-frame sprite sheet: [p0, p1, p2, p3]
const sheet = createCanvas(cellW * 4, cellH);
const sctx = sheet.getContext('2d');
const seq = [cells.p0.cell, cells.p1.cell, cells.p2.cell, cells.p3.cell];
for (let i = 0; i < 4; i++) {
  sctx.drawImage(seq[i], i * cellW, 0);
}

await mkdir('public/assets/animations/lorena', { recursive: true });
await writeFile('public/assets/animations/lorena/heavy-kick.png', sheet.toBuffer('image/png'));

// Visual inspection strip: idle[0] | p0 | p1 | p2 | p3
const idleImg = await loadImage('public/assets/animations/lorena/idle.png');
const zoom = createCanvas(384 + cellW * 4, cellH);
const zctx = zoom.getContext('2d');
zctx.fillStyle = '#182831';
zctx.fillRect(0, 0, zoom.width, zoom.height);
zctx.drawImage(idleImg, 0, 0, 384, 400, 0, 32, 384, 400);
for (let i = 0; i < 4; i++) {
  zctx.drawImage(seq[i], 384 + i * cellW, 0);
}

zctx.strokeStyle = '#74b5be';
zctx.lineWidth = 2;
zctx.beginPath();
zctx.moveTo(0, floorY);
zctx.lineTo(zoom.width, floorY);
zctx.stroke();

zctx.strokeStyle = 'rgba(244, 114, 182, 0.45)';
zctx.lineWidth = 1;
for (const px of [192, 384 + pivotX, 384 + cellW + pivotX, 384 + cellW * 2 + pivotX, 384 + cellW * 3 + pivotX]) {
  zctx.beginPath();
  zctx.moveTo(px, 0);
  zctx.lineTo(px, cellH);
  zctx.stroke();
}

zctx.strokeStyle = 'rgba(52, 211, 153, 0.45)';
for (let i = 0; i < 4; i++) {
  const ax = 384 + i * cellW + plantedAnchorX;
  zctx.beginPath();
  zctx.moveTo(ax, 0);
  zctx.lineTo(ax, cellH);
  zctx.stroke();
}

zctx.fillStyle = '#e2e8f0';
zctx.font = 'bold 14px sans-serif';
zctx.fillText('idle[0] (h=325)', 12, 22);
zctx.fillText(`p0 windup (h=${cells.p0.bounds.h})`, 384 + 12, 22);
zctx.fillText(`p1 back kick (h=${cells.p1.bounds.h})`, 384 + cellW + 12, 22);
zctx.fillText(`p2 retract A (h=${cells.p2.bounds.h})`, 384 + cellW * 2 + 12, 22);
zctx.fillText(`p3 retract B (h=${cells.p3.bounds.h})`, 384 + cellW * 3 + 12, 22);

await writeFile('output/lorena_hkick_zoom.png', zoom.toBuffer('image/png'));
console.log('Saved heavy-kick.png and output/lorena_hkick_zoom.png');
