import { createCanvas, loadImage } from '@napi-rs/canvas';
import { mkdir, writeFile } from 'node:fs/promises';

const standSourcePath =
  process.argv[2] ?? 'src/assets/images/lorena_block_stand_a_1796627518997.jpg';
const crouchLowerSourcePath =
  process.argv[3] ?? 'src/assets/images/lorena_block_crouch_b_1796627530865.jpg';

/**
 * Flood-fills pure/near-white background from image borders, clears only pure-white
 * interior background cutouts (preserving cool blue-tinted ice-white sneakers and eye whites),
 * and de-fringes the 2px JPEG halo around dark plum-black comic ink outlines.
 */
function extractCutout(source, label, extraClearPredicate = () => false) {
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

  // Inspect enclosed bright-neutral components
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
      const inEyeBox =
        cy0 >= Math.round(h * 0.18) &&
        cy1 <= Math.round(h * 0.30) &&
        cx0 >= Math.round(w * 0.42) &&
        cx1 <= Math.round(w * 0.62);
      const isCoolSneakerWhite = avgB > avgR + 2;
      const isPureWhiteBgSliver =
        avgR >= 248 && avgG >= 245 && avgB >= 248 && Math.abs(avgR - avgB) <= 2;

      if (
        !inEyeBox &&
        !isCoolSneakerWhite &&
        ((isPureWhiteBgSliver && comp.length >= 16) || extraClearPredicate(info))
      ) {
        for (const cp of comp) visited[cp] = 1;
        cleared.push(info);
      } else if (comp.length > 16) {
        preserved.push(info);
      }
    }
  }

  console.log(`[${label}] Cleared interior white:`, cleared);
  console.log(`[${label}] Preserved interior white >16px:`, preserved);

  // De-fringe 2px halo around outer dark ink boundary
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
  return crop;
}

function getOpaqueBounds(canvas) {
  const w = canvas.width,
    h = canvas.height;
  const d = canvas.getContext('2d').getImageData(0, 0, w, h).data;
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
  return { left, top, right, bottom, w: right - left + 1, h: bottom - top + 1 };
}

/**
 * Finds the gold waist sash bottom dark-ink curve yBottom(x) for seamless compositing.
 */
function traceSashBand(canvas, yMin, yMax) {
  const w = canvas.width,
    h = canvas.height;
  const d = canvas.getContext('2d').getImageData(0, 0, w, h).data;
  const isGold = (r, g, b, a) =>
    a > 200 && r > 155 && g > 120 && b < 130 && r - b > 55 && g - b > 30;
  const isDarkInk = (r, g, b, a) => a > 180 && r < 75 && g < 60 && b < 75;

  let xMin = w,
    xMax = 0;
  const topY = new Int32Array(w).fill(-1);
  const botY = new Int32Array(w).fill(-1);

  for (let x = Math.round(w * 0.22); x < Math.round(w * 0.62); x++) {
    let firstG = -1,
      lastG = -1;
    let gCount = 0;
    for (let y = yMin; y <= yMax; y++) {
      const i = (y * w + x) * 4;
      if (isGold(d[i], d[i + 1], d[i + 2], d[i + 3])) {
        if (firstG === -1) firstG = y;
        lastG = y;
        gCount++;
      }
    }
    if (gCount >= 18) {
      xMin = Math.min(xMin, x);
      xMax = Math.max(xMax, x);
      // Walk up/down to outer edge of dark ink border
      let ty = firstG;
      while (ty > yMin - 10) {
        const i = ((ty - 1) * w + x) * 4;
        if (!isDarkInk(d[i], d[i + 1], d[i + 2], d[i + 3])) break;
        ty--;
      }
      let by = lastG;
      while (by < yMax + 10) {
        const i = ((by + 1) * w + x) * 4;
        if (!isDarkInk(d[i], d[i + 1], d[i + 2], d[i + 3])) break;
        by++;
      }
      topY[x] = ty;
      botY[x] = by;
    }
  }

  // Linear fit on botY for tilt and center
  let sx = 0,
    sy = 0,
    sxx = 0,
    sxy = 0,
    n = 0;
  let sumTop = 0;
  for (let x = xMin + 12; x <= xMax - 12; x++) {
    if (botY[x] < 0) continue;
    sx += x;
    sy += botY[x];
    sxx += x * x;
    sxy += x * botY[x];
    sumTop += topY[x];
    n++;
  }
  const slope = (n * sxy - sx * sy) / (n * sxx - sx * sx);
  const cx = (xMin + xMax) / 2;
  const botCenter = sy / n;
  const topCenter = sumTop / n;
  return { xMin, xMax, width: xMax - xMin + 1, cx, topCenter, botCenter, slope, topY, botY };
}

