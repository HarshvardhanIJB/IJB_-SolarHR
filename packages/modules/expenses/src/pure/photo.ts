/*
 * A photo's own place and time. A camera writes GPS into the file, and anyone who can download the
 * file can read it, whatever the screens allow. So at upload the place is read here and then blanked
 * in the bytes: every field of the GPS block is zeroed and any XMP packet that names GPS is spaced
 * out. The file keeps its length and stays the same picture. The same input gives the same output,
 * so the file's hash still finds a photo uploaded twice.
 *
 * It looks for metadata wherever it can sit: a JPEG's segments (also in thumbnails and pictures
 * appended after the first, and in pictures embedded in a PDF), a WebP's EXIF and XMP chunks and a
 * PNG's eXIf and text chunks. A block that announces itself as camera metadata but cannot be read
 * is zeroed whole. Metadata compressed inside a PDF is not reached.
 */

export interface PhotoFacts {
  place: { lat: number; lng: number } | null;
  /** The camera's clock, `YYYY-MM-DDTHH:MM:SS`, and its offset from UTC when it wrote one. */
  takenAt: { local: string; offset: string | null } | null;
}

export interface ScrubbedPhoto extends PhotoFacts {
  bytes: Uint8Array;
  changed: boolean;
}

const TYPE_SIZE: Record<number, number> = {
  1: 1,
  2: 1,
  3: 2,
  4: 4,
  5: 8,
  6: 1,
  7: 1,
  8: 2,
  9: 4,
  10: 8,
  11: 4,
  12: 8,
};
const GPS_POINTER = 0x8825;
const EXIF_POINTER = 0x8769;
const DATE_TAKEN = 0x9003;
const OFFSET_TAKEN = 0x9011;

interface Entry {
  tag: number;
  type: number;
  count: number;
  /** Where the value's bytes start, within the file. */
  at: number;
  size: number;
}

class Unreadable extends Error {}

function ascii(bytes: Uint8Array, from: number, length: number): string {
  let out = '';
  for (let i = from; i < from + length && i < bytes.length; i += 1) {
    if (bytes[i] === 0) break;
    out += String.fromCharCode(bytes[i]!);
  }
  return out;
}

function tiffOrder(bytes: Uint8Array, at: number): 'little' | 'big' | null {
  const [a, b, c, d] = [bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]];
  if (a === 0x49 && b === 0x49 && c === 42 && d === 0) return 'little';
  if (a === 0x4d && b === 0x4d && c === 0 && d === 42) return 'big';
  return null;
}

/** Reads one TIFF block, zeroes its GPS fields in `bytes`, and says what they held. */
function scrubTiff(bytes: Uint8Array, start: number, end: number): PhotoFacts {
  const order = tiffOrder(bytes, start);
  if (!order) throw new Unreadable();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const little = order === 'little';
  const need = (from: number, length: number) => {
    if (from < start || length < 0 || from + length > end) throw new Unreadable();
  };
  const u16 = (at: number) => (need(at, 2), view.getUint16(at, little));
  const u32 = (at: number) => (need(at, 4), view.getUint32(at, little));

  const ifd = (offset: number): Entry[] => {
    const at = start + offset;
    const n = u16(at);
    need(at + 2, n * 12);
    const out: Entry[] = [];
    for (let i = 0; i < n; i += 1) {
      const e = at + 2 + i * 12;
      const type = u16(e + 2);
      const count = u32(e + 4);
      const size = (TYPE_SIZE[type] ?? 1) * count;
      const valueAt = size <= 4 ? e + 8 : start + u32(e + 8);
      need(valueAt, size);
      out.push({ tag: u16(e), type, count, at: valueAt, size });
    }
    return out;
  };

  const root = ifd(u32(start + 4));
  const pointer = (tag: number) => {
    const hit = root.find((e) => e.tag === tag);
    return hit ? u32(hit.at) : null;
  };

  let takenAt: PhotoFacts['takenAt'] = null;
  const exifAt = pointer(EXIF_POINTER);
  if (exifAt !== null) {
    const exif = ifd(exifAt);
    const text = (tag: number) => {
      const hit = exif.find((e) => e.tag === tag);
      return hit ? ascii(bytes, hit.at, hit.size) : '';
    };
    const taken = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/.exec(text(DATE_TAKEN));
    const sensible =
      taken &&
      taken[1] !== '0000' &&
      [
        [taken[2], 1, 12],
        [taken[3], 1, 31],
        [taken[4], 0, 23],
        [taken[5], 0, 59],
        [taken[6], 0, 59],
      ].every(([text, from, to]) => Number(text) >= Number(from) && Number(text) <= Number(to));
    if (sensible) {
      const offset = /^[+-]\d{2}:\d{2}$/.exec(text(OFFSET_TAKEN))?.[0] ?? null;
      takenAt = {
        local: `${taken[1]}-${taken[2]}-${taken[3]}T${taken[4]}:${taken[5]}:${taken[6]}`,
        offset,
      };
    }
  }

  let place: PhotoFacts['place'] = null;
  const gpsAt = pointer(GPS_POINTER);
  if (gpsAt !== null) {
    const gps = ifd(gpsAt);
    const degrees = (tag: number) => {
      const hit = gps.find((e) => e.tag === tag);
      if (!hit || hit.type !== 5 || hit.count !== 3) return null;
      let total = 0;
      for (let i = 0; i < 3; i += 1) {
        const top = u32(hit.at + i * 8);
        const bottom = u32(hit.at + i * 8 + 4);
        if (bottom === 0) return null;
        total += top / bottom / [1, 60, 3600][i]!;
      }
      return total;
    };
    const ref = (tag: number) => {
      const hit = gps.find((e) => e.tag === tag);
      return hit ? ascii(bytes, hit.at, hit.size).toUpperCase() : '';
    };
    const lat = degrees(2);
    const lng = degrees(4);
    if (lat !== null && lng !== null && lat <= 90 && lng <= 180 && (lat !== 0 || lng !== 0)) {
      place = { lat: ref(1) === 'S' ? -lat : lat, lng: ref(3) === 'W' ? -lng : lng };
    }
    for (const e of gps) bytes.fill(0, e.at, e.at + e.size);
    const table = start + gpsAt;
    bytes.fill(0, table, Math.min(table + 2 + gps.length * 12 + 4, end));
  }
  return { place, takenAt };
}

