// Isomorphic pure-JS Adobe Photoshop (.PSD v1) binary packer with PackBits RLE compression.
// Runs in both modern browsers (sequential per-layer canvas decoding to bound peak RAM) and Node.js.

const TEXT_ENCODER = new TextEncoder();

/**
 * PackBits RLE encoder (Adobe PSD Compression = 1).
 * Never emits the -128 (0x80) no-op control byte.
 */
export function packBitsEncode(src) {
 if (!src || src.length === 0) return new Uint8Array(0);
 const out = [];
 const literals = [];
 const flushLiterals = () => {
  let offset = 0;
  while (offset < literals.length) {
   const count = Math.min(128, literals.length - offset);
   out.push(count - 1);
   for (let i = 0; i < count; i++) out.push(literals[offset + i]);
   offset += count;
  }
  literals.length = 0;
 };

 let i = 0;
 const len = src.length;
 while (i < len) {
  let run = 1;
  const val = src[i];
  while (i + run < len && run < 128 && src[i + run] === val) run++;
  // Break an active literal block only for runs >= 3; if no literal block is active, >= 2 saves bytes.
  const threshold = literals.length > 0 ? 3 : 2;
  if (run >= threshold) {
   flushLiterals();
   out.push((257 - run) & 0xff, val);
   i += run;
  } else {
   literals.push(val);
   i += 1;
   if (literals.length === 128) flushLiterals();
  }
 }
 flushLiterals();
 return new Uint8Array(out);
}

/**
 * PackBits RLE decoder (for verification & unit tests).
 */
export function packBitsDecode(src, expectedLength) {
 const out = new Uint8Array(expectedLength);
 let inPos = 0;
 let outPos = 0;
 while (outPos < expectedLength) {
  if (inPos >= src.length) throw new Error('PackBits stream truncated');
  const raw = src[inPos++];
  const n = raw > 127 ? raw - 256 : raw;
  if (n >= 0) {
   const count = n + 1;
   if (inPos + count > src.length || outPos + count > expectedLength) {
    throw new Error('PackBits literal overflow');
   }
   for (let j = 0; j < count; j++) out[outPos++] = src[inPos++];
  } else if (n !== -128) {
   const count = 1 - n;
   if (inPos >= src.length || outPos + count > expectedLength) {
    throw new Error('PackBits repeat overflow');
   }
   const val = src[inPos++];
   for (let j = 0; j < count; j++) out[outPos++] = val;
  }
 }
 if (inPos !== src.length) throw new Error('PackBits trailing bytes');
 return out;
}

/**
 * Crops an RGBA pixel buffer to the tightest bounding rectangle with alpha > 0.
 */
export function trimTransparentBounds(rgba, width, height) {
 let minX = width;
 let minY = height;
 let maxX = -1;
 let maxY = -1;
 for (let y = 0; y < height; y++) {
  const rowStart = y * width * 4;
  for (let x = 0; x < width; x++) {
   if (rgba[rowStart + x * 4 + 3] > 0) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
   }
  }
 }
 if (maxX < minX || maxY < minY) {
  return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, rgba: new Uint8Array(0) };
 }
 const tw = maxX - minX + 1;
 const th = maxY - minY + 1;
 if (minX === 0 && minY === 0 && tw === width && th === height) {
  const exact = rgba instanceof Uint8Array && !(rgba instanceof Uint8ClampedArray) ? rgba : new Uint8Array(rgba);
  return { left: 0, top: 0, right: width, bottom: height, width, height, rgba: exact };
 }
 const cropped = new Uint8Array(tw * th * 4);
 const srcRowBytes = tw * 4;
 for (let y = 0; y < th; y++) {
  const srcStart = ((minY + y) * width + minX) * 4;
  cropped.set(rgba.subarray(srcStart, srcStart + srcRowBytes), y * srcRowBytes);
 }
 return { left: minX, top: minY, right: maxX + 1, bottom: maxY + 1, width: tw, height: th, rgba: cropped };
}

