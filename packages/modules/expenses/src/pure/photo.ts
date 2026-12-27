/*
 * A photo's own place and time, and the bytes that are kept of it. A camera writes GPS, its owner
 * and its serial number into the file, a phone may append a moving picture, and anyone who can
 * download the file can read all of it, whatever the screens allow. So at upload the place and time
 * are read here and only the picture is kept: a JPEG, PNG or WebP is rebuilt from the parts that
 * make the image (the way it is to be turned stays), and everything else is dropped, with whatever
 * follows the picture. A picture whose structure cannot be walked is refused, never stored as it
 * came. The same input gives the same output, so the file's hash still finds a photo uploaded twice.
 *
 * The file is a stranger's, and it is read before anything else looks at it, so the work is bounded:
 * a file with more camera blocks, directory entries or XMP packets than any real one is refused, no
 * directory is read twice, and no search runs past the thing it looks inside.
 *
 * A PDF is not rebuilt (its parts point at each other by position, and an invoice may be signed).
 * The GPS of a photo embedded in it uncompressed is zeroed and an XMP packet that names GPS is
 * spaced out; its document information (author, software, dates) and anything compressed stay.
 */

import { stripJpegMetadata } from '@solarhr/core';
import { PNG_SIGNATURE, pngChunk, pngChunks } from './png';

export interface PhotoFacts {
  place: { lat: number; lng: number } | null;
  /** The camera's clock, `YYYY-MM-DDTHH:MM:SS`, and its offset from UTC when it wrote one. */
  takenAt: { local: string; offset: string | null } | null;
}

export interface ScrubbedPhoto extends PhotoFacts {
  /** What is to be stored; null when the picture cannot be walked and must be refused. */
  bytes: Uint8Array | null;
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
const ORIENTATION = 0x0112;

interface Entry {
  tag: number;
  type: number;
  count: number;
  /** Where the value's bytes start, within the file. */
  at: number;
  size: number;
}

class Unreadable extends Error {}
/** More than a real file holds: the file is refused, not read further. */
class TooMuch extends Error {}

/** A scanned PDF keeps a block a page, so this is pages; the entry limit bounds the work. */
export const MAX_CAMERA_BLOCKS = 256;
export const MAX_DIRECTORY_ENTRIES = 4096;
export const MAX_XMP_PACKETS = 256;

/** What reading one file cost, for a test to hold to a bound. */
export interface ScrubWork {
  blocks: number;
  entries: number;
  /** Bytes looked at while searching. */
  searched: number;
}

interface Walk extends ScrubWork {
  /** Where the directories already read start. */
  seen: Set<number>;
  /** Bytes of GPS values zeroed, over the whole file. */
  zeroed: number;
}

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
function scrubTiff(
  bytes: Uint8Array,
  start: number,
  end: number,
  walk: Walk,
): PhotoFacts & { orientation: number | null } {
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
    if (walk.seen.has(at)) return [];
    const n = u16(at);
    need(at + 2, n * 12);
    walk.seen.add(at);
    if (walk.entries + n > MAX_DIRECTORY_ENTRIES) throw new TooMuch();
    walk.entries += n;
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
  const turned = root.find((e) => e.tag === ORIENTATION && e.type === 3);
  const orientation = turned ? u16(turned.at) : null;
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
      // Longer than any date or offset is not one.
      return hit ? ascii(bytes, hit.at, Math.min(hit.size, 32)) : '';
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
      return hit ? ascii(bytes, hit.at, Math.min(hit.size, 8)).toUpperCase() : '';
    };
    const lat = degrees(2);
    const lng = degrees(4);
    if (lat !== null && lng !== null && lat <= 90 && lng <= 180 && (lat !== 0 || lng !== 0)) {
      place = { lat: ref(1) === 'S' ? -lat : lat, lng: ref(3) === 'W' ? -lng : lng };
    }
    // Values laid over one another would have the same bytes zeroed thousands of times.
    walk.zeroed += gps.reduce((sum, e) => sum + e.size, 0);
    if (walk.zeroed > 2 * bytes.length) throw new TooMuch();
    for (const e of gps) bytes.fill(0, e.at, e.at + e.size);
    const table = start + gpsAt;
    bytes.fill(0, table, Math.min(table + 2 + gps.length * 12 + 4, end));
  }
  return { place, takenAt, orientation };
}

