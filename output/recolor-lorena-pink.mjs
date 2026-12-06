import { createCanvas, loadImage } from '@napi-rs/canvas';
import { writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

function rgbToHsl(r, g, b) {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
  }
  return [h, s, l];
}

function hslToRgb(h, s, l) {
  h = (((h % 360) + 360) % 360) / 360;
  if (s === 0) {
    const v = Math.round(l * 255);
    return [v, v, v];
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = (t) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return [Math.round(f(h + 1 / 3) * 255), Math.round(f(h) * 255), Math.round(f(h - 1 / 3) * 255)];
}

function smoothstep(a, b, x) {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/**
 * Shifts saturated royal-blue qipao & hair-ribbon pixels to vibrant rose-pink
 * while leaving ice-white sneaker shadows, dark plum ink, skin, hair, and gold intact.
 */
export function recolorBlueToPink(imgData, maxL = 0.72) {
  const d = imgData.data;
  let changed = 0;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 8) continue;
    const r = d[i];
    const g = d[i + 1];
    const b = d[i + 2];
    const chroma = Math.max(r, g, b) - Math.min(r, g, b);
    if (chroma < 10) continue;
    const [h, s, l] = rgbToHsl(r, g, b);
    if (h < 196 || h > 262) continue;

    const wHue = smoothstep(196, 212, h) * (1 - smoothstep(242, 262, h));
    const wSat = smoothstep(0.2, 0.34, s);
    const wChroma = smoothstep(12, 26, chroma);
    const wLight = 1 - smoothstep(maxL - 0.1, maxL, l);
    const w = wHue * wSat * wChroma * wLight;
    if (w <= 0.01) continue;

    const nh = 335 + (h - 222) * 0.25;
    const ns = Math.min(0.9, s);
    const nl = Math.min(0.88, l + 0.11 * Math.sin(Math.PI * l));
    const [pr, pg, pb] = hslToRgb(nh, ns, nl);

    d[i] = Math.round(r * (1 - w) + pr * w);
    d[i + 1] = Math.round(g * (1 - w) + pg * w);
    d[i + 2] = Math.round(b * (1 - w) + pb * w);
    changed++;
  }
  return changed;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const targets = [
    ['public/assets/parts/lorena_torso.png', 0.85],
    ['public/assets/heads/lorena_heads.png', 0.85],
    ['public/assets/aistudio/portrait_dd955a5a.png', 0.7],
  ];
  for (const [file, maxL] of targets) {
    const img = await loadImage(file);
    const c = createCanvas(img.width, img.height);
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const id = ctx.getImageData(0, 0, img.width, img.height);
    const count = recolorBlueToPink(id, maxL);
    ctx.putImageData(id, 0, 0);
    await writeFile(file, c.toBuffer('image/png'));
    console.log(`Recolored ${file}: ${count} pixels updated`);
  }
}
