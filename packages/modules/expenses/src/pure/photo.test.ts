import { crc32 as zlibCrc32 } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { cameraJpeg, exifBlock } from '../photo-fixtures';
import { crc32, scrubPhotoLocation } from './photo';

const PLACE = { lat: 18.5204, lng: 73.8567 };
const has = (bytes: Uint8Array, text: string) => Buffer.from(bytes).includes(text);

const pngChunk = (type: string, data: Buffer) => {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const check = Buffer.alloc(4);
  check.writeUInt32BE(zlibCrc32(body) >>> 0);
  return Buffer.concat([length, body, check]);
};
const PNG_HEAD = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

describe('a photo’s own location', () => {
  it('is read from a JPEG and blanked in the same number of bytes', () => {
    const file = cameraJpeg(PLACE);
    const done = scrubPhotoLocation(file);
    expect(done.place!.lat).toBeCloseTo(PLACE.lat, 4);
    expect(done.place!.lng).toBeCloseTo(PLACE.lng, 4);
    expect(done.takenAt).toEqual({ local: '2026-09-21T13:05:00', offset: '+05:30' });
    expect(done.changed).toBe(true);
    expect(done.bytes.length).toBe(file.length);
    // Nothing of the place is left to read; the time and the picture stay.
    expect(scrubPhotoLocation(done.bytes).place).toBeNull();
    expect(has(done.bytes, '2026:09:21 13:05:00')).toBe(true);
    expect(has(done.bytes, 'invented')).toBe(true);
  });

  it('takes no time from a camera clock that says an impossible one', () => {
    for (const taken of ['2026:09:21 24:00:00', '2026:09:21 13:60:00', '2026:13:01 10:00:00']) {
      expect(scrubPhotoLocation(cameraJpeg({ ...PLACE, taken })).takenAt).toBeNull();
    }
  });

  it('keeps the southern and western signs', () => {
    const done = scrubPhotoLocation(cameraJpeg({ lat: -33.5, lng: -70.25 }));
    expect(done.place).toEqual({ lat: -33.5, lng: -70.25 });
  });

  it('gives the same bytes for the same photo, so its hash still matches', () => {
    const file = cameraJpeg(PLACE);
    expect(Buffer.from(scrubPhotoLocation(file).bytes)).toEqual(
      Buffer.from(scrubPhotoLocation(Buffer.from(file)).bytes),
    );
  });

  it('is found in a picture appended after the first one', () => {
    const file = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xd9]), cameraJpeg(PLACE)]);
    const done = scrubPhotoLocation(file);
    expect(done.place).not.toBeNull();
    expect(scrubPhotoLocation(done.bytes).place).toBeNull();
  });

  it('is blanked in a PNG, whose checksum is rewritten', () => {
    const file = Buffer.concat([
      PNG_HEAD,
      pngChunk('eXIf', exifBlock(PLACE)),
      pngChunk('IEND', Buffer.alloc(0)),
    ]);
    const done = scrubPhotoLocation(file);
    expect(done.place!.lat).toBeCloseTo(PLACE.lat, 4);
    const out = Buffer.from(done.bytes);
    const length = out.readUInt32BE(8);
    expect(out.readUInt32BE(16 + length)).toBe(crc32(out.subarray(12, 16 + length)));
    expect(crc32(Buffer.from('invented'))).toBe(zlibCrc32(Buffer.from('invented')) >>> 0);
    expect(scrubPhotoLocation(out).place).toBeNull();
  });

  it('is blanked in a WebP', () => {
    const tiff = exifBlock(PLACE);
    const size = Buffer.alloc(4);
    size.writeUInt32LE(tiff.length);
    const riff = Buffer.alloc(4);
    riff.writeUInt32LE(4 + 8 + tiff.length);
    const file = Buffer.concat([Buffer.from('RIFF'), riff, Buffer.from('WEBPEXIF'), size, tiff]);
    const done = scrubPhotoLocation(file);
    expect(done.place).not.toBeNull();
    expect(scrubPhotoLocation(done.bytes).place).toBeNull();
  });

  it('spaces out an XMP packet that names GPS', () => {
    const xmp = '<x:xmpmeta><exif:GPSLatitude>18,31.2N</exif:GPSLatitude></x:xmpmeta>';
    const done = scrubPhotoLocation(Buffer.from(`head${xmp}tail`));
    expect(has(done.bytes, 'GPS')).toBe(false);
    expect(has(done.bytes, 'head')).toBe(true);
    expect(has(done.bytes, 'tail')).toBe(true);
  });

  it('zeroes a camera block it cannot read', () => {
    const file = cameraJpeg(PLACE);
    // The GPS pointer now points far outside the block.
    const at = file.indexOf('Exif') + 6 + 30;
    file.writeUInt32LE(9_000_000, at);
    const done = scrubPhotoLocation(file);
    expect(done.place).toBeNull();
    expect(done.changed).toBe(true);
    expect(done.bytes.subarray(at, at + 4)).toEqual(new Uint8Array(4));
  });

  it('leaves a file without metadata exactly as it was', () => {
    const file = Buffer.from('%PDF-1.4 an invented bill');
    const done = scrubPhotoLocation(file);
    expect(done).toMatchObject({ changed: false, place: null, takenAt: null });
    expect(Buffer.from(done.bytes)).toEqual(file);
  });
});
