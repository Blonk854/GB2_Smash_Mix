import { createCanvas, loadImage } from '@napi-rs/canvas';
import { mkdir, writeFile } from 'node:fs/promises';

const paths = {
  p0: 'src/assets/images/lorena_kick_p0_1796631098205.jpg',
  fkThrust: 'src/assets/images/lorena_fk_thrust_1796633463276.jpg',
  flipVert: 'src/assets/images/lorena_flip_vert_1796633462752.jpg',
  flipDiag: 'src/assets/images/lorena_flip_diag_1796633466430.jpg',
  flipTuck: 'src/assets/images/lorena_flip_tuck_1796633464195.jpg',
  nbLaunch: 'src/assets/images/lorena_nb_launch_v2_1796633486796.jpg',
  nbDive: 'src/assets/images/lorena_nb_dive_1796633469784.jpg',
  nbLand: 'src/assets/images/lorena_nb_land_1796633467945.jpg',
};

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
  console.log(`[${label}] Cleared interior white:`, cleared.length, 'Preserved >25px:', preserved.length);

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
    crownW: right - left + 1,
    crownH: bottom - top + 1,
    midX: (left + right) / 2,
    fx0,
    fx1,
    footMid: (fx0 + fx1) / 2,
  };
}

const entries = await Promise.all(
  Object.entries(paths).map(async ([k, p]) => [k, extractCutout(await loadImage(p), k)])
);
const cutouts = Object.fromEntries(entries);

// Cell: 224 x 216 logical -> 448 x 432 at 2x, pivot (192, 400), floorY = 406
const cellW = 448;
const cellH = 432;
const pivotX = 192;
const floorY = 406;

const specs = [
  { key: 'p0', targetH: 338, anchorMode: 'foot', anchorX: 152, bottomY: floorY },
  { key: 'fkThrust', targetH: 347, anchorMode: 'foot', anchorX: 152, bottomY: floorY },
  { key: 'flipVert', targetH: 388, anchorMode: 'mid', anchorX: 200, bottomY: floorY - 12 },
  { key: 'flipDiag', targetH: 334, anchorMode: 'mid', anchorX: 220, bottomY: floorY - 38 },
  { key: 'flipTuck', targetH: 321, anchorMode: 'mid', anchorX: 212, bottomY: floorY - 52 },
  { key: 'nbLaunch', targetH: 396, anchorMode: 'foot', anchorX: 184, bottomY: floorY },
  { key: 'nbDive', targetH: 373, anchorMode: 'mid', anchorX: 224, bottomY: floorY - 2 },
  { key: 'nbLand', targetH: 303, anchorMode: 'mid', anchorX: 212, bottomY: floorY - 24 },
];

const cells = {};
for (const sp of specs) {
  const pose = cutouts[sp.key];
  const sc = sp.targetH / pose.crownH;
  const cell = createCanvas(cellW, cellH);
  const cctx = cell.getContext('2d');
  cctx.imageSmoothingQuality = 'high';
  const refX = sp.anchorMode === 'foot' ? pose.footMid : pose.midX;
  const dx = Math.round(sp.anchorX - refX * sc);
  const dy = Math.round(sp.bottomY - pose.bottom * sc);
  cctx.drawImage(pose.crop, 0, 0, pose.w, pose.h, dx, dy, Math.round(pose.w * sc), Math.round(pose.h * sc));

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
  cells[sp.key] = {
    cell,
    scale: Number(sc.toFixed(4)),
    bounds: { left, top, right, bottom, w: right - left + 1, h: bottom - top + 1 },
  };
}

console.log(
  'Packed forward-kick poses:',
  Object.fromEntries(Object.entries(cells).map(([k, v]) => [k, { scale: v.scale, bounds: v.bounds }]))
);

function buildSheet(keys) {
  const sheet = createCanvas(cellW * keys.length, cellH);
  const sctx = sheet.getContext('2d');
  keys.forEach((k, i) => sctx.drawImage(cells[k].cell, i * cellW, 0));
  return sheet;
}

const fkKeys = ['p0', 'fkThrust', 'flipVert', 'flipDiag', 'flipTuck'];
const nbKeys = ['nbLaunch', 'flipTuck', 'flipDiag', 'flipVert', 'nbDive', 'nbLand'];

const fkSheet = buildSheet(fkKeys);
const nbSheet = buildSheet(nbKeys);

await mkdir('public/assets/animations/lorena', { recursive: true });
await writeFile('public/assets/animations/lorena/forward-medium-kick.png', fkSheet.toBuffer('image/png'));
await writeFile('public/assets/animations/lorena/forward-heavy-kick.png', nbSheet.toBuffer('image/png'));

// Visual inspection board: Row 1 Flip Kick (5 frames), Row 2 Neck Breaker (6 frames)
const idleImg = await loadImage('public/assets/animations/lorena/idle.png');
const zoom = createCanvas(384 + cellW * 6, cellH * 2);
const zctx = zoom.getContext('2d');
zctx.fillStyle = '#182831';
zctx.fillRect(0, 0, zoom.width, zoom.height);
zctx.drawImage(idleImg, 0, 0, 384, 400, 0, 32, 384, 400);
zctx.drawImage(idleImg, 0, 0, 384, 400, 0, cellH + 32, 384, 400);

fkKeys.forEach((k, i) => zctx.drawImage(cells[k].cell, 384 + i * cellW, 0));
nbKeys.forEach((k, i) => zctx.drawImage(cells[k].cell, 384 + i * cellW, cellH));

zctx.strokeStyle = '#74b5be';
zctx.lineWidth = 2;
for (const fy of [floorY, cellH + floorY]) {
  zctx.beginPath();
  zctx.moveTo(0, fy);
  zctx.lineTo(zoom.width, fy);
  zctx.stroke();
}

zctx.fillStyle = '#e2e8f0';
zctx.font = 'bold 14px sans-serif';
fkKeys.forEach((k, i) => zctx.fillText(`FK[${i}] ${k} (h=${cells[k].bounds.h})`, 384 + i * cellW + 12, 22));
nbKeys.forEach((k, i) => zctx.fillText(`NB[${i}] ${k} (h=${cells[k].bounds.h})`, 384 + i * cellW + 12, cellH + 22));

await writeFile('output/lorena_fwd_kicks_zoom.png', zoom.toBuffer('image/png'));
console.log('Saved forward-medium-kick.png, forward-heavy-kick.png, and output/lorena_fwd_kicks_zoom.png');
