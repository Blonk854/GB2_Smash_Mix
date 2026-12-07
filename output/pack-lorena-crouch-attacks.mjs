import { createCanvas, loadImage } from '@napi-rs/canvas';
import { mkdir, writeFile } from 'node:fs/promises';

const paths = {
  cp0: 'src/assets/images/lorena_cpunch_p0_v4_1796634365128.jpg',
  cp1: 'src/assets/images/lorena_cpunch_p1_1796634269536.jpg',
  clk0: 'src/assets/images/lorena_clkick_p0_v3_1796634310097.jpg',
  clk1: 'src/assets/images/lorena_clkick_p1_v2_1796634292127.jpg',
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

  // Clear enclosed pure-white gaps (e.g. under knees/arms) while preserving eyes & cool-white sneakers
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
  console.log(`[${label}] Cleared interior white:`, cleared.length, 'Preserved >25px:', preserved.length, cleared);

  // De-fringe 2px JPEG halo around dark outer ink boundary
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
  };
}

const entries = await Promise.all(
  Object.entries(paths).map(async ([k, p]) => [k, extractCutout(await loadImage(p), k)])
);
const cutouts = Object.fromEntries(entries);

// Cell: 224 x 200 logical -> 448 x 400 at 2x, pivot (192, 368), ground bottomY = 374 (matching crouch.png)
const cellW = 448;
const cellH = 400;
const floorY = 374;

// cp0 & cp1 share exact rear-foot registration (crouch.png has minX=105 at 226/735 scale)
const cpScale = 226 / cutouts.cp0.crownH;
const specs = [
  { key: 'cp0', scale: cpScale, dx: Math.round(105 - cutouts.cp0.left * cpScale), bottomY: floorY },
  { key: 'cp1', scale: cpScale, dx: Math.round(105 - cutouts.cp1.left * cpScale), bottomY: floorY },
  // clkick_p0 drops below deep crouch (~212px vs 226px), centered slightly compact around pivot x=192
  { key: 'clk0', targetH: 212, centerX: 192, bottomY: floorY },
  // clkick_p1 drops into low seated ankle poke (~176px), anchored at left rear hip/hand brace (left edge ~105 matching back stance)
  { key: 'clk1', targetH: 176, dxTargetLeft: 105, bottomY: floorY },
];

const cells = {};
for (const sp of specs) {
  const pose = cutouts[sp.key];
  const sc = sp.scale ?? sp.targetH / pose.crownH;
  const cell = createCanvas(cellW, cellH);
  const cctx = cell.getContext('2d');
  cctx.imageSmoothingQuality = 'high';
  const dx =
    sp.dx !== undefined
      ? sp.dx
      : sp.dxTargetLeft !== undefined
        ? Math.round(sp.dxTargetLeft - pose.left * sc)
        : Math.round(sp.centerX - ((pose.left + pose.right) / 2) * sc);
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
  'Packed crouch attack poses:',
  Object.fromEntries(Object.entries(cells).map(([k, v]) => [k, { scale: v.scale, bounds: v.bounds }]))
);

function buildSheet(keys) {
  const sheet = createCanvas(cellW * keys.length, cellH);
  const sctx = sheet.getContext('2d');
  keys.forEach((k, i) => sctx.drawImage(cells[k].cell, i * cellW, 0));
  return sheet;
}

const cpKeys = ['cp0', 'cp1', 'cp0'];
const clkKeys = ['clk0', 'clk1', 'clk0'];

await mkdir('public/assets/animations/lorena', { recursive: true });
await writeFile('public/assets/animations/lorena/crouch-punch.png', buildSheet(cpKeys).toBuffer('image/png'));
await writeFile('public/assets/animations/lorena/crouch-light-kick.png', buildSheet(clkKeys).toBuffer('image/png'));

// Visual zoom strip with crouch.png anchor on left
const crouchImg = await loadImage('public/assets/animations/lorena/crouch.png');
const zoom = createCanvas(384 + cellW * 3, cellH * 2);
const zctx = zoom.getContext('2d');
zctx.fillStyle = '#182831';
zctx.fillRect(0, 0, zoom.width, zoom.height);
zctx.drawImage(crouchImg, 0, 0);
zctx.drawImage(crouchImg, 0, cellH);

cpKeys.forEach((k, i) => zctx.drawImage(cells[k].cell, 384 + i * cellW, 0));
clkKeys.forEach((k, i) => zctx.drawImage(cells[k].cell, 384 + i * cellW, cellH));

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
zctx.fillText('crouch.png (h=226)', 12, 22);
zctx.fillText('crouch.png (h=226)', 12, cellH + 22);
cpKeys.forEach((k, i) => zctx.fillText(`crouchAttack1[${i}] ${k} (h=${cells[k].bounds.h})`, 384 + i * cellW + 12, 22));
clkKeys.forEach((k, i) => zctx.fillText(`crouchAttack2L[${i}] ${k} (h=${cells[k].bounds.h})`, 384 + i * cellW + 12, cellH + 22));

await writeFile('output/lorena_crouch_attacks_zoom.png', zoom.toBuffer('image/png'));
console.log('Saved crouch-punch.png, crouch-light-kick.png, and output/lorena_crouch_attacks_zoom.png');
