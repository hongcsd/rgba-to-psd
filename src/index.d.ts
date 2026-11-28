export interface EncodedChannelPlane {
  compression: 0 | 1;
  rowCounts: Uint16Array;
  data: Uint8Array;
  byteLength: number;
}

export interface CompressedLayerChannels {
  width: number;
  height: number;
  a: EncodedChannelPlane;
  r: EncodedChannelPlane;
  g: EncodedChannelPlane;
  b: EncodedChannelPlane;
}

export interface CompressedCompositeChannels {
  width: number;
  height: number;
  r: EncodedChannelPlane;
  g: EncodedChannelPlane;
  b: EncodedChannelPlane;
  a: EncodedChannelPlane;
}

export interface TrimmedBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
  rgba: Uint8Array;
}

export interface PsdLayerInput {
  name?: string;
  left?: number;
  top?: number;
  right?: number;
  bottom?: number;
  rgba?: Uint8Array | Uint8ClampedArray;
  channels?: CompressedLayerChannels;
  blendMode?: string;
  opacity?: number;
  visible?: boolean;
  transparencyProtected?: boolean;
}

export interface BuildPsdOptions {
  width: number;
  height: number;
  layers: PsdLayerInput[];
  compositeRgba?: Uint8Array | Uint8ClampedArray | null;
  compositeChannels?: CompressedCompositeChannels | null;
}

export function packBitsEncode(src: Uint8Array | Uint8ClampedArray): Uint8Array;
export function packBitsDecode(src: Uint8Array, expectedLength: number): Uint8Array;
export function trimTransparentBounds(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number
): TrimmedBounds;
export function formatPsdLayerName(index: number, rawName?: string, ocrText?: string): string;
export function compressLayerChannels(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number
): CompressedLayerChannels;
export function compressCompositeChannels(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number
): CompressedCompositeChannels;
export function compositeLayersRgba(
  width: number,
  height: number,
  layers: PsdLayerInput[]
): Uint8Array;
export function buildPsdParts(opts: BuildPsdOptions): Uint8Array[];
export function buildPsd(opts: BuildPsdOptions): Uint8Array;
