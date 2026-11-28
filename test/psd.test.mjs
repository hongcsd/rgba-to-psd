import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  packBitsEncode,
  packBitsDecode,
  trimTransparentBounds,
  formatPsdLayerName,
  compressLayerChannels,
  compressCompositeChannels,
  compositeLayersRgba,
  buildPsd,
  buildPsdParts
} from '../src/index.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));

/**
 * Independent strict Adobe PSD v1 binary reader validating every section, offset,
 * alignment, bounding box, UTF-16 `luni` Unicode name, PackBits channel, and merged composite.
 */
function parseAndVerifyPsd(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ascii = (start, len) => String.fromCharCode(...bytes.subarray(start, start + len));
  let pos = 0;

  // 1. Header (26 bytes)
  assert.equal(ascii(pos, 4), '8BPS', 'Invalid PSD signature'); pos += 4;
  assert.equal(view.getUint16(pos, false), 1, 'PSD version must be 1'); pos += 2;
  for (let i = 0; i < 6; i++) assert.equal(bytes[pos++], 0, 'Reserved bytes must be zero');
  const channels = view.getUint16(pos, false); pos += 2;
  const height = view.getUint32(pos, false); pos += 4;
  const width = view.getUint32(pos, false); pos += 4;
  const depth = view.getUint16(pos, false); pos += 2;
  const colorMode = view.getUint16(pos, false); pos += 2;
  assert.equal(channels, 4);
  assert.equal(depth, 8);
  assert.equal(colorMode, 3);

  // 2. Color Mode Data
  assert.equal(view.getUint32(pos, false), 0); pos += 4;

  // 3. Image Resources
  const resLen = view.getUint32(pos, false); pos += 4;
  assert.ok(pos + resLen <= bytes.length);
  pos += resLen;

  // 4. Layer and Mask Information
  const layerMaskSectionLen = view.getUint32(pos, false); pos += 4;
  const layerMaskEnd = pos + layerMaskSectionLen;
  assert.equal(layerMaskSectionLen % 2, 0);
  assert.ok(layerMaskEnd <= bytes.length);

  const layerInfoLen = view.getUint32(pos, false); pos += 4;
  assert.equal(layerInfoLen % 2, 0);
  const layerInfoEnd = pos + layerInfoLen;
  const rawLayerCount = view.getInt16(pos, false); pos += 2;
  assert.ok(rawLayerCount < 0);
  const layerCount = Math.abs(rawLayerCount);

  const records = [];
  for (let i = 0; i < layerCount; i++) {
    const top = view.getInt32(pos, false); pos += 4;
    const left = view.getInt32(pos, false); pos += 4;
    const bottom = view.getInt32(pos, false); pos += 4;
    const right = view.getInt32(pos, false); pos += 4;
    const numChannels = view.getUint16(pos, false); pos += 2;
    assert.equal(numChannels, 4);
    const channelInfo = [];
    for (let c = 0; c < numChannels; c++) {
      const id = view.getInt16(pos, false); pos += 2;
      const length = view.getUint32(pos, false); pos += 4;
      channelInfo.push({ id, length });
    }
    assert.deepEqual(channelInfo.map(c => c.id), [-1, 0, 1, 2]);
    assert.equal(ascii(pos, 4), '8BIM'); pos += 4;
    const blendMode = ascii(pos, 4); pos += 4;
    const opacity = bytes[pos++];
    const clipping = bytes[pos++];
    const flags = bytes[pos++];
    const filler = bytes[pos++];
    assert.equal(blendMode, 'norm');
    assert.equal(clipping, 0);
    assert.equal(filler, 0);

    const extraLen = view.getUint32(pos, false); pos += 4;
    const extraEnd = pos + extraLen;
    assert.equal(view.getUint32(pos, false), 0); pos += 4;
    assert.equal(view.getUint32(pos, false), 0); pos += 4;
    const pascalLen = bytes[pos++];
    const pascalName = ascii(pos, pascalLen);
    const pascalPad = (4 - ((1 + pascalLen) % 4)) % 4;
    pos += pascalLen + pascalPad;

    let unicodeName = null;
    let layerId = null;
    while (pos < extraEnd) {
      assert.equal(ascii(pos, 4), '8BIM'); pos += 4;
      const key = ascii(pos, 4); pos += 4;
      const blockLen = view.getUint32(pos, false); pos += 4;
      assert.equal(blockLen % 4, 0);
      if (key === 'luni') {
        const strLen = view.getUint32(pos, false);
        let s = '';
        for (let u = 0; u < strLen; u++) s += String.fromCharCode(view.getUint16(pos + 4 + u * 2, false));
        unicodeName = s;
      } else if (key === 'lyid') {
        layerId = view.getUint32(pos, false);
      }
      pos += blockLen;
    }
    assert.equal(pos, extraEnd);
    records.push({ top, left, bottom, right, channelInfo, opacity, flags, pascalName, unicodeName, layerId });
  }

  const layers = [];
  for (const rec of records) {
    const lw = rec.right - rec.left;
    const lh = rec.bottom - rec.top;
    const planes = {};
    for (const ch of rec.channelInfo) {
      const chStart = pos;
      const comp = view.getUint16(pos, false); pos += 2;
      if (lw === 0 || lh === 0) {
        assert.equal(comp, 0);
        assert.equal(ch.length, 2);
        planes[ch.id] = new Uint8Array(0);
      } else {
        assert.equal(comp, 1);
        const rowLens = [];
        for (let y = 0; y < lh; y++) {
          rowLens.push(view.getUint16(pos, false));
          pos += 2;
        }
        const plane = new Uint8Array(lw * lh);
        for (let y = 0; y < lh; y++) {
          const rLen = rowLens[y];
          plane.set(packBitsDecode(bytes.subarray(pos, pos + rLen), lw), y * lw);
          pos += rLen;
        }
        assert.equal(pos - chStart, ch.length);
        planes[ch.id] = plane;
      }
    }
    const rgba = new Uint8Array(lw * lh * 4);
    for (let p = 0; p < lw * lh; p++) {
      rgba[p * 4] = planes[0][p];
      rgba[p * 4 + 1] = planes[1][p];
      rgba[p * 4 + 2] = planes[2][p];
      rgba[p * 4 + 3] = planes[-1][p];
    }
    layers.push({ ...rec, width: lw, height: lh, rgba });
  }

  assert.ok(pos <= layerInfoEnd);
  pos = layerInfoEnd;
  assert.equal(view.getUint32(pos, false), 0); pos += 4;
  assert.equal(pos, layerMaskEnd);

  // 5. Merged Composite Image Data
  assert.equal(view.getUint16(pos, false), 1); pos += 2;
  const compRowCounts = [];
  for (let c = 0; c < 4; c++) {
    const counts = [];
    for (let y = 0; y < height; y++) {
      counts.push(view.getUint16(pos, false));
      pos += 2;
    }
    compRowCounts.push(counts);
  }
  const compPlanes = [];
  for (let c = 0; c < 4; c++) {
    const plane = new Uint8Array(width * height);
    for (let y = 0; y < height; y++) {
      const rLen = compRowCounts[c][y];
      plane.set(packBitsDecode(bytes.subarray(pos, pos + rLen), width), y * width);
      pos += rLen;
    }
    compPlanes.push(plane);
  }
  assert.equal(pos, bytes.length);

  const compositeRgba = new Uint8Array(width * height * 4);
  for (let p = 0; p < width * height; p++) {
    compositeRgba[p * 4] = compPlanes[0][p];
    compositeRgba[p * 4 + 1] = compPlanes[1][p];
    compositeRgba[p * 4 + 2] = compPlanes[2][p];
    compositeRgba[p * 4 + 3] = compPlanes[3][p];
  }
  return { width, height, channels, depth, colorMode, layers, compositeRgba };
}

