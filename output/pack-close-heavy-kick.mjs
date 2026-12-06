import { createCanvas, loadImage } from '@napi-rs/canvas';
import { writeFile } from 'node:fs/promises';

const source = await loadImage(process.argv[2]);
const previous = await loadImage('public/assets/animations/soy/close-light-kick.png');
const clean = createCanvas(source.width, source.height);
const ctx = clean.getContext('2d');
ctx.drawImage(source, 0, 0);
const pixels = ctx.getImageData(0, 0, clean.width, clean.height);
for (let i = 3; i < pixels.data.length; i += 4) {
  if (pixels.data[i] < 20) pixels.data[i] = 0;
}
ctx.putImageData(pixels, 0, 0);
const w = 504, h = 488, scale = 0.463;
const atlas = createCanvas(w * 3, h);
const draw = atlas.getContext('2d');
draw.imageSmoothingQuality = 'high';
for (const [index, plantedBall] of [388, 861].entries()) {
  const left = index * 768;
  draw.drawImage(clean, left, 0, 768, 1024,
    index * w + 249 - (plantedBall - left) * scale, 462 - 997 * scale,
    768 * scale, 1024 * scale);
}
draw.drawImage(previous, 416, 0, 416, 432, 2 * w, 56, 416, 432);
await writeFile('public/assets/animations/soy/close-heavy-kick.png', atlas.toBuffer('image/png'));
