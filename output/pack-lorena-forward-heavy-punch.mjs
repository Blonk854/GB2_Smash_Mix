import { createCanvas, loadImage } from '@napi-rs/canvas';
import { mkdir, writeFile } from 'node:fs/promises';

const sourcePath = process.argv[2] ?? 'src/assets/images/lorena_fwd_hpunch_a_1796622394152.jpg';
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

  // Clear enclosed background gaps above sneakers (y < 640), preserving eye sclera (small blobs near face)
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
      // Clear background gaps enclosed by arms/skirt/ribbon (> 90px above sneakers)
      // Also check smaller interior gaps between forearms/hands if clearly outside face/eye box (y > 235)
      const isEyeRegion = cy0 >= 150 && cy1 <= 220 && comp.length < 180;
      if (!isEyeRegion && cy1 < 640 && comp.length > 25) {
        for (const cp of comp) visited[cp] = 1;
        cleared.push({ len: comp.length, cx0, cx1, cy0, cy1 });
      } else if (comp.length > 10) {
        preserved.push({ len: comp.length, cx0, cx1, cy0, cy1 });
      }
    }
  }
  console.log(`Pose ${poseIdx} cleared interior white:`, cleared);
  console.log(`Pose ${poseIdx} preserved interior white >10px:`, preserved);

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

  // Measure sneaker bounds near bottom 36px
  let fx0 = w, fx1 = 0;
  for (let y = bottom - 36; y <= bottom; y++) {
    for (let x = 0; x < w; x++) {
      if (d[(y * w + x) * 4 + 3] < 32) continue;
      fx0 = Math.min(fx0, x);
      fx1 = Math.max(fx1, x);
    }
  }

  // Measure extended double-palm bounds on pose 1 (upper half, rightmost region past wrist cuff)
  let palmLeft = w, palmRight = 0, palmTop = h, palmBot = 0;
  if (poseIdx === 1) {
    const startX = Math.round(left + (right - left) * 0.78);
    for (let y = top + 60; y < top + 340; y++) {
      for (let x = startX; x <= right; x++) {
        if (d[(y * w + x) * 4 + 3] < 32) continue;
        palmLeft = Math.min(palmLeft, x);
        palmRight = Math.max(palmRight, x);
        palmTop = Math.min(palmTop, y);
        palmBot = Math.max(palmBot, y);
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
    palm: poseIdx === 1 ? { palmLeft, palmRight, palmTop, palmBot } : undefined,
  };
}

const p0 = extractTransparentPose(spans[0][0], spans[0][1], 0);
const p1 = extractTransparentPose(spans[1][0], spans[1][1], 1);
console.log('Pose 0 metrics:', { w: p0.right - p0.left + 1, h: p0.crownH, fx0: p0.fx0, fx1: p0.fx1, footMid: p0.footMid });
console.log('Pose 1 metrics:', { w: p1.right - p1.left + 1, h: p1.crownH, fx0: p1.fx0, fx1: p1.fx1, footMid: p1.footMid, palm: p1.palm });

// Standard 192 x 200 logical cell -> 384 x 400 at 2x, pivot (192, 368), floorY = 374.
// Uniform scale derived from Chun-Li Forward H. Punch pose 0 height (76px vs idle[0] 75px -> 325 * 76/75 = 329px -> 330px).
const cellW = 384;
const cellH = 400;
const floorY = 374;
const pivotX = 192;
const scale = 330 / p0.crownH;

// Center pose 0's foot midpoint on pivotX=192, then lock pose 1's rear sneaker to the exact same X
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
    palm: pose.palm
      ? {
          left: Math.round(dx + pose.palm.palmLeft * scale),
          right: Math.round(dx + pose.palm.palmRight * scale),
          top: Math.round(dy + pose.palm.palmTop * scale),
          bot: Math.round(dy + pose.palm.palmBot * scale),
        }
      : undefined,
  };
};

// 3-frame atlas matching Chun-Li Forward H. Punch row left-to-right: [chamber, double palm, chamber]
const sheet = createCanvas(cellW * 3, cellH);
const outCtx = sheet.getContext('2d');
const c0 = renderCell(p0, p0Dx);
const c1 = renderCell(p1, p1Dx);
outCtx.drawImage(c0.cell, 0, 0);
outCtx.drawImage(c1.cell, cellW, 0);
outCtx.drawImage(c0.cell, cellW * 2, 0);

