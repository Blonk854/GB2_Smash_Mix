import { createCanvas, loadImage } from '@napi-rs/canvas';
import { mkdir, writeFile } from 'node:fs/promises';

const sourcePath = process.argv[2] ?? 'src/assets/images/lorena_lpunch_clean_1796617033544.jpg';
const source = await loadImage(sourcePath);

const srcCanvas = createCanvas(source.width, source.height);
const sctx = srcCanvas.getContext('2d');
sctx.drawImage(source, 0, 0);
const srcData = sctx.getImageData(0, 0, source.width, source.height);

const colHas = new Uint8Array(source.width);
for (let x = 0; x < source.width; x++) {
  for (let y = 0; y < source.height; y++) {
    const i = (y * source.width + x) * 4;
    if (srcData.data[i] < 235 || srcData.data[i + 1] < 235 || srcData.data[i + 2] < 235) {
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
if (spans.length !== 2) {
  throw new Error(`Expected 2 pose spans, found ${spans.length}: ${JSON.stringify(spans)}`);
}

function extractTransparentPose(x0, x1, poseIdx) {
  const pad = 16;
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

  // Clear enclosed background gaps above sneakers (y < 600), preserving small eye sclera (< 90 px)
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
      for (let k = 0; k < comp.length; k++) {
        const cur = comp[k];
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
      if (comp.length > 90 && cy1 < 600) {
        for (const cp of comp) visited[cp] = 1;
        cleared.push({ len: comp.length, cx0, cx1, cy0, cy1 });
      } else if (comp.length > 25) {
        preserved.push({ len: comp.length, cx0, cx1, cy0, cy1 });
      }
    }
  }
  console.log(`Pose ${poseIdx} cleared interior white:`, cleared);
  console.log(`Pose ${poseIdx} preserved interior white >25px:`, preserved);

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

  // Measure sneaker stance center near the floor line (bottom 20px of figure)
  let fx0 = w, fx1 = 0;
  for (let y = bottom - 20; y <= bottom; y++) {
    for (let x = 0; x < w; x++) {
      if (d[(y * w + x) * 4 + 3] < 32) continue;
      fx0 = Math.min(fx0, x);
      fx1 = Math.max(fx1, x);
    }
  }

  // Measure head bun center & crown top (exclude raised hand on pose 1)
  const headMaxX = poseIdx === 1 ? Math.round(left + (right - left) * 0.72) : right;
  let crownTop = h;
  for (let y = 0; y < h; y++) {
    for (let x = left; x <= headMaxX; x++) {
      if (d[(y * w + x) * 4 + 3] < 32) continue;
      crownTop = Math.min(crownTop, y);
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
    crownTop,
    crownH: bottom - crownTop + 1,
    fx0,
    fx1,
    footMid: (fx0 + fx1) / 2,
  };
}

const p0 = extractTransparentPose(spans[0][0], spans[0][1], 0);
const p1 = extractTransparentPose(spans[1][0], spans[1][1], 1);
console.log('Pose 0 metrics:', {
  w: p0.right - p0.left + 1,
  h: p0.bottom - p0.top + 1,
  crownH: p0.crownH,
  footSpan: p0.fx1 - p0.fx0 + 1,
  footMid: p0.footMid,
});
console.log('Pose 1 metrics:', {
  w: p1.right - p1.left + 1,
  h: p1.bottom - p1.top + 1,
  crownH: p1.crownH,
  footSpan: p1.fx1 - p1.fx0 + 1,
  footMid: p1.footMid,
});

// Check Lorena idle[0] foot midpoint so standing LP anchors seamlessly onto idle!
const idleImg = await loadImage('public/assets/animations/lorena/idle.png');
const ic = createCanvas(384, 400);
ic.getContext('2d').drawImage(idleImg, 0, 0, 384, 400, 0, 0, 384, 400);
const id = ic.getContext('2d').getImageData(0, 0, 384, 400).data;
let ifx0 = 384, ifx1 = 0;
for (let y = 355; y <= 376; y++) {
  for (let x = 0; x < 384; x++) {
    if (id[(y * 384 + x) * 4 + 3] >= 32) {
      ifx0 = Math.min(ifx0, x);
      ifx1 = Math.max(ifx1, x);
    }
  }
}
const idleFootMid = (ifx0 + ifx1) / 2;
console.log('Lorena idle[0] feet:', { ifx0, ifx1, span: ifx1 - ifx0 + 1, idleFootMid });

// Scale crown height to 334px (Chun-Li lp crown 78px vs mid-idle 76px -> 325 * 78/76 ≈ 334px)
// Same uniform scale for both poses so head, waist, and sneakers remain 100% locked.
const cellW = 384;
const cellH = 400;
const floorY = 374;
const scale = 334 / p0.crownH;
// Anchor planted foot center at x=192 (matching idle.png registration)
const anchorFootX = 192;

const sheet = createCanvas(cellW * 3, cellH);
const outCtx = sheet.getContext('2d');

const renderCell = (pose) => {
  const cell = createCanvas(cellW, cellH);
  const cctx = cell.getContext('2d');
  cctx.imageSmoothingQuality = 'high';
  const dx = Math.round(anchorFootX - pose.footMid * scale);
  const dy = Math.round(floorY - pose.bottom * scale);
  const dw = Math.round(pose.w * scale);
  const dh = Math.round(pose.h * scale);
  cctx.drawImage(pose.crop, 0, 0, pose.w, pose.h, dx, dy, dw, dh);
  return {
    cell,
    bounds: {
      left: Math.round(anchorFootX + (pose.left - pose.footMid) * scale),
      right: Math.round(anchorFootX + (pose.right - pose.footMid) * scale),
      top: Math.round(floorY - (pose.bottom - pose.top) * scale),
      bottom: floorY,
      rearFoot: Math.round(anchorFootX + (pose.fx0 - pose.footMid) * scale),
      frontFoot: Math.round(anchorFootX + (pose.fx1 - pose.footMid) * scale),
    },
  };
};

// 3-frame atlas matching Chun-Li L. Punch row left-to-right: [horizontal palm, raised snap, horizontal palm]
const c0 = renderCell(p0);
const c1 = renderCell(p1);
outCtx.drawImage(c0.cell, 0, 0);
outCtx.drawImage(c1.cell, cellW, 0);
outCtx.drawImage(c0.cell, cellW * 2, 0);
console.log('Packed cell bounds (scale=' + scale.toFixed(4) + '):', {
  b0: { cellIdx: 0, ...c0.bounds },
  b1: { cellIdx: 1, ...c1.bounds },
  b2: { cellIdx: 2, ...c0.bounds },
});

await mkdir('public/assets/animations/lorena', { recursive: true });
await writeFile('public/assets/animations/lorena/light-punch.png', sheet.toBuffer('image/png'));

// Visual dark-bg check including idle[0] on left for scale/foot alignment sanity check
const check = createCanvas(cellW * 4, cellH);
const kctx = check.getContext('2d');
kctx.fillStyle = '#182831';
kctx.fillRect(0, 0, check.width, check.height);
kctx.drawImage(idleImg, 0, 0, cellW, cellH, 0, 0, cellW, cellH);
kctx.drawImage(sheet, cellW, 0);
kctx.strokeStyle = '#74b5be';
kctx.lineWidth = 2;
kctx.beginPath();
kctx.moveTo(0, floorY);
kctx.lineTo(check.width, floorY);
kctx.stroke();
// Subtle vertical pivot guides
kctx.strokeStyle = 'rgba(244, 114, 182, 0.35)';
kctx.lineWidth = 1;
for (let i = 0; i < 4; i++) {
  kctx.beginPath();
  kctx.moveTo(i * cellW + 192, 0);
  kctx.lineTo(i * cellW + 192, cellH);
  kctx.stroke();
}
// Crown line guide from idle[0] top (y=50)
kctx.strokeStyle = 'rgba(251, 191, 36, 0.35)';
kctx.beginPath();
kctx.moveTo(0, 50);
kctx.lineTo(check.width, 50);
kctx.stroke();

await writeFile('output/lorena_lpunch_zoom.png', check.toBuffer('image/png'));
console.log('Saved public/assets/animations/lorena/light-punch.png (1152x400) and output/lorena_lpunch_zoom.png');