/**
 * Formats a clean, safely truncated PSD layer name combining layer index and OCR text summary.
 */
export function formatPsdLayerName(index, rawName = '', ocrText = '') {
 if (index === 0) return 'Background / Base';
 const prefix = `Layer ${String(index).padStart(2, '0')}`;
 const cleanOcr = String(ocrText || '').replace(/\s+/g, ' ').trim();
 const cleanRaw = String(rawName || '').replace(/\s+/g, ' ').trim();
 const isGeneric = !cleanRaw || /^layer[\s_-]*\d+(?:\.png)?$/i.test(cleanRaw);
 let label = prefix;
 if (cleanOcr && !isGeneric) label = `${prefix} · ${cleanRaw} · OCR: ${cleanOcr}`;
 else if (cleanOcr) label = `${prefix} · OCR: ${cleanOcr}`;
 else if (!isGeneric) label = `${prefix} · ${cleanRaw}`;
 return label.length > 96 ? `${label.slice(0, 93).trimEnd()}...` : label;
}

function encodeChannelPlane(rgba, width, height, offset) {
 if (width <= 0 || height <= 0) {
  return { compression: 0, rowCounts: new Uint16Array(0), data: new Uint8Array(0), byteLength: 2 };
 }
 const rowBuf = new Uint8Array(width);
 const rowCounts = new Uint16Array(height);
 const encodedRows = new Array(height);
 let dataLen = 0;
 for (let y = 0; y < height; y++) {
  let p = (y * width) * 4 + offset;
  for (let x = 0; x < width; x++) {
   rowBuf[x] = rgba[p];
   p += 4;
  }
  const comp = packBitsEncode(rowBuf);
  rowCounts[y] = comp.length;
  encodedRows[y] = comp;
  dataLen += comp.length;
 }
 const data = new Uint8Array(dataLen);
 let pos = 0;
 for (let y = 0; y < height; y++) {
  data.set(encodedRows[y], pos);
  pos += encodedRows[y].length;
 }
 return { compression: 1, rowCounts, data, byteLength: 2 + height * 2 + dataLen };
}

/**
 * Compresses an RGBA pixel buffer into 4 PackBits RLE channel planes for a PSD layer (-1=A, 0=R, 1=G, 2=B).
 */
export function compressLayerChannels(rgba, width, height) {
 return {
  width,
  height,
  a: encodeChannelPlane(rgba, width, height, 3),
  r: encodeChannelPlane(rgba, width, height, 0),
  g: encodeChannelPlane(rgba, width, height, 1),
  b: encodeChannelPlane(rgba, width, height, 2)
 };
}

/**
 * Compresses an RGBA pixel buffer into 4 PackBits RLE channel planes for the PSD composite Image Data (R, G, B, A).
 */
export function compressCompositeChannels(rgba, width, height) {
 return {
  width,
  height,
  r: encodeChannelPlane(rgba, width, height, 0),
  g: encodeChannelPlane(rgba, width, height, 1),
  b: encodeChannelPlane(rgba, width, height, 2),
  a: encodeChannelPlane(rgba, width, height, 3)
 };
}

/**
 * Pure-JS Porter-Duff source-over compositor for building the PSD merged composite preview.
 */
