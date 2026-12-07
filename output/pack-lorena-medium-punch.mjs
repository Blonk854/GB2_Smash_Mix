import { createCanvas, loadImage } from '@napi-rs/canvas';
import { mkdir, writeFile } from 'node:fs/promises';

const sourcePath = process.argv[2] ?? 'src/assets/images/lorena_mpunch_v2_1796618899500.jpg';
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

  // Clear enclosed background gaps above sneakers (e.g. inside bent elbows, y < 580), preserving eye sclera (< 90 px)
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
      if (comp.length > 90 && cy1 < 580) {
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

  // Measure sneaker stance bounds near bottom 30px (accounts for slight step-in lift on pose 0 front sneaker)
  let fx0 = w, fx1 = 0;
  for (let y = bottom - 30; y <= bottom; y++) {
    for (let x = 0; x < w; x++) {
      if (d[(y * w + x) * 4 + 3] < 32) continue;
      fx0 = Math.min(fx0, x);
      fx1 = Math.max(fx1, x);
    }
  }

  // Measure striking arm/palm band in pose 1 (rightmost 35% of figure)
  let handTop = h, handBottom = 0, handLeft = w, handRight = 0;
  if (poseIdx === 1) {
    const startX = Math.round(left + (right - left) * 0.62);
    for (let y = top; y < top + Math.round((bottom - top) * 0.55); y++) {
      for (let x = startX; x <= right; x++) {
        if (d[(y * w + x) * 4 + 3] < 32) continue;
        handTop = Math.min(handTop, y);
        handBottom = Math.max(handBottom, y);
        handLeft = Math.min(handLeft, x);
        handRight = Math.max(handRight, x);
      }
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
    hand: poseIdx === 1 ? { handLeft, handRight, handTop, handBottom } : undefined,
  };
}

const p0 = extractTransparentPose(spans[0][0], spans[0][1], 0);
const p1 = extractTransparentPose(spans[1][0], spans[1][1], 1);
console.log('Pose 0 metrics:', {
  w: p0.right - p0.left + 1,
  h: p0.crownH,
  footSpan: p0.fx1 - p0.fx0 + 1,
  fx0: p0.fx0,
  fx1: p0.fx1,
  footMid: p0.footMid,
});
console.log('Pose 1 metrics:', {
  w: p1.right - p1.left + 1,
  h: p1.crownH,
  footSpan: p1.fx1 - p1.fx0 + 1,
  fx0: p1.fx0,
  fx1: p1.fx1,
  footMid: p1.footMid,
  hand: p1.hand,
});

// Cell: 224 x 200 logical -> 448 x 400 at 2x, preserving standard footPivotX=192 (96 logical) & footPivotY=368 (184 logical)
// Uniform scale matches Chun-Li M. Punch pose 0 height (74px vs idle[0] 75px -> 325 * 74/75 ≈ 321px; scale ≈ 0.645 matching LP's 0.6435).
const cellW = 448;
const cellH = 400;
const floorY = 374;
const scale = 322 / p0.crownH;
const pivotX = 192;

// Center pose 0's foot midpoint on pivotX=192 (matching idle[0] & light-punch[0]),
// then anchor pose 1's rear sneaker at the EXACT same X so the rear foot stays planted while the front leg lunges forward!
const p0Dx = Math.round(pivotX - p0.footMid * scale);
const p0RearX = Math.round(p0Dx + p0.fx0 * scale);
const p1Dx = Math.round(p0RearX - p1.fx0 * scale);

const renderCell = (pose, dx) => {
  const cell = createCanvas(cellW, cellH);
  const cctx = cell.getContext('2d');
  cctx.imageSmoothingQuality = 'high';
  const dy = Math.round(floorY - pose.bottom * scale);
  const dw = Math.round(pose.w * scale);
  const dh = Math.round(pose.h * scale);
  cctx.drawImage(pose.crop, 0, 0, pose.w, pose.h, dx, dy, dw, dh);
  return {
    cell,
    bounds: {
      left: Math.round(dx + pose.left * scale),
      right: Math.round(dx + pose.right * scale),
      top: Math.round(dy + pose.top * scale),
      bottom: Math.round(dy + pose.bottom * scale),
      rearFoot: Math.round(dx + pose.fx0 * scale),
      frontFoot: Math.round(dx + pose.fx1 * scale),
    },
    hand: pose.hand
      ? {
          left: Math.round(dx + pose.hand.handLeft * scale),
          right: Math.round(dx + pose.hand.handRight * scale),
          top: Math.round(dy + pose.hand.handTop * scale),
          bottom: Math.round(dy + pose.hand.handBottom * scale),
        }
      : undefined,
  };
};

// 3-frame atlas matching Chun-Li M. Punch row left-to-right: [chamber, lunging palm thrust, chamber]
const sheet = createCanvas(cellW * 3, cellH);
const outCtx = sheet.getContext('2d');
const c0 = renderCell(p0, p0Dx);
const c1 = renderCell(p1, p1Dx);
outCtx.drawImage(c0.cell, 0, 0);
outCtx.drawImage(c1.cell, cellW, 0);
outCtx.drawImage(c0.cell, cellW * 2, 0);

console.log('Packed cell bounds (scale=' + scale.toFixed(4) + ', cell=' + cellW + 'x' + cellH + '):', {
  b0: { cellIdx: 0, ...c0.bounds },
  b1: { cellIdx: 1, ...c1.bounds },
  b2: { cellIdx: 2, ...c0.bounds },
  p1HandAt2x: c1.hand,
});

// Convert pose 1 striking arm to logical sprite coordinates relative to pivot (192, 368) and world coords (spriteScale=1.22, VISUAL_HITBOX_SCALE=1.17)
if (c1.hand) {
  const spriteScale = 1.22;
  const hbScale = 1.17;
  const tipWorldX = ((c1.hand.right - pivotX) / 2) * spriteScale;
  const topWorldY = ((c1.hand.top - 368) / 2) * spriteScale;
  const botWorldY = ((c1.hand.bottom - 368) / 2) * spriteScale;
  console.log('Pose 1 hand in world coords (px from fighter origin):', {
    tipWorldX: Number(tipWorldX.toFixed(1)),
    topWorldY: Number(topWorldY.toFixed(1)),
    botWorldY: Number(botWorldY.toFixed(1)),
    equivalentHitboxRight: Number((tipWorldX / hbScale).toFixed(1)),
    equivalentHitboxTop: Number((topWorldY / hbScale).toFixed(1)),
    equivalentHitboxH: Number(((botWorldY - topWorldY) / hbScale).toFixed(1)),
  });
}

await mkdir('public/assets/animations/lorena', { recursive: true });
await writeFile('public/assets/animations/lorena/medium-punch.png', sheet.toBuffer('image/png'));

// Visual dark-bg check: idle[0] | lp[0] | mp[0] | mp[1] | mp[2]
const idleImg = await loadImage('public/assets/animations/lorena/idle.png');
const lpImg = await loadImage('public/assets/animations/lorena/light-punch.png');
const check = createCanvas(384 * 2 + cellW * 3, cellH);
const kctx = check.getContext('2d');
kctx.fillStyle = '#182831';
kctx.fillRect(0, 0, check.width, check.height);
kctx.drawImage(idleImg, 0, 0, 384, 400, 0, 0, 384, 400);
kctx.drawImage(lpImg, 0, 0, 384, 400, 384, 0, 384, 400);
kctx.drawImage(sheet, 384 * 2, 0);

// Floor line
kctx.strokeStyle = '#74b5be';
kctx.lineWidth = 2;
kctx.beginPath();
kctx.moveTo(0, floorY);
kctx.lineTo(check.width, floorY);
kctx.stroke();

// Pivot vertical guides
kctx.strokeStyle = 'rgba(244, 114, 182, 0.45)';
kctx.lineWidth = 1;
for (const px of [192, 384 + 192, 768 + 192, 768 + cellW + 192, 768 + cellW * 2 + 192]) {
  kctx.beginPath();
  kctx.moveTo(px, 0);
  kctx.lineTo(px, cellH);
  kctx.stroke();
}

// Rear foot lock guide on mp[0..2]
kctx.strokeStyle = 'rgba(52, 211, 153, 0.45)';
for (let i = 0; i < 3; i++) {
  const rx = 768 + i * cellW + p0RearX;
  kctx.beginPath();
  kctx.moveTo(rx, 0);
  kctx.lineTo(rx, cellH);
  kctx.stroke();
}

// Crown guide line from idle[0] top (y=50)
kctx.strokeStyle = 'rgba(251, 191, 36, 0.35)';
kctx.beginPath();
kctx.moveTo(0, 50);
kctx.lineTo(check.width, 50);
kctx.stroke();

// Labels
kctx.fillStyle = '#cbd5e1';
kctx.font = 'bold 14px sans-serif';
kctx.fillText('idle[0]', 12, 22);
kctx.fillText('lp[0]', 384 + 12, 22);
kctx.fillText('mp[0] (startup)', 768 + 12, 22);
kctx.fillText('mp[1] (active lunge)', 768 + cellW + 12, 22);
kctx.fillText('mp[2] (recovery)', 768 + cellW * 2 + 12, 22);

await writeFile('output/lorena_mpunch_zoom.png', check.toBuffer('image/png'));
console.log(`Saved public/assets/animations/lorena/medium-punch.png (${cellW * 3}x${cellH}) and output/lorena_mpunch_zoom.png`);
