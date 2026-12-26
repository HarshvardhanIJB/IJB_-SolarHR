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
  /** How the picture is to be turned (EXIF 1 to 8). */
  turned?: number;
}

/** A little-endian TIFF block with an Exif IFD (time) and a GPS IFD (place). */
export function exifBlock(facts: CameraFacts): Buffer {
  const out = Buffer.alloc(210);
  out.write('II', 0, 'latin1');
  out.writeUInt16LE(42, 2);
  out.writeUInt32LE(8, 4);
  const entry = (at: number, tag: number, type: number, count: number, value: number) => {
    out.writeUInt16LE(tag, at);
    out.writeUInt16LE(type, at + 2);
    out.writeUInt32LE(count, at + 4);
    out.writeUInt32LE(value, at + 8);
  };
  out.writeUInt16LE(facts.turned ? 3 : 2, 8);
  entry(10, 0x8769, 4, 1, 50);
  entry(22, 0x8825, 4, 1, 108);
  if (facts.turned) entry(34, 0x0112, 3, 1, facts.turned);
  out.writeUInt16LE(2, 50);
  entry(52, 0x9003, 2, 20, 80);
  entry(64, 0x9011, 2, 7, 100);
  out.write(facts.taken ?? '2026:09:21 13:05:00', 80, 'latin1');
  out.write(facts.offset ?? '+05:30', 100, 'latin1');
  out.writeUInt16LE(4, 108);
  entry(110, 1, 2, 2, 0);
  out.write(facts.lat < 0 ? 'S' : 'N', 118, 'latin1');
  entry(122, 2, 5, 3, 162);
  entry(134, 3, 2, 2, 0);
  out.write(facts.lng < 0 ? 'W' : 'E', 142, 'latin1');
  entry(146, 4, 5, 3, 186);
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
  degrees(162, facts.lat);
  degrees(186, facts.lng);
  return out;
}

export function jpegSegment(marker: number, body: Uint8Array): Buffer {
  const length = Buffer.alloc(2);
  length.writeUInt16BE(2 + body.length);
  return Buffer.concat([Buffer.from([0xff, marker]), length, body]);
}

/**
 * A JPEG as a camera writes one, small and not decodable: its camera block, a comment naming the
 * camera's owner, a table that stands for the picture (`mark` is in it, so two marks are two
 * pictures), a scan and the end mark.
 */
export function cameraJpeg(facts: CameraFacts, mark = 'invented'): Buffer {
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    jpegSegment(0xe1, Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), exifBlock(facts)])),
    jpegSegment(0xfe, Buffer.from('Camera of Demo Owner, serial 0000', 'latin1')),
    jpegSegment(0xdb, Buffer.from(mark, 'latin1')),
    jpegSegment(0xda, Buffer.from([1, 1, 0, 0, 63, 0])),
    Buffer.from([0x12, 0x34, 0xff, 0xd9]),
  ]);
}