export function compositeLayersRgba(width, height, layers) {
 const out = new Uint8Array(width * height * 4);
 for (const layer of layers) {
  if (layer.visible === false) continue;
  const lw = layer.right - layer.left;
  const lh = layer.bottom - layer.top;
  if (lw <= 0 || lh <= 0 || !layer.rgba) continue;
  const opacity = (layer.opacity ?? 255) / 255;
  if (opacity <= 0) continue;
  const xStart = Math.max(0, layer.left);
  const yStart = Math.max(0, layer.top);
  const xEnd = Math.min(width, layer.right);
  const yEnd = Math.min(height, layer.bottom);
  for (let y = yStart; y < yEnd; y++) {
   const sy = y - layer.top;
   for (let x = xStart; x < xEnd; x++) {
    const sx = x - layer.left;
    const sIdx = (sy * lw + sx) * 4;
    const sa = (layer.rgba[sIdx + 3] / 255) * opacity;
    if (sa <= 0) continue;
    const dIdx = (y * width + x) * 4;
    if (sa >= 1) {
     out[dIdx] = layer.rgba[sIdx];
     out[dIdx + 1] = layer.rgba[sIdx + 1];
     out[dIdx + 2] = layer.rgba[sIdx + 2];
     out[dIdx + 3] = 255;
     continue;
    }
    const da = out[dIdx + 3] / 255;
    const outA = sa + da * (1 - sa);
    if (outA <= 0) continue;
    const invSa = da * (1 - sa);
    out[dIdx] = Math.round((layer.rgba[sIdx] * sa + out[dIdx] * invSa) / outA);
    out[dIdx + 1] = Math.round((layer.rgba[sIdx + 1] * sa + out[dIdx + 1] * invSa) / outA);
    out[dIdx + 2] = Math.round((layer.rgba[sIdx + 2] * sa + out[dIdx + 2] * invSa) / outA);
    out[dIdx + 3] = Math.round(outA * 255);
   }
  }
 }
 return out;
}

function asciiBytes(str, maxBytes = 120) {
 const clean = String(str || 'Layer')
  .replace(/·/g, '-')
  .replace(/[\u2018\u2019]/g, "'")
  .replace(/[\u201C\u201D]/g, '"')
  .replace(/[^\x20-\x7e]/g, ' ')
  .replace(/\s+/g, ' ')
  .trim() || 'Layer';
 return TEXT_ENCODER.encode(clean.slice(0, maxBytes));
}

function writeAscii(buf, pos, str) {
 for (let i = 0; i < str.length; i++) buf[pos + i] = str.charCodeAt(i) & 0xff;
 return pos + str.length;
}

function buildLayerExtraData(name, layerId) {
 const pascal = asciiBytes(name, 120);
 const pascalPad = (4 - ((1 + pascal.length) % 4)) % 4;
 const pascalTotal = 1 + pascal.length + pascalPad;

 const uniStr = String(name || 'Layer').slice(0, 120);
 const uniLen = uniStr.length;
 // Pad 'luni' data to a 4-byte multiple while recording exact UTF-16 code unit count in the header.
 const luniDataLen = 4 + uniLen * 2 + (uniLen % 2 === 1 ? 2 : 0);
 const luniBlockLen = 12 + luniDataLen;
 const lyidBlockLen = 16; // '8BIM' + 'lyid' + len(4) + uint32(layerId)

 const total = 4 + 4 + pascalTotal + luniBlockLen + lyidBlockLen;
 const buf = new Uint8Array(total);
 const view = new DataView(buf.buffer);
 let pos = 0;

 view.setUint32(pos, 0, false); pos += 4; // Layer mask data size
 view.setUint32(pos, 0, false); pos += 4; // Layer blending ranges size
 buf[pos++] = pascal.length;
 buf.set(pascal, pos); pos += pascal.length + pascalPad;

 pos = writeAscii(buf, pos, '8BIMluni');
 view.setUint32(pos, luniDataLen, false); pos += 4;
 view.setUint32(pos, uniLen, false); pos += 4;
 for (let i = 0; i < uniLen; i++) {
  view.setUint16(pos, uniStr.charCodeAt(i), false);
  pos += 2;
 }
 if (uniLen % 2 === 1) pos += 2;

 pos = writeAscii(buf, pos, '8BIMlyid');
 view.setUint32(pos, 4, false); pos += 4;
 view.setUint32(pos, layerId, false);
 return buf;
}