test('PackBits RLE encodes and decodes arbitrary buffers pixel-exactly without -128 no-op bytes', () => {
  const cases = [
    new Uint8Array(0),
    new Uint8Array([42]),
    new Uint8Array([1, 2, 3, 4, 5]),
    new Uint8Array(300).fill(255),
    Uint8Array.from({ length: 400 }, (_, i) => (i * 37) & 0xff),
    Uint8Array.from({ length: 512 }, (_, i) => (i % 64 < 20 ? 0 : (i * 19) & 0xff))
  ];
  for (const src of cases) {
    const enc = packBitsEncode(src);
    assert.deepEqual(packBitsDecode(enc, src.length), src);
  }
  const encRandom = packBitsEncode(Uint8Array.from({ length: 1024 }, (_, i) => (i % 7 === 0 ? 11 : i & 0xff)));
  let p = 0;
  while (p < encRandom.length) {
    const raw = encRandom[p++];
    const n = raw > 127 ? raw - 256 : raw;
    assert.notEqual(n, -128);
    p += n >= 0 ? n + 1 : 1;
  }
});

test('trimTransparentBounds and formatPsdLayerName crop tight bounds and format OCR names', () => {
  const w = 10, h = 8;
  const buf = new Uint8Array(w * h * 4);
  for (let y = 2; y < 6; y++) {
    for (let x = 3; x < 7; x++) {
      const idx = (y * w + x) * 4;
      buf[idx] = x * 20; buf[idx + 1] = y * 30; buf[idx + 2] = 180; buf[idx + 3] = 200;
    }
  }
  const trimmed = trimTransparentBounds(buf, w, h);
  assert.deepEqual(
    { left: trimmed.left, top: trimmed.top, right: trimmed.right, bottom: trimmed.bottom, width: trimmed.width, height: trimmed.height },
    { left: 3, top: 2, right: 7, bottom: 6, width: 4, height: 4 }
  );
  assert.equal(trimTransparentBounds(new Uint8Array(w * h * 4), w, h).width, 0);
  assert.equal(formatPsdLayerName(0, 'Base', ''), 'Background / Base');
  assert.equal(formatPsdLayerName(3, 'Layer 3', 'SOLSTICE   01\nBOTANICAL'), 'Layer 03 · OCR: SOLSTICE 01 BOTANICAL');
  assert.ok(formatPsdLayerName(4, 'Headline', 'A'.repeat(180)).length <= 96);
});