const standSrc = await loadImage(standSourcePath);
const crouchSrc = await loadImage(crouchLowerSourcePath);

const standCut = extractCutout(standSrc, 'standA');
const crouchLowerCut = extractCutout(crouchSrc, 'crouchB');

// -----------------------------------------------------------------------------
// 1. Pack Standing Block (block-stand.png) — single 384 x 400 cell at 2x
// -----------------------------------------------------------------------------
const cellW = 384;
const cellH = 400;
const pivotX = 192;
const floorY = 374; // matches idle.png soles at y=374 (rear=374, front=371)

const standBounds = getOpaqueBounds(standCut);
console.log('standCut raw bounds:', standBounds);

// Chun-Li standing block is 74px tall vs idle[0] 75px -> 74/75 * 325 = 321px.
// Using 321px gives hair-bun span ~80px (matches idle[0] 83px & wallJump 77px).
const standTargetH = 321;
const standScale = standTargetH / standBounds.h;
const standSheet = createCanvas(cellW, cellH);
const ssCtx = standSheet.getContext('2d');
ssCtx.imageSmoothingQuality = 'high';

const standMidX = (standBounds.left + standBounds.right) / 2;
// Slightly shift left by 2px so rear/front planted stance center sits right over pivotX=192
const standDx = Math.round(pivotX - standMidX * standScale);
const standDy = Math.round(floorY - standBounds.bottom * standScale);
ssCtx.drawImage(
  standCut,
  0,
  0,
  standCut.width,
  standCut.height,
  standDx,
  standDy,
  Math.round(standCut.width * standScale),
  Math.round(standCut.height * standScale)
);
const packedStandBounds = getOpaqueBounds(standSheet);
console.log('Packed blockStand bounds:', { ...packedStandBounds, scale: Number(standScale.toFixed(4)) });

// -----------------------------------------------------------------------------
// 2. Build Seamless Crouching Block Composite:
//    Exact upper body (head + twin buns + ribbons + stacked double-forearm guard +
//    rose-pink qipao + gold waist sash) from standA composited cleanly onto the
//    approved kneeling lower body (dark charcoal leggings + pink apron/skirt +
//    velcro ice-white high-top sneakers) from crouchB — matching Chun-Li SSF2
//    where standing & crouching block share the identical upper-body guard!
// -----------------------------------------------------------------------------
const standSash = traceSashBand(standCut, 515, 610);
const crouchSash = traceSashBand(crouchLowerCut, 560, 665);
console.log('standSash:', {
  xMin: standSash.xMin,
  xMax: standSash.xMax,
  width: standSash.width,
  cx: Number(standSash.cx.toFixed(1)),
  topCenter: Number(standSash.topCenter.toFixed(1)),
  botCenter: Number(standSash.botCenter.toFixed(1)),
  angleDeg: Number(((Math.atan(standSash.slope) * 180) / Math.PI).toFixed(2)),
});
console.log('crouchSash:', {
  xMin: crouchSash.xMin,
  xMax: crouchSash.xMax,
  width: crouchSash.width,
  cx: Number(crouchSash.cx.toFixed(1)),
  topCenter: Number(crouchSash.topCenter.toFixed(1)),
  botCenter: Number(crouchSash.botCenter.toFixed(1)),
  angleDeg: Number(((Math.atan(crouchSash.slope) * 180) / Math.PI).toFixed(2)),
});

// Smoothly trace top outer dark-ink edge of crouchB's gold sash (with quadratic fit safety across any crease)
// so we keep crouchB's ENTIRE original gold sash, rear skirt, front apron, and front thigh 100% untouched.
const isDarkInk = (r, g, b, a) => a > 160 && r < 85 && g < 65 && b < 85;
const isPinkBodice = (r, g, b, a) => a > 160 && r > 120 && r > g + 35 && b > g + 5;
const isGoldPx = (r, g, b, a) =>
  a > 160 && r > 150 && g > 115 && b < 135 && r - b > 45 && g - b > 20;

