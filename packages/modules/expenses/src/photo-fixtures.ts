/*
 * Invented photos for tests: the smallest files that carry camera metadata the way a phone writes
 * it. No camera, place or person is real.
 */

export interface CameraFacts {
  lat: number;
  lng: number;
  /** `YYYY:MM:DD HH:MM:SS` on the camera's clock. */
  taken?: string;
  offset?: string;
}

/** A little-endian TIFF block with an Exif IFD (time) and a GPS IFD (place). */
export function exifBlock(facts: CameraFacts): Buffer {
  const out = Buffer.alloc(198);
  out.write('II', 0, 'latin1');
  out.writeUInt16LE(42, 2);
  out.writeUInt32LE(8, 4);
  const entry = (at: number, tag: number, type: number, count: number, value: number) => {
    out.writeUInt16LE(tag, at);
    out.writeUInt16LE(type, at + 2);
    out.writeUInt32LE(count, at + 4);
    out.writeUInt32LE(value, at + 8);
  };
  out.writeUInt16LE(2, 8);
  entry(10, 0x8769, 4, 1, 38);
  entry(22, 0x8825, 4, 1, 96);
  out.writeUInt16LE(2, 38);
  entry(40, 0x9003, 2, 20, 68);
  entry(52, 0x9011, 2, 7, 88);
  out.write(facts.taken ?? '2026:09:21 13:05:00', 68, 'latin1');
  out.write(facts.offset ?? '+05:30', 88, 'latin1');
  out.writeUInt16LE(4, 96);
  entry(98, 1, 2, 2, 0);
  out.write(facts.lat < 0 ? 'S' : 'N', 106, 'latin1');
  entry(110, 2, 5, 3, 150);
  entry(122, 3, 2, 2, 0);
  out.write(facts.lng < 0 ? 'W' : 'E', 130, 'latin1');
  entry(134, 4, 5, 3, 174);
  const degrees = (at: number, value: number) => {
    const abs = Math.abs(value);
    const d = Math.floor(abs);
    const m = Math.floor((abs - d) * 60);
    const s = Math.round((abs - d - m / 60) * 3600 * 10_000);
    for (const [i, [top, bottom]] of [
      [d, 1],
      [m, 1],
      [s, 10_000],
    ].entries()) {
      out.writeUInt32LE(top!, at + i * 8);
      out.writeUInt32LE(bottom!, at + i * 8 + 4);
    }
  };
  degrees(150, facts.lat);
  degrees(174, facts.lng);
  return out;
}

/** A JPEG: start mark, an APP1 camera segment, a body mark and the end mark. */
export function cameraJpeg(facts: CameraFacts, mark = 'invented'): Buffer {
  const tiff = exifBlock(facts);
  const length = Buffer.alloc(2);
  length.writeUInt16BE(2 + 6 + tiff.length);
  return Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe1]),
    length,
    Buffer.from('Exif\0\0', 'latin1'),
    tiff,
    Buffer.from(mark, 'latin1'),
    Buffer.from([0xff, 0xd9]),
  ]);
}