/** Index of `needle` (ASCII) at or after `from` and before `to`, or -1. */
function find(
  bytes: Uint8Array,
  needle: string,
  from: number,
  walk: Walk,
  to: number = bytes.length,
): number {
  const hay = Buffer.from(bytes.buffer, bytes.byteOffset, to);
  const at = hay.indexOf(needle, from, 'latin1');
  walk.searched += (at < 0 ? to : at + needle.length) - from;
  return at;
}

/** Spaces out each XMP packet that names GPS. One that names it and never ends refuses the file. */
function spaceOutXmp(bytes: Uint8Array, walk: Walk): void {
  let packets = 0;
  // With the usual wrapper, or as the bare description some tools write.
  for (const [open, shut] of [
    ['<x:xmpmeta', '</x:xmpmeta>'],
    ['<rdf:RDF', '</rdf:RDF>'],
  ] as const) {
    let from = find(bytes, open, 0, walk);
    while (from >= 0) {
      packets += 1;
      if (packets > MAX_XMP_PACKETS) throw new TooMuch();
      const close = find(bytes, shut, from, walk);
      if (close < 0) {
        // Where it would end cannot be told, so it cannot be blanked without breaking the file.
        if (find(bytes, 'GPS', from, walk) >= 0) throw new TooMuch();
        break;
      }
      const to = close + shut.length;
      if (find(bytes, 'GPS', from, walk, to) >= 0) bytes.fill(0x20, from, to);
      from = find(bytes, open, to, walk);
    }
  }
}

/** A camera block holding only the way the picture is to be turned. */
function orientationSegment(orientation: number): Uint8Array {
  const tiff = [0x49, 0x49, 42, 0, 8, 0, 0, 0, 1, 0, 0x12, 0x01, 3, 0, 1, 0, 0, 0];
  const body = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff, orientation, 0, 0, 0, 0, 0, 0, 0];
  return Uint8Array.of(0xff, 0xe1, 0, body.length + 2, ...body);
}

function jpegPicture(input: Uint8Array, orientation: number | null): Uint8Array | null {
  const stripped = stripJpegMetadata(input);
  if (!stripped || !orientation || orientation < 2 || orientation > 8) return stripped;
  // After the start mark and the JFIF header, where a camera block belongs.
  const jfif = stripped[2] === 0xff && stripped[3] === 0xe0;
  const at = jfif ? 4 + ((stripped[4]! << 8) | stripped[5]!) : 2;
  return Buffer.concat([
    stripped.subarray(0, at),
    orientationSegment(orientation),
    stripped.subarray(at),
  ]);
}

/**
 * The chunks that make the picture, each only at a size its kind can have (`colour` is the header's
 * colour type); text, time, profile, EXIF and private chunks are not.
 */
const PNG_PICTURE: Record<string, (size: number, colour: number) => boolean> = {
  IHDR: (size) => size === 13,
  PLTE: (size) => size <= 768 && size % 3 === 0,
  IDAT: () => true,
  tRNS: (size, colour) => (colour === 0 ? size === 2 : colour === 2 ? size === 6 : size <= 256),
  gAMA: (size) => size === 4,
  cHRM: (size) => size === 32,
  sRGB: (size) => size === 1,
  sBIT: (size, colour) => size === [1, 0, 3, 3, 2, 0, 4][colour],
  bKGD: (size, colour) => size === (colour === 3 ? 1 : colour === 2 || colour === 6 ? 6 : 2),
  pHYs: (size) => size === 9,
};