// Find exact left/right X where standA's pink bodice meets the TOP of its gold sash
function findBodiceWaistEdge(canvas, sash) {
  const w = canvas.width;
  const d = canvas.getContext('2d').getImageData(0, 0, w, canvas.height).data;
  let bL = w,
    bR = 0;
  for (let x = sash.xMin - 20; x <= sash.xMax + 20; x++) {
    const sy =
      sash.topY[Math.max(sash.xMin, Math.min(sash.xMax, x))] > 0
        ? sash.topY[Math.max(sash.xMin, Math.min(sash.xMax, x))]
        : Math.round(sash.topCenter);
    for (let y = sy - 14; y <= sy - 4; y++) {
      const i = (y * w + x) * 4;
      if (isPinkBodice(d[i], d[i + 1], d[i + 2], d[i + 3])) {
        bL = Math.min(bL, x);
        bR = Math.max(bR, x);
      }
    }
  }
  return { bL, bR, bw: bR - bL + 1, bcx: (bL + bR) / 2 };
}

const standBodice = findBodiceWaistEdge(standCut, standSash);
const crouchBodice = findBodiceWaistEdge(crouchLowerCut, crouchSash);
console.log('bodice at sash top:', { standBodice, crouchBodice });

// Upper body canvas from standCut: keep everything above standSash's gold mid-band
// (plus extend pink bodice slightly down behind crouchB's sash by keeping inside the sash width only,
// erasing standA's left/right skirt flare below the sash top!).
const upperCanvas = createCanvas(standCut.width, standCut.height);
const uCtx = upperCanvas.getContext('2d');
uCtx.drawImage(standCut, 0, 0);
const uImg = uCtx.getImageData(0, 0, upperCanvas.width, upperCanvas.height);
const ud = uImg.data;
for (let x = 0; x < upperCanvas.width; x++) {
  const clampedX = Math.max(standSash.xMin, Math.min(standSash.xMax, x));
  const topEdge = standSash.topY[clampedX] > 0 ? standSash.topY[clampedX] : Math.round(standSash.topCenter);
  // Keep 16px tucked behind crouchB's gold sash ONLY inside the sash's own X span; clip skirts immediately outside
  const insideWaist = x >= standBodice.bL - 10 && x <= standBodice.bR + 10;
  const cutY = insideWaist ? topEdge + 16 : Math.min(520, topEdge - 4);
  for (let y = Math.max(500, cutY); y < upperCanvas.height; y++) {
    ud[(y * upperCanvas.width + x) * 4 + 3] = 0;
  }
}
uCtx.putImageData(uImg, 0, 0);

// Lower body canvas from crouchLowerCut: keep crouchB's ENTIRE gold sash + dark top ink outline +
// entire rear skirt + entire front apron + entire front charcoal thigh!
// Erase ONLY crouchB's upper torso, head, and crossed arms above the sash/thigh.
const lowerCanvas = createCanvas(crouchLowerCut.width, crouchLowerCut.height);
const lCtx = lowerCanvas.getContext('2d');
lCtx.drawImage(crouchLowerCut, 0, 0);
const lImg = lCtx.getImageData(0, 0, lowerCanvas.width, lowerCanvas.height);
const ld = lImg.data;
const lw = lowerCanvas.width;
const lh = lowerCanvas.height;

// Smoothly walk each column downwards from the top and erase until reaching crouchB's gold sash (with its top dark ink)
// or below y=595 on the right (where the front charcoal thigh begins cleanly below crouchB's far elbow at y<=545).
const isSashTopInk = (r, g, b, a) => a > 120 && r < 115 && g < 85 && b < 110;
const sashTopRaw = new Int32Array(lw).fill(-1);
for (let x = crouchSash.xMin - 4; x <= crouchSash.xMax + 4; x++) {
  // Only scan the actual upper sash band (y <= 608) so rear skirt gold trim at y>=620 is never mistaken for the sash!
  for (let y = 535; y <= 608; y++) {
    const i = (y * lw + x) * 4;
    if (isGoldPx(ld[i], ld[i + 1], ld[i + 2], ld[i + 3])) {
      let ty = y;
      while (ty > 525) {
        const pi = ((ty - 1) * lw + x) * 4;
        if (!isSashTopInk(ld[pi], ld[pi + 1], ld[pi + 2], ld[pi + 3])) break;
        ty--;
      }
      sashTopRaw[x] = ty;
      break;
    }
  }
}

