# rgba-to-psd

Zero-dependency, isomorphic JavaScript/TypeScript **Adobe Photoshop (`.PSD` v1)** binary packer with PackBits RLE compression, UTF-16 Unicode layer names (`luni`), tight transparent bounding-box trimming, and Porter-Duff source-over composite generation.

Runs identically in **modern browsers**, **Node.js 18+**, **Deno**, **Bun**, and **Cloudflare Workers** — no native binaries, Python/Pillow, or headless Photoshop required.

> Extracted from production at **[Seeli Image to PSD](https://seeli.ai/image-to-psd)** — a pay-as-you-go web studio that decomposes flat AI posters into editable layered `.PSD` files + OCR coordinates and renders 5s–30s 4K Seedance video.

---

## Features

- **Zero dependencies & tiny footprint**: Pure `Uint8Array` / `DataView` ESM module with bundled TypeScript declarations (`src/index.d.ts`).
- **Spec-compliant Adobe PSD v1 (`8BPS`)**:
  - 8-bit RGBA (`4` channels, `RGB` color mode, `72 DPI` ResolutionInfo `0x03ed`)
  - Negative layer count signaling merged composite transparency
  - Per-channel PackBits RLE compression (`Compression = 1`, never emitting `-128` no-op bytes)
  - Full UTF-16BE Unicode layer names (`8BIMluni`) + 4-byte padded Pascal names + `8BIMlyid` layer IDs
  - Exact pixel-aligned bounding boxes (`top`, `left`, `bottom`, `right`) + empty-layer handling
- **Memory-bounded streaming assembly (`buildPsdParts`)**: Pre-compress one layer at a time via `compressLayerChannels()` and pass `Uint8Array[]` parts directly to `new Blob(parts, { type: 'image/vnd.adobe.photoshop' })` without duplicating a massive flat buffer in RAM — tested on 2K 20+ layer documents inside browser tabs and edge runtimes.
- **Verified in Photoshop & Photopea**: Includes [`examples/sample-5-layers.psd`](examples/sample-5-layers.psd) — a 5-layer `600×800` poster split verified in Adobe Photoshop and Photopea.

---

## Quick Start

```bash
npm install rgba-to-psd
```

```js
import { writeFileSync } from 'node:fs';
import { buildPsd, trimTransparentBounds } from 'rgba-to-psd';

const width = 400;
const height = 300;

// 1. Opaque background plate (width * height * 4 RGBA bytes)
const bg = new Uint8Array(width * height * 4);
for (let p = 0; p < width * height; p++) {
  bg[p * 4] = 24; bg[p * 4 + 1] = 32; bg[p * 4 + 2] = 48; bg[p * 4 + 3] = 255;
}

// 2. Transparent overlay trimmed to its tightest non-zero alpha bounding box
const overlayFull = new Uint8Array(width * height * 4);
for (let y = 80; y < 220; y++) {
  for (let x = 100; x < 300; x++) {
    const i = (y * width + x) * 4;
    overlayFull[i] = 232; overlayFull[i + 1] = 164; overlayFull[i + 2] = 68; overlayFull[i + 3] = 220;
  }
}
const trimmed = trimTransparentBounds(overlayFull, width, height);

// 3. Pack into a spec-valid .PSD binary
const psdBytes = buildPsd({
  width,
  height,
  layers: [
    { name: 'Background / Base', left: 0, top: 0, right: width, bottom: height, rgba: bg },
    { name: 'Layer 01 · Accent Card', left: trimmed.left, top: trimmed.top, right: trimmed.right, bottom: trimmed.bottom, rgba: trimmed.rgba }
  ]
});

writeFileSync('output.psd', psdBytes);
```

### Browser Zero-Copy Blob Assembly

```js
import { buildPsdParts, compressLayerChannels, compressCompositeChannels } from './src/index.mjs';

// Compress layers one at a time, then hand parts directly to Blob:
const parts = buildPsdParts({ width, height, layers: preCompressedLayers, compositeChannels });
const blob = new Blob(parts, { type: 'image/vnd.adobe.photoshop' });
```

---

## API Reference

| Export | Description |
|---|---|
| `buildPsd(opts)` | Builds a single contiguous `Uint8Array` containing a valid Adobe `.PSD` v1 file. |
| `buildPsdParts(opts)` | Returns `Uint8Array[]` chunks for zero-copy `Blob` or streaming assembly. |
| `compressLayerChannels(rgba, width, height)` | PackBits-compresses a layer's `A, R, G, B` channel planes (`-1, 0, 1, 2`). |
| `compressCompositeChannels(rgba, width, height)` | PackBits-compresses the merged composite image's `R, G, B, A` planes. |
| `compositeLayersRgba(width, height, layers)` | Pure-JS Porter-Duff `source-over` compositor for merged preview generation. |
| `trimTransparentBounds(rgba, width, height)` | Crops an RGBA buffer to its tightest `alpha > 0` bounding rectangle. |
| `packBitsEncode(src)` / `packBitsDecode(src, len)` | Adobe PSD PackBits RLE encoder and decoder. |
| `formatPsdLayerName(index, rawName, ocrText)` | Cleanly formats Unicode PSD layer names combining index and optional OCR text. |

### Scope & Honest Boundaries

- Produces **8-bit RGBA raster pixel layers** (aligned by exact pixel bounding boxes) + Unicode layer names + merged composite preview.
- Does **not** synthesize Photoshop vector `TySh` type-engine descriptors or Smart Objects. When localizing poster text in Photoshop or Photopea, hide the isolated raster text layer and drop native vector typography inside its bounding box.

---

## Run Tests

```bash
npm test
```

The test suite includes an independent strict binary PSD v1 parser verifying header fields, even section alignment, 4-byte `luni`/`lyid` padding, PackBits round-trip pixel equality across odd dimensions, pre-compressed channel parity, and the bundled 5-layer poster sample [`examples/sample-5-layers.psd`](examples/sample-5-layers.psd).

---

## Related Production Tooling & Live Demo

- **[Live Browser .PSD Layer & Alpha Inspector (Hugging Face Space)](https://huggingface.co/spaces/pandawander/psd-layer-and-alpha-inspector)** — 100% client-side, zero-upload viewer to inspect `.PSD` layer bounds/RGBA channels (bundled with `examples/sample-5-layers.psd`) and detect PNG white-halo fringe.
- **[Seeli Image to PSD](https://seeli.ai/image-to-psd)** — Split flat PNG/JPEG posters into an inpainted background plate + up to 99 transparent RGBA layers with OCR bounding boxes, exported directly as `.PSD` via this encoder.
- **[Seeli Native RGBA Transparent PNG](https://seeli.ai/transparent-background)** — Generate halo-free transparent PNGs (`colorType: 6`).
- **[Photopea + Layered .PSD Localization Cheatsheet (Gist)](https://gist.github.com/hongcsd/1b9df3e83434190fa6e47c742feb86f4)** — Free-Photoshop-alternative workflow guide.
- **[2026 AI Video & Image Models Benchmark Dataset (Zenodo DOI)](https://zenodo.org/records/24627782)** — CC BY 4.0 pricing & layer export comparison data.

## License

MIT © 2026 [Seeli](https://seeli.ai)
