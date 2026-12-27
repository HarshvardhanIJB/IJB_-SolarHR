/*
 * Removes everything a JPEG carries about itself: EXIF (which can hold the GPS position), XMP,
 * maker notes and comments, and anything appended after the picture. Only the segments that make the
 * picture stay, so a kind nobody has thought of is dropped too. A check-in photo or a bill
 * photo must not keep a position that the location switch or the retention sweep would not reach.
 */

const SOI = 0xd8;
const EOI = 0xd9;
const SOS = 0xda;
const APP0 = 0xe0;
const APP14 = 0xee;

/** The frame headers (C0 to CF, less the reserved C8) and the tables a scan is decoded by. */
const PICTURE = (marker: number): boolean =>
  (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc8) || (marker >= 0xda && marker <= 0xdf);

const startsWith = (body: Uint8Array, text: string): boolean =>
  [...text].every((c, i) => body[i] === c.charCodeAt(0));

/**
 * The JFIF header (the picture's density, and at most the plain pixels of a thumbnail) and Adobe's
 * colour transform, without which a CMYK scan is shown in wrong colours. Neither names anyone; a
 * JFXX extension, which can carry a whole JPEG with its own EXIF, is not one of them.
 */
const kept = (marker: number, body: Uint8Array): boolean => {
  if (marker === APP0) {
    return startsWith(body, 'JFIF\0') && body.length <= 14 + 3 * (body[12] ?? 0) * (body[13] ?? 0);
  }
  return marker === APP14 && startsWith(body, 'Adobe') && body.length === 12;
};

/** A marker without a length: restart markers and TEM. */
const standalone = (marker: number): boolean =>
  marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7);

/** The picture without its metadata, or null when the bytes are not a well-formed JPEG. */
export function stripJpegMetadata(bytes: Uint8Array): Uint8Array | null {
  if (bytes[0] !== 0xff || bytes[1] !== SOI) return null;
  const parts: Uint8Array[] = [bytes.subarray(0, 2)];
  let at = 2;
  while (at < bytes.length) {
    if (bytes[at] !== 0xff) return null;
    // Fill bytes before a marker are allowed.
    while (bytes[at + 1] === 0xff) at += 1;
    const marker = bytes[at + 1];
    if (marker === undefined) return null;
    if (marker === EOI) {
      parts.push(Uint8Array.of(0xff, EOI));
      return join(parts);
    }
    if (standalone(marker)) {
      parts.push(bytes.subarray(at, at + 2));
      at += 2;
      continue;
    }
    const length = ((bytes[at + 2] ?? 0) << 8) | (bytes[at + 3] ?? 0);
    const end = at + 2 + length;
    if (length < 2 || end > bytes.length) return null;
    if (PICTURE(marker) || kept(marker, bytes.subarray(at + 4, end))) {
      parts.push(bytes.subarray(at, end));
    }
    at = end;
    if (marker === SOS) {
      // The compressed data runs to the next marker that is not a stuffed byte or a restart.
      const from = at;
      while (at + 1 < bytes.length) {
        const next = bytes[at + 1]!;
        if (bytes[at] === 0xff && next !== 0x00 && !standalone(next) && next !== 0xff) break;
        at += 1;
      }
      parts.push(bytes.subarray(from, at));
    }
  }
  return null;
}

function join(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}