function channelParts(plane, outParts) {
 const header = new Uint8Array(2 + plane.rowCounts.length * 2);
 const view = new DataView(header.buffer);
 view.setUint16(0, plane.compression, false);
 for (let y = 0; y < plane.rowCounts.length; y++) {
  view.setUint16(2 + y * 2, plane.rowCounts[y], false);
 }
 outParts.push(header);
 if (plane.data.length > 0) outParts.push(plane.data);
}

/**
 * Builds an Adobe PSD v1 file as an array of Uint8Array chunks (zero-copy friendly for Blob assembly).
 */
export function buildPsdParts({ width, height, layers, compositeRgba = null, compositeChannels = null }) {
 if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 30000 || height > 30000) {
  throw new Error('Invalid PSD canvas dimensions');
 }
 if (!Array.isArray(layers) || layers.length < 1) {
  throw new Error('PSD export requires at least one layer');
 }

 const prepared = layers.map((layer, idx) => {
  const left = Math.round(layer.left ?? 0);
  const top = Math.round(layer.top ?? 0);
  const right = Math.round(layer.right ?? left);
  const bottom = Math.round(layer.bottom ?? top);
  const lw = Math.max(0, right - left);
  const lh = Math.max(0, bottom - top);
  let channels = layer.channels;
  if (!channels) {
   const rgba = layer.rgba || new Uint8Array(0);
   if (rgba.length !== lw * lh * 4) {
    throw new Error(`Layer "${layer.name || idx}" RGBA byte size mismatch`);
   }
   channels = compressLayerChannels(rgba, lw, lh);
  }
  const blendMode = typeof layer.blendMode === 'string' && layer.blendMode.length === 4 ? layer.blendMode : 'norm';
  const opacity = Math.max(0, Math.min(255, Math.round(layer.opacity ?? 255)));
  let flags = 0;
  if (layer.transparencyProtected === true) flags |= 0x01;
  if (layer.visible === false) flags |= 0x02;
  const extra = buildLayerExtraData(layer.name || `Layer ${idx}`, idx + 1);
  return { left, top, right: left + lw, bottom: top + lh, lw, lh, channels, blendMode, opacity, flags, extra };
 });

 if (!compositeChannels && !compositeRgba && layers.some(l => !l.rgba)) {
  throw new Error('compositeChannels or compositeRgba is required when passing pre-compressed layers');
 }
 const comp = compositeChannels || compressCompositeChannels(
  compositeRgba || compositeLayersRgba(width, height, layers),
  width,
  height
 );

 // 1. Header (26) + Color Mode Data (4) + Image Resources (4 + 28)
 const headLen = 26 + 4 + 4 + 28;
 const headBuf = new Uint8Array(headLen);
 const hView = new DataView(headBuf.buffer);
 let pos = 0;
 pos = writeAscii(headBuf, pos, '8BPS');
 hView.setUint16(pos, 1, false); pos += 2; // Version 1
 pos += 6; // Reserved
 hView.setUint16(pos, 4, false); pos += 2; // Channels (RGBA)
 hView.setUint32(pos, height, false); pos += 4;
 hView.setUint32(pos, width, false); pos += 4;
 hView.setUint16(pos, 8, false); pos += 2; // 8-bit depth
 hView.setUint16(pos, 3, false); pos += 2; // RGB color mode
 hView.setUint32(pos, 0, false); pos += 4; // Color Mode Data length = 0
 hView.setUint32(pos, 28, false); pos += 4; // Image Resources length = 28
 pos = writeAscii(headBuf, pos, '8BIM');
 hView.setUint16(pos, 0x03ed, false); pos += 2; // ResolutionInfo
 hView.setUint16(pos, 0, false); pos += 2; // Empty Pascal name (2 bytes)
 hView.setUint32(pos, 16, false); pos += 4;
 hView.setUint32(pos, 0x00480000, false); pos += 4; // 72.0 DPI horiz
 hView.setUint16(pos, 1, false); pos += 2;
 hView.setUint16(pos, 1, false); pos += 2;
 hView.setUint32(pos, 0x00480000, false); pos += 4; // 72.0 DPI vert
 hView.setUint16(pos, 1, false); pos += 2;
 hView.setUint16(pos, 1, false);

 // 2. Layer records & sizes
 let recordsSize = 0;
 let channelsSize = 0;
 for (const l of prepared) {
  recordsSize += 16 + 2 + 4 * 6 + 4 + 4 + 1 + 1 + 1 + 1 + 4 + l.extra.length;
  channelsSize += l.channels.a.byteLength + l.channels.r.byteLength + l.channels.g.byteLength + l.channels.b.byteLength;
 }
 const layerInfoRawLen = 2 + recordsSize + channelsSize;
 const layerInfoPad = layerInfoRawLen % 2;
 const layerInfoLen = layerInfoRawLen + layerInfoPad;
 const layerMaskSectionLen = 4 + layerInfoLen + 4;

 const layerHeader = new Uint8Array(4 + 4 + 2 + recordsSize);
 const lView = new DataView(layerHeader.buffer);
 pos = 0;
 lView.setUint32(pos, layerMaskSectionLen, false); pos += 4;
 lView.setUint32(pos, layerInfoLen, false); pos += 4;
 // Negative layer count tells PSD readers the 4th composite channel is merged transparency.
 lView.setInt16(pos, -prepared.length, false); pos += 2;

 for (const l of prepared) {
  lView.setInt32(pos, l.top, false); pos += 4;
  lView.setInt32(pos, l.left, false); pos += 4;
  lView.setInt32(pos, l.bottom, false); pos += 4;
  lView.setInt32(pos, l.right, false); pos += 4;
  lView.setUint16(pos, 4, false); pos += 2;
  for (const [cid, plane] of [[-1, l.channels.a], [0, l.channels.r], [1, l.channels.g], [2, l.channels.b]]) {
   lView.setInt16(pos, cid, false); pos += 2;
   lView.setUint32(pos, plane.byteLength, false); pos += 4;
  }
  pos = writeAscii(layerHeader, pos, '8BIM');
  pos = writeAscii(layerHeader, pos, l.blendMode);
  layerHeader[pos++] = l.opacity;
  layerHeader[pos++] = 0; // clipping: base
  layerHeader[pos++] = l.flags;
  layerHeader[pos++] = 0; // filler
  lView.setUint32(pos, l.extra.length, false); pos += 4;
  layerHeader.set(l.extra, pos); pos += l.extra.length;
 }

 const parts = [headBuf, layerHeader];
 for (const l of prepared) {
  channelParts(l.channels.a, parts);
  channelParts(l.channels.r, parts);
  channelParts(l.channels.g, parts);
  channelParts(l.channels.b, parts);
 }

 // Layer info even padding + Global layer mask info length (0)
 parts.push(new Uint8Array(layerInfoPad + 4));

 // 3. Merged Composite Image Data (Compression = 1 PackBits RLE, channel-major R, G, B, A)
 const compHeader = new Uint8Array(2 + 4 * height * 2);
 const cView = new DataView(compHeader.buffer);
 cView.setUint16(0, 1, false);
 let cPos = 2;
 for (const plane of [comp.r, comp.g, comp.b, comp.a]) {
  for (let y = 0; y < height; y++) {
   cView.setUint16(cPos, plane.rowCounts[y], false);
   cPos += 2;
  }
 }
 parts.push(compHeader, comp.r.data, comp.g.data, comp.b.data, comp.a.data);
 return parts;
}

/**
 * Builds a single contiguous Uint8Array PSD file (used in Node unit tests and build-time sample generation).
 */
export function buildPsd(opts) {
 const parts = buildPsdParts(opts);
 let total = 0;
 for (const p of parts) total += p.length;
 const out = new Uint8Array(total);
 let offset = 0;
 for (const p of parts) {
  out.set(p, offset);
  offset += p.length;
 }
 return out;
}