console.log('Packed bounds:', {
  cellW,
  cellH,
  scale: Number(scale.toFixed(4)),
  p0Height: c0.bounds.bottom - c0.bounds.top + 1,
  p1Height: c1.bounds.bottom - c1.bounds.top + 1,
  b0: c0.bounds,
  b1: c1.bounds,
  palm2x: c1.palm,
});

if (c1.palm) {
  const s = 1.22; // CHARACTERS.lorena.spriteScale
  const hb = 1.17; // VISUAL_HITBOX_SCALE
  const leftWorldX = ((c1.palm.left - pivotX) / 2) * s;
  const rightWorldX = ((c1.palm.right - pivotX) / 2) * s;
  const topWorldY = ((c1.palm.top - 368) / 2) * s;
  const botWorldY = ((c1.palm.bot - 368) / 2) * s;
  console.log('Double-palm in world coords:', {
    leftWorldX: Number(leftWorldX.toFixed(1)),
    rightWorldX: Number(rightWorldX.toFixed(1)),
    topWorldY: Number(topWorldY.toFixed(1)),
    botWorldY: Number(botWorldY.toFixed(1)),
    hbLeft: Number((leftWorldX / hb).toFixed(1)),
    hbRight: Number((rightWorldX / hb).toFixed(1)),
    hbTop: Number((topWorldY / hb).toFixed(1)),
    hbBot: Number((botWorldY / hb).toFixed(1)),
  });
}

await mkdir('public/assets/animations/lorena', { recursive: true });
await writeFile('public/assets/animations/lorena/forward-heavy-punch.png', sheet.toBuffer('image/png'));

// Visual dark-bg check: idle[0] | mp[0] | fhp[0] | fhp[1] | fhp[2]
const idleImg = await loadImage('public/assets/animations/lorena/idle.png');
const flpImg = await loadImage('public/assets/animations/lorena/forward-light-punch.png');
const check = createCanvas(384 * 2 + cellW * 3, cellH);
const kctx = check.getContext('2d');
kctx.fillStyle = '#182831';
kctx.fillRect(0, 0, check.width, check.height);
kctx.drawImage(idleImg, 0, 0, 384, cellH, 0, 0, 384, cellH);
kctx.drawImage(flpImg, 0, 0, 384, cellH, 384, 0, 384, cellH);
kctx.drawImage(sheet, 768, 0);

kctx.strokeStyle = '#74b5be';
kctx.lineWidth = 2;
kctx.beginPath();
kctx.moveTo(0, floorY);
kctx.lineTo(check.width, floorY);
kctx.stroke();

kctx.strokeStyle = 'rgba(244, 114, 182, 0.45)';
kctx.lineWidth = 1;
const xOffsets = [0, 384, 768, 768 + cellW, 768 + cellW * 2];
for (const xo of xOffsets) {
  kctx.beginPath();
  kctx.moveTo(xo + pivotX, 0);
  kctx.lineTo(xo + pivotX, cellH);
  kctx.stroke();
}

kctx.strokeStyle = 'rgba(52, 211, 153, 0.45)';
for (let i = 2; i < 5; i++) {
  kctx.beginPath();
  kctx.moveTo(xOffsets[i] + p0RearX, 0);
  kctx.lineTo(xOffsets[i] + p0RearX, cellH);
  kctx.stroke();
}

kctx.strokeStyle = 'rgba(251, 191, 36, 0.35)';
kctx.beginPath();
kctx.moveTo(0, 44);
kctx.lineTo(check.width, 44);
kctx.stroke();

kctx.fillStyle = '#cbd5e1';
kctx.font = 'bold 14px sans-serif';
kctx.fillText('idle[0]', 12, 22);
kctx.fillText('flp[0]', 384 + 12, 22);
kctx.fillText('fhp[0] (startup)', xOffsets[2] + 12, 22);
kctx.fillText('fhp[1] (active double palm)', xOffsets[3] + 12, 22);
kctx.fillText('fhp[2] (recovery)', xOffsets[4] + 12, 22);

await writeFile('output/lorena_fwd_hpunch_zoom.png', check.toBuffer('image/png'));
console.log(`Saved public/assets/animations/lorena/forward-heavy-punch.png (${cellW * 3}x${cellH})`);
