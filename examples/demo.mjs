import { writeFileSync } from 'node:fs';
import { buildPsd, trimTransparentBounds } from '../src/index.mjs';

const width = 400;
const height = 300;

// Layer 0: solid dark slate background
const bg = new Uint8Array(width * height * 4);
for (let p = 0; p < width * height; p++) {
  bg[p * 4] = 24;
  bg[p * 4 + 1] = 32;
  bg[p * 4 + 2] = 48;
  bg[p * 4 + 3] = 255;
}

// Layer 1: translucent amber rectangle positioned inside full canvas, then tightly trimmed
const rawAccent = new Uint8Array(width * height * 4);
for (let y = 80; y < 220; y++) {
  for (let x = 100; x < 300; x++) {
    const idx = (y * width + x) * 4;
    rawAccent[idx] = 232;
    rawAccent[idx + 1] = 164;
    rawAccent[idx + 2] = 68;
    rawAccent[idx + 3] = 220;
  }
}
const accent = trimTransparentBounds(rawAccent, width, height);

const psd = buildPsd({
  width,
  height,
  layers: [
    { name: 'Background / Base', left: 0, top: 0, right: width, bottom: height, rgba: bg },
    { name: 'Layer 01 · Accent Card', left: accent.left, top: accent.top, right: accent.right, bottom: accent.bottom, rgba: accent.rgba }
  ]
});

writeFileSync('demo-output.psd', psd);
console.log(`Wrote demo-output.psd (${psd.byteLength} bytes, 2 layers)`);