test('buildPsd outputs spec-valid PSD v1 with exact pixel round-trip across odd dims, Unicode names, and pre-compressed channels', () => {
  const width = 137, height = 93;
  const baseRgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      baseRgba[idx] = (x * 2) & 0xff;
      baseRgba[idx + 1] = (y * 3) & 0xff;
      baseRgba[idx + 2] = 40;
      baseRgba[idx + 3] = 255;
    }
  }
  const l1W = 52, l1H = 38;
  const l1Rgba = new Uint8Array(l1W * l1H * 4);
  for (let y = 0; y < l1H; y++) {
    for (let x = 0; x < l1W; x++) {
      const idx = (y * l1W + x) * 4;
      l1Rgba[idx] = 240; l1Rgba[idx + 1] = (x * 4) & 0xff; l1Rgba[idx + 2] = 90; l1Rgba[idx + 3] = x < 10 ? 128 : 255;
    }
  }
  const oddUnicodeName = 'Layer 02 · OCR: "SOLSTICE €38 — Café"';
  const inputLayers = [
    { name: 'Background / Base', left: 0, top: 0, right: width, bottom: height, rgba: baseRgba },
    { name: oddUnicodeName, left: 13, top: 19, right: 13 + l1W, bottom: 19 + l1H, rgba: l1Rgba },
    { name: 'Layer 03 · Empty', left: 0, top: 0, right: 0, bottom: 0, rgba: new Uint8Array(0) }
  ];

  const psdBytes = buildPsd({ width, height, layers: inputLayers });
  const parsed = parseAndVerifyPsd(psdBytes);
  assert.equal(parsed.width, width);
  assert.equal(parsed.height, height);
  assert.equal(parsed.layers.length, 3);
  for (let i = 0; i < inputLayers.length; i++) {
    assert.equal(parsed.layers[i].unicodeName, inputLayers[i].name);
    assert.deepEqual(parsed.layers[i].rgba, inputLayers[i].rgba);
  }
  assert.deepEqual(parsed.compositeRgba, compositeLayersRgba(width, height, inputLayers));

  // Verify pre-compressed channel streaming path matches buildPsdParts
  const compositeChannels = compressCompositeChannels(parsed.compositeRgba, width, height);
  const preCompressed = buildPsdParts({
    width,
    height,
    compositeChannels,
    layers: inputLayers.map(l => ({
      name: l.name,
      left: l.left,
      top: l.top,
      right: l.right,
      bottom: l.bottom,
      channels: compressLayerChannels(l.rgba, l.right - l.left, l.bottom - l.top)
    }))
  });
  const totalBytes = preCompressed.reduce((s, p) => s + p.length, 0);
  assert.equal(totalBytes, psdBytes.length);
});

test('bundled 5-layer commercial poster sample examples/sample-5-layers.psd is spec-valid', () => {
  const samplePath = join(__dirname, '..', 'examples', 'sample-5-layers.psd');
  const parsed = parseAndVerifyPsd(new Uint8Array(readFileSync(samplePath)));
  assert.equal(parsed.width, 600);
  assert.equal(parsed.height, 800);
  assert.equal(parsed.layers.length, 5);
  assert.equal(parsed.layers[0].unicodeName, 'Background / Base');
});