/** Index of `needle` (ASCII) at or after `from`, or -1. */
function find(bytes: Uint8Array, needle: string, from: number): number {
  const first = needle.charCodeAt(0);
  let at = bytes.indexOf(first, from);
  while (at >= 0 && at + needle.length <= bytes.length) {
    let i = 1;
    while (i < needle.length && bytes[at + i] === needle.charCodeAt(i)) i += 1;
    if (i === needle.length) return at;
    at = bytes.indexOf(first, at + 1);
  }
  return -1;
}

function spaceOutXmp(bytes: Uint8Array): void {
  let from = find(bytes, '<x:xmpmeta', 0);
  while (from >= 0) {
    const close = find(bytes, '</x:xmpmeta>', from);
    const to = close < 0 ? bytes.length : close + '</x:xmpmeta>'.length;
    const inside = find(bytes, 'GPS', from);
    if (inside >= 0 && inside < to) bytes.fill(0x20, from, to);
    from = find(bytes, '<x:xmpmeta', to);
  }
}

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

/** `[type, dataStart, dataLength, headerStart]` of each chunk of a PNG or a WebP. */
function chunks(bytes: Uint8Array): { type: string; data: number; length: number }[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const png = bytes[0] === 0x89 && ascii(bytes, 1, 3) === 'PNG';
  const webp = ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP';
  const out: { type: string; data: number; length: number }[] = [];
  if (!png && !webp) return out;
  let at = png ? 8 : 12;
  while (at + 8 <= bytes.length) {
    const length = png ? view.getUint32(at) : view.getUint32(at + 4, true);
    const type = png ? ascii(bytes, at + 4, 4) : ascii(bytes, at, 4);
    const data = at + 8;
    if (data + length > bytes.length) break;
    out.push({ type, data, length });
    at = png ? data + length + 4 : data + length + (length % 2);
  }
  return out;
}

export function scrubPhotoLocation(input: Uint8Array): ScrubbedPhoto {
  const bytes = new Uint8Array(input);
  const facts: PhotoFacts = { place: null, takenAt: null };
  const take = (found: PhotoFacts) => {
    facts.place ??= found.place;
    facts.takenAt ??= found.takenAt;
  };
  const block = (start: number, end: number) => {
    try {
      take(scrubTiff(bytes, start, end));
    } catch (error) {
      if (!(error instanceof Unreadable)) throw error;
      bytes.fill(0, start, end);
    }
  };

  // Camera metadata announced by its `Exif` mark: a JPEG segment, wherever the JPEG sits.
  let at = find(bytes, 'Exif\0\0', 0);
  while (at >= 0) {
    const tiff = at + 6;
    if (tiffOrder(bytes, tiff)) {
      const marked = at >= 4 && bytes[at - 4] === 0xff && bytes[at - 3] === 0xe1;
      const length = marked ? (bytes[at - 2]! << 8) | bytes[at - 1]! : 0;
      const end = marked ? Math.min(at - 2 + length, bytes.length) : bytes.length;
      block(tiff, end);
    }
    at = find(bytes, 'Exif\0\0', at + 6);
  }

  const png = bytes[0] === 0x89 && ascii(bytes, 1, 3) === 'PNG';
  for (const chunk of chunks(bytes)) {
    const end = chunk.data + chunk.length;
    if ((chunk.type === 'eXIf' || chunk.type === 'EXIF') && tiffOrder(bytes, chunk.data)) {
      block(chunk.data, end);
    }
    if (png && ['tEXt', 'zTXt', 'iTXt'].includes(chunk.type)) {
      // ImageMagick and some editors keep the camera block as (compressed) text: drop the chunk.
      if (ascii(bytes, chunk.data, Math.min(chunk.length, 24)).startsWith('Raw profile type')) {
        bytes.set([0x62, 0x6c, 0x4b, 0x64], chunk.data - 4); // "blKd", an ignorable private chunk
        bytes.fill(0, chunk.data, end);
      }
    }
  }
  spaceOutXmp(bytes);

  const changed = bytes.some((b, i) => b !== input[i]);
  if (changed && png) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (const chunk of chunks(bytes)) {
      const end = chunk.data + chunk.length;
      if (end + 4 <= bytes.length) view.setUint32(end, crc32(bytes.subarray(chunk.data - 4, end)));
    }
  }
  return { bytes, changed, ...facts };
}
