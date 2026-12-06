import { createCanvas, Image, loadImage, type Canvas } from '@napi-rs/canvas';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';

const root = process.cwd();
function AssetImage() {
  const image = new Image();
  const src = Object.getOwnPropertyDescriptor(Image.prototype, 'src')!;
  Object.defineProperty(image, 'src', {
    get: () => src.get!.call(image),
    set: (value: string | Buffer) => src.set!.call(image,
      typeof value === 'string' && value.startsWith('/assets/')
        ? path.join(root, 'public', value) : value),
  });
  return image;
}
Object.assign(globalThis, {
  Image: AssetImage,
  document: { createElement: (tag: string) => {
    assert.equal(tag, 'canvas');
    return createCanvas(1, 1);
  } },
});
const { spriteRegistry } = await import('../src/game/sprites/spriteRegistry');
const { renderCharacterInspectorFrame } = await import('../src/game/sprites/characterArtist');
const { animationFor } = await import('../src/game/sprites/spriteMetadata');
const { CHARACTERS } = await import('../src/game/characters');
const { soyNormal } = await import('../src/game/soyMoves');
const { VISUAL_HITBOX_SCALE } = await import('../src/game/engine/constants');
await spriteRegistry.ensureInitialized();
await mkdir('output', { recursive: true });

const id = 'ryu_close_a2H';
const meta = animationFor('soy', id);
const w = meta.frameWidth * 2, h = meta.frameHeight * 2;
const px = meta.footPivotX * 2, py = meta.footPivotY * 2;
const source = await loadImage('public/assets/animations/soy/close-heavy-kick.png');
assert.equal(source.width, w * 3); assert.equal(source.height, h);
const bytes = (c: Canvas) => Buffer.from(c.getContext('2d').getImageData(0, 0, w, h).data);
const frames: Canvas[] = [];
const bounds = [];
for (let i = 0; i < 3; i++) {
  const expected = createCanvas(w, h), game = createCanvas(w, h), inspector = createCanvas(w, h);
  expected.getContext('2d').drawImage(source, i * w, 0, w, h, 0, 0, w, h);
  spriteRegistry.drawSpriteFrame(game.getContext('2d') as unknown as CanvasRenderingContext2D,
    'soy', id, i, px, py, 1, 2);
  renderCharacterInspectorFrame(inspector as unknown as HTMLCanvasElement, 'soy', id, i, false, 2);
  assert(bytes(expected).equals(bytes(game)), `Game frame ${i} differs from painted atlas`);
  assert(bytes(expected).equals(bytes(inspector)), `Inspector frame ${i} differs from painted atlas`);
  const flipped = createCanvas(w, h), ref = createCanvas(w, h), rc = ref.getContext('2d');
  rc.translate(w, 0); rc.scale(-1, 1); rc.drawImage(expected, 0, 0);
  spriteRegistry.drawSpriteFrame(flipped.getContext('2d') as unknown as CanvasRenderingContext2D,
    'soy', id, i, w - px, py, -1, 2);
  assert(bytes(flipped).equals(bytes(ref)), `Mirrored frame ${i} differs`);
  const p = bytes(game);
  let left = w, top = h, right = 0, bottom = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (p[(y * w + x) * 4 + 3] < 32) continue;
    left = Math.min(left, x); right = Math.max(right, x);
    top = Math.min(top, y); bottom = Math.max(bottom, y);
  }
  assert(left > 0 && top > 0 && right < w - 1 && bottom < h - 1, `Clipped frame ${i}`);
  bounds.push({ frame: i, left, top, right, bottom });
  frames.push(game);
  await writeFile(`output/close-heavy-kick-baked-${i}.png`, game.toBuffer('image/png'));
  await writeFile(`output/close-heavy-kick-left-${i}.png`, flipped.toBuffer('image/png'));
}
const approved = await loadImage('public/assets/animations/soy/close-light-kick.png');
const chamber = createCanvas(w, h);
chamber.getContext('2d').drawImage(approved, 416, 0, 416, 432, 0, 56, 416, 432);
assert(bytes(frames[2]).equals(bytes(chamber)), 'Approved recovery chamber changed');
assert(Math.max(...bounds.map(b => b.bottom)) - Math.min(...bounds.map(b => b.bottom)) <= 1,
  'Support floor drifts between drawings');

const hit = soyNormal(CHARACTERS.soy, 'a2H', 'close').hitbox;
const scale = VISUAL_HITBOX_SCALE * 2 / CHARACTERS.soy.spriteScale;
const box = { x: px + hit.x * scale, y: py + hit.y * scale, w: hit.w * scale, h: hit.h * scale };
// The painted striking shoe is inside the real collision box at gameplay scale.
const contact = bytes(frames[1]);
for (const [x, y] of [[476,120], [484,160], [393,202]]) {
  assert(contact[(y * w + x) * 4 + 3] > 200, 'Probe must touch the painted leg or shoe');
  assert(x >= box.x && x <= box.x + box.w && y >= box.y && y <= box.y + box.h);
}
const overlay = createCanvas(w, h), oc = overlay.getContext('2d');
oc.fillStyle = '#e1e4e8'; oc.fillRect(0, 0, w, h); oc.drawImage(frames[1], 0, 0);
oc.strokeStyle = '#d12626'; oc.lineWidth = 2; oc.strokeRect(box.x, box.y, box.w, box.h);
await writeFile('output/close-heavy-kick-hitbox.png', overlay.toBuffer('image/png'));
await writeFile('output/close-heavy-kick-review.json', JSON.stringify({
  atlasMatchesGameplayAndInspector: true, mirrored: true, noClipping: true,
  approvedChamberPreserved: true, stableFloor: true, contactBox: box, bounds,
}, null, 2) + '\n');
console.log('All three Close Heavy Kick frames match the atlas in gameplay and inspector; both facings, chamber reuse, floor, clipping and shoe hitbox verified.');
console.log(bounds);