for (let x = 0; x < lw; x++) {
  let eraseUntil;
  if (sashTopRaw[x] > 0) {
    // 5px box smooth across neighboring columns so the top ink edge has zero 1px stair-stepping
    let sum = 0, cnt = 0;
    for (let dx = -2; dx <= 2; dx++) {
      if (sashTopRaw[x + dx] > 0) { sum += sashTopRaw[x + dx]; cnt++; }
    }
    eraseUntil = Math.floor(sum / cnt);
  } else if (x < crouchSash.xMin) {
    // Left of sash: rear pink skirt starts around y=590; erase crouchB's upper arm/head/ribbons well above it
    eraseUntil = 575;
  } else {
    // Right of sash: crouchB's front thigh top ink outline starts around y=625..635;
    // crouchB's crossed far elbow ends by y=550 — cleanly separated by pure transparent gap!
    eraseUntil = 595;
  }
  for (let y = 0; y < Math.min(lh, eraseUntil); y++) {
    ld[(y * lw + x) * 4 + 3] = 0;
  }
}
lCtx.putImageData(lImg, 0, 0);

// Fit top-of-sash slopes for precise bodice-to-sash angular alignment
function topSlope(sash) {
  let sx = 0,
    sy = 0,
    sxx = 0,
    sxy = 0,
    n = 0;
  for (let x = sash.xMin + 12; x <= sash.xMax - 12; x++) {
    if (sash.topY[x] < 0) continue;
    sx += x;
    sy += sash.topY[x];
    sxx += x * x;
    sxy += x * sash.topY[x];
    n++;
  }
  return (n * sxy - sx * sy) / (n * sxx - sx * sx);
}

const standTopSlope = topSlope(standSash);
const crouchTopSlope = topSlope(crouchSash);

// Composite onto a generous high-res canvas:
//   Layer 1 (bottom): standA upper body (bodice tucked into crouchB's sash)
//   Layer 2 (top):    crouchB untouched gold sash + skirts + kneeling legs + sneakers
const compW = crouchLowerCut.width;
const compH = crouchLowerCut.height + 120;
const compOffY = 80;
const comp = createCanvas(compW, compH);
const cpCtx = comp.getContext('2d');
cpCtx.imageSmoothingQuality = 'high';

const upperScale = (crouchBodice.bw + 2) / standBodice.bw;
const angleDiff = Math.atan(crouchTopSlope) - Math.atan(standTopSlope);

cpCtx.save();
cpCtx.translate(crouchBodice.bcx, compOffY + crouchSash.topCenter + 2);
cpCtx.rotate(angleDiff);
cpCtx.scale(upperScale, upperScale);
cpCtx.drawImage(upperCanvas, -standBodice.bcx, -standSash.topCenter);
cpCtx.restore();

// Draw untouched crouchB gold sash + skirts + kneeling legs cleanly ON TOP
cpCtx.drawImage(lowerCanvas, 0, compOffY);

const compBounds = getOpaqueBounds(comp);
console.log('Composite blockCrouch raw bounds:', {
  ...compBounds,
  upperScale: Number(upperScale.toFixed(4)),
  angleDiffDeg: Number(((angleDiff * 180) / Math.PI).toFixed(2)),
});

// Save zoomed waist seam check + blockStand upper guard zoom for visual inspection
const seam = createCanvas(920, 380);
const smCtx = seam.getContext('2d');
smCtx.fillStyle = '#182831';
smCtx.fillRect(0, 0, 920, 380);
smCtx.drawImage(
  comp,
  Math.round(crouchSash.cx - 170),
  Math.round(compOffY + crouchSash.topCenter - 110),
  340,
  280,
  0,
  0,
  460,
  380
);
smCtx.drawImage(
  standCut,
  230,
  120,
  440,
  365,
  460,
  0,
  460,
  380
);
smCtx.fillStyle = '#e2e8f0';
smCtx.font = 'bold 14px sans-serif';
smCtx.fillText('blockCrouch waist seam (zoom)', 12, 22);
smCtx.fillText('blockStand upper guard (zoom)', 472, 22);
await writeFile('output/lorena_block_crouch_seam.png', seam.toBuffer('image/png'));

// Pack Crouching Block (block-crouch.png) — single 384 x 400 cell at 2x
// Chun-Li crouching block is 59px tall vs crouch[1] 58px -> 59/58 * 226 = 230px.
// Using 236px matches crouch[0] (226px) + Chun-Li 59/58 ratio & aligns hair-bun span closely to crouchIdle (~67 vs 70px).
const crouchTargetH = 236;
const crouchScale = crouchTargetH / compBounds.h;
const crouchSheet = createCanvas(cellW, cellH);
const csCtx = crouchSheet.getContext('2d');
csCtx.imageSmoothingQuality = 'high';