function pngPicture(input: Uint8Array): Uint8Array | null {
  const chunks = pngChunks(input);
  if (!chunks?.some((c) => c.type === 'IDAT') || chunks[0]!.data.length !== 13) return null;
  const colour = chunks[0]!.data[9]!;
  return Buffer.concat([
    PNG_SIGNATURE,
    ...chunks
      .filter((c) => PNG_PICTURE[c.type]?.(c.data.length, colour))
      // Rewritten, so a wrong checksum does not travel.
      .map((c) => pngChunk(c.type, c.data)),
    // Always empty, whatever the file put in it.
    pngChunk('IEND', new Uint8Array(0)),
  ]);
}

/** Picture, transparency and animation frames; EXIF, XMP, profile and unknown chunks are not. */
const WEBP_PICTURE = new Set(['VP8 ', 'VP8L', 'VP8X', 'ALPH', 'ANIM', 'ANMF']);
/** What a frame of an animation is made of. */
const WEBP_FRAME = new Set(['VP8 ', 'VP8L', 'ALPH']);
/** VP8X flags saying a colour profile, EXIF or XMP chunk follows. */
const WEBP_METADATA_FLAGS = 0x20 | 0x08 | 0x04;
/** The position, size and timing in front of a frame's own chunks. */
const WEBP_FRAME_HEADER = 16;

function webpChunk(type: string, data: Uint8Array): Buffer {
  const head = Buffer.alloc(8);
  head.write(type, 0, 'latin1');
  head.writeUInt32LE(data.length, 4);
  return Buffer.concat([head, data, Buffer.alloc(data.length % 2)]);
}

/** The chunks between `from` and `end`, or null when they do not fit. */
function webpChunks(
  input: Uint8Array,
  from: number,
  end: number,
): { type: string; data: Uint8Array }[] | null {
  const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
  const out: { type: string; data: Uint8Array }[] = [];
  for (let at = from; at + 8 <= end;) {
    const length = view.getUint32(at + 4, true);
    if (at + 8 + length > end) return null;
    out.push({ type: ascii(input, at, 4), data: input.subarray(at + 8, at + 8 + length) });
    at += 8 + length + (length % 2);
  }
  return out;
}

function webpPicture(input: Uint8Array): Uint8Array | null {
  const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
  const size = input.length >= 12 ? view.getUint32(4, true) : 0;
  const end = 8 + size;
  if (size < 4 || end > input.length) return null;
  const found = webpChunks(input, 12, end);
  if (!found) return null;
  const parts: Buffer[] = [];
  let pictured = false;
  for (const { type, data } of found) {
    if (!WEBP_PICTURE.has(type)) continue;
    if (type === 'VP8X') {
      if (data.length !== 10) return null;
      const flags = Uint8Array.from(data);
      flags[0] = flags[0]! & ~WEBP_METADATA_FLAGS;
      parts.push(webpChunk(type, flags));
    } else if (type === 'ANIM') {
      if (data.length !== 6) return null;
      parts.push(webpChunk(type, data));
    } else if (type === 'ANMF') {
      const from = data.byteOffset - input.byteOffset;
      const inner = webpChunks(input, from + WEBP_FRAME_HEADER, from + data.length);
      if (data.length < WEBP_FRAME_HEADER || !inner) return null;
      const frame = inner.filter((c) => WEBP_FRAME.has(c.type));
      parts.push(
        webpChunk(
          type,
          Buffer.concat([
            data.subarray(0, WEBP_FRAME_HEADER),
            ...frame.map((c) => webpChunk(c.type, c.data)),
          ]),
        ),
      );
      pictured ||= frame.some((c) => c.type !== 'ALPH');
    } else {
      parts.push(webpChunk(type, data));
      pictured ||= type === 'VP8 ' || type === 'VP8L';
    }
  }
  if (!pictured) return null;
  const body = Buffer.concat(parts);
  const head = Buffer.from('RIFF\0\0\0\0WEBP', 'latin1');
  head.writeUInt32LE(4 + body.length, 4);
  return Buffer.concat([head, body]);
}

