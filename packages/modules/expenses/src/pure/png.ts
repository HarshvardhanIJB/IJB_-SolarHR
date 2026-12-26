/*
 * The PNG chunks a picture needs, and a way to make two otherwise equal pictures differ in the
 * picture itself. A stored photo keeps nothing else, so bytes added after a picture no longer make
 * it another file: test and demo pictures are told apart by their pixels.
 */
import { deflateSync, inflateSync } from 'node:zlib';

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export const PNG_SIGNATURE = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);

export interface PngChunk {
  type: string;
  data: Uint8Array;
  /** Length, type, data and checksum, as in the file. */
  whole: Uint8Array;
}

/** The chunks up to and including IEND, or null when the file is not a whole PNG. */
export function pngChunks(bytes: Uint8Array): PngChunk[] | null {
  if (!PNG_SIGNATURE.every((b, i) => bytes[i] === b)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out: PngChunk[] = [];
  let at = PNG_SIGNATURE.length;
  while (at + 12 <= bytes.length) {
    const length = view.getUint32(at);
    const end = at + 12 + length;
    if (end > bytes.length) return null;
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    out.push({
      type,
      data: bytes.subarray(at + 8, at + 8 + length),
      whole: bytes.subarray(at, end),
    });
    if (type === 'IEND') return out[0]?.type === 'IHDR' ? out : null;
    at = end;
  }
  return null;
}

export function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

/** Rows of an 8-bit, not interlaced PNG: the pixel bytes of every row without its filter byte. */
function rows(chunks: PngChunk[]): { width: number; rowBytes: number; raw: Uint8Array } | null {
  const head = chunks[0]!.data;
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  const width = view.getUint32(0);
  const channels = CHANNELS[head[9]!];
  if (head[8] !== 8 || head[12] !== 0 || !channels) return null;
  const data = chunks.filter((c) => c.type === 'IDAT').map((c) => c.data);
  return { width, rowBytes: 1 + width * channels, raw: inflateSync(Buffer.concat(data)) };
}

/** The pixel bytes of a PNG in reading order, for one who looks for what was stamped into it. */
export function pngPixels(bytes: Uint8Array): Uint8Array | null {
  const chunks = pngChunks(bytes);
  const found = chunks && rows(chunks);
  if (!found) return null;
  const { rowBytes, raw } = found;
  const out: number[] = [];
  for (let at = 0; at < raw.length; at += rowBytes)
    out.push(...raw.subarray(at + 1, at + rowBytes));
  return Uint8Array.from(out);
}

/** The same picture with `note` written into extra rows of pixels at its foot. */
export function stampPng(bytes: Uint8Array, note: string): Buffer {
  const chunks = pngChunks(bytes);
  const found = chunks && rows(chunks);
  if (!chunks || !found) throw new Error('not a plain 8-bit PNG');
  const { rowBytes, raw } = found;
  const text = Buffer.from(note, 'utf8');
  const perRow = rowBytes - 1;
  const added = Math.max(1, Math.ceil(text.length / perRow));
  const extra = Buffer.alloc(added * rowBytes);
  for (let row = 0; row < added; row += 1) {
    text.copy(extra, row * rowBytes + 1, row * perRow, (row + 1) * perRow);
  }
  const head = Uint8Array.from(chunks[0]!.data);
  const view = new DataView(head.buffer);
  view.setUint32(4, view.getUint32(4) + added);
  const before = chunks.slice(1).filter((c) => c.type !== 'IDAT' && c.type !== 'IEND');
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', head),
    ...before.map((c) => c.whole),
    pngChunk('IDAT', deflateSync(Buffer.concat([raw, extra]))),
    pngChunk('IEND', new Uint8Array(0)),
  ]);
}