const crouchMidX = (compBounds.left + compBounds.right) / 2;
const crouchDx = Math.round(pivotX - crouchMidX * crouchScale);
const crouchDy = Math.round(floorY - compBounds.bottom * crouchScale);
csCtx.drawImage(
  comp,
  0,
  0,
  compW,
  compH,
  crouchDx,
  crouchDy,
  Math.round(compW * crouchScale),
  Math.round(compH * crouchScale)
);
const packedCrouchBounds = getOpaqueBounds(crouchSheet);
console.log('Packed blockCrouch bounds:', {
  ...packedCrouchBounds,
  scale: Number(crouchScale.toFixed(4)),
});

// Measure hair-bun span in both packed sprites for consistency verification
function measureBunSpan(canvas, y0, y1) {
  const w = canvas.width;
  const d = canvas.getContext('2d').getImageData(0, 0, w, canvas.height).data;
  let l = w,
    r = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = 0; x < w; x++) {
      if (d[(y * w + x) * 4 + 3] >= 32) {
        l = Math.min(l, x);
        r = Math.max(r, x);
      }
    }
  }
  return r - l + 1;
}
console.log(
  'Packed bun spans (2x px): stand =',
  measureBunSpan(standSheet, packedStandBounds.top, packedStandBounds.top + 48),
  'crouch =',
  measureBunSpan(crouchSheet, packedCrouchBounds.top, packedCrouchBounds.top + 38)
);

await mkdir('public/assets/animations/lorena', { recursive: true });
await writeFile('public/assets/animations/lorena/block-stand.png', standSheet.toBuffer('image/png'));
await writeFile(
  'public/assets/animations/lorena/block-crouch.png',
  crouchSheet.toBuffer('image/png')
);

// Export dark-background inspection strip:
// idle[0] | blockStand[0] | blockStand mirrored | crouch[0] | blockCrouch[0] | blockCrouch mirrored
const idleImg = await loadImage('public/assets/animations/lorena/idle.png');
const crouchIdleImg = await loadImage('public/assets/animations/lorena/crouch.png');
const check = createCanvas(cellW * 6, cellH);
const kctx = check.getContext('2d');
kctx.fillStyle = '#182831';
kctx.fillRect(0, 0, check.width, check.height);

kctx.drawImage(idleImg, 0, 0, cellW, cellH, 0, 0, cellW, cellH);
kctx.drawImage(standSheet, cellW, 0);
kctx.save();
kctx.translate(cellW * 3, 0);
kctx.scale(-1, 1);
kctx.drawImage(standSheet, 0, 0);
kctx.restore();

kctx.drawImage(crouchIdleImg, 0, 0, cellW, cellH, cellW * 3, 0, cellW, cellH);
kctx.drawImage(crouchSheet, cellW * 4, 0);
kctx.save();
kctx.translate(cellW * 6, 0);
kctx.scale(-1, 1);
kctx.drawImage(crouchSheet, 0, 0);
kctx.restore();

// Floor guide
kctx.strokeStyle = '#74b5be';
kctx.lineWidth = 2;
kctx.beginPath();
kctx.moveTo(0, floorY);
kctx.lineTo(check.width, floorY);
kctx.stroke();

// Standing & crouching head top guides
kctx.strokeStyle = 'rgba(251, 191, 36, 0.45)';
kctx.lineWidth = 1;
kctx.beginPath();
kctx.moveTo(0, 50);
kctx.lineTo(cellW * 3, 50);
kctx.moveTo(cellW * 3, 148);
kctx.lineTo(cellW * 6, 148);
kctx.stroke();

// Center pivot lines
kctx.strokeStyle = 'rgba(244, 114, 182, 0.35)';
for (let i = 0; i < 6; i++) {
  kctx.beginPath();
  kctx.moveTo(i * cellW + pivotX, 0);
  kctx.lineTo(i * cellW + pivotX, cellH);
  kctx.stroke();
}

kctx.fillStyle = '#e2e8f0';
kctx.font = 'bold 14px sans-serif';
kctx.fillText('idle[0] (h=325)', 12, 22);
kctx.fillText(`blockStand[0] (h=${packedStandBounds.h})`, cellW + 12, 22);
kctx.fillText('blockStand mirrored (-1)', cellW * 2 + 12, 22);
kctx.fillText('crouchIdle[0] (h=226)', cellW * 3 + 12, 22);
kctx.fillText(`blockCrouch[0] (h=${packedCrouchBounds.h})`, cellW * 4 + 12, 22);
kctx.fillText('blockCrouch mirrored (-1)', cellW * 5 + 12, 22);

await writeFile('output/lorena_blocking_zoom.png', check.toBuffer('image/png'));
console.log('Saved block-stand.png, block-crouch.png, lorena_blocking_zoom.png, lorena_block_crouch_seam.png');