type Kind = 'jpeg' | 'png' | 'webp' | 'other';

function kindOf(bytes: Uint8Array): Kind {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'jpeg';
  if (PNG_SIGNATURE.every((b, i) => bytes[i] === b)) return 'png';
  return ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP' ? 'webp' : 'other';
}

/** Where camera blocks start and, where the file says, where they end. */
function cameraBlocks(bytes: Uint8Array, walk: Walk): { start: number; end: number | null }[] {
  const out: { start: number; end: number | null }[] = [];
  const add = (start: number, end: number | null) => {
    if (walk.blocks >= MAX_CAMERA_BLOCKS) throw new TooMuch();
    walk.blocks += 1;
    out.push({ start, end });
  };
  let at = find(bytes, 'Exif\0\0', 0, walk);
  while (at >= 0) {
    const tiff = at + 6;
    if (tiffOrder(bytes, tiff)) {
      const marked = at >= 4 && bytes[at - 4] === 0xff && bytes[at - 3] === 0xe1;
      const length = marked ? (bytes[at - 2]! << 8) | bytes[at - 1]! : 0;
      add(tiff, marked ? Math.min(at - 2 + length, bytes.length) : null);
    }
    at = find(bytes, 'Exif\0\0', at + 6, walk);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const kind = kindOf(bytes);
  if (kind === 'png' || kind === 'webp') {
    const png = kind === 'png';
    let chunk = png ? 8 : 12;
    while (chunk + 8 <= bytes.length) {
      const length = png ? view.getUint32(chunk) : view.getUint32(chunk + 4, true);
      const type = ascii(bytes, png ? chunk + 4 : chunk, 4);
      const data = chunk + 8;
      if (data + length > bytes.length) break;
      if ((type === 'eXIf' || type === 'EXIF') && tiffOrder(bytes, data)) add(data, data + length);
      chunk = png ? data + length + 4 : data + length + (length % 2);
    }
  }
  return out;
}

export function scrubPhotoLocation(
  input: Uint8Array,
  work: ScrubWork = { blocks: 0, entries: 0, searched: 0 },
): ScrubbedPhoto {
  // Read on a copy (zeroing as it goes, which is what a PDF keeps).
  const read = new Uint8Array(input);
  const facts: PhotoFacts = { place: null, takenAt: null };
  let orientation: number | null = null;
  const walk: Walk = { blocks: 0, entries: 0, searched: 0, zeroed: 0, seen: new Set() };
  const kind = kindOf(input);
  // A picture is rebuilt from the file as it came; anything else is stored as the copy.
  const rebuilt = kind !== 'other';
  const done = (bytes: Uint8Array | null): ScrubbedPhoto => {
    Object.assign(work, { blocks: walk.blocks, entries: walk.entries, searched: walk.searched });
    const changed =
      bytes === null || bytes.length !== input.length || bytes.some((b, i) => b !== input[i]);
    return { bytes, changed, ...facts };
  };
  try {
    for (const { start, end } of cameraBlocks(read, walk)) {
      try {
        const found = scrubTiff(read, start, end ?? read.length, walk);
        facts.place ??= found.place;
        facts.takenAt ??= found.takenAt;
        orientation ??= found.orientation;
      } catch (error) {
        if (!(error instanceof Unreadable)) throw error;
        // With no end of its own there is no telling how much of a stored file to blank.
        if (end !== null) read.fill(0, start, end);
        else if (!rebuilt) return done(null);
      }
    }
    if (kind === 'jpeg') return done(jpegPicture(input, orientation));
    if (kind === 'png') return done(pngPicture(input));
    if (kind === 'webp') return done(webpPicture(input));
    spaceOutXmp(read, walk);
    return done(read);
  } catch (error) {
    if (!(error instanceof TooMuch)) throw error;
    return done(null);
  }
}
