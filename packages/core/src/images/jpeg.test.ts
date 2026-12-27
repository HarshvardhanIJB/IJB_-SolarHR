import { describe, expect, it } from 'vitest';
import { stripJpegMetadata } from './jpeg';

const segment = (marker: number, body: number[]) => [
  0xff,
  marker,
  (body.length + 2) >> 8,
  (body.length + 2) & 0xff,
  ...body,
];
const text = (value: string) => [...Buffer.from(value, 'latin1')];
const SOI = [0xff, 0xd8];
const EOI = [0xff, 0xd9];
const jfif = segment(0xe0, text('JFIF\0'));
const table = segment(0xdb, [0, 1, 2, 3]);
/** A scan with a stuffed 0xFF and a restart marker, which are data and not the end of it. */
const scan = [...segment(0xda, [1, 1, 0, 0, 63, 0]), 0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56];

describe('stripJpegMetadata', () => {
  it('drops EXIF, XMP and comments, and keeps the picture byte for byte', () => {
    const input = [
      ...SOI,
      ...jfif,
      ...segment(0xe1, text('Exif\0\0GPS 18.5204 73.8567')),
      ...segment(0xe1, text('http://ns.adobe.com/xap/1.0/ GPS')),
      ...segment(0xfe, text('taken at the gate')),
      ...table,
      ...scan,
      ...EOI,
    ];
    const out = stripJpegMetadata(Uint8Array.from(input))!;
    expect([...out]).toEqual([...SOI, ...jfif, ...table, ...scan, ...EOI]);
    expect(Buffer.from(out).toString('latin1')).not.toContain('GPS');
  });

  it('drops anything appended after the end of the picture', () => {
    const input = [...SOI, ...table, ...scan, ...EOI, ...text('GPS in a trailer')];
    expect([...stripJpegMetadata(Uint8Array.from(input))!]).toEqual([
      ...SOI,
      ...table,
      ...scan,
      ...EOI,
    ]);
  });

  it('refuses what is not a whole JPEG', () => {
    expect(stripJpegMetadata(Uint8Array.from(text('not a picture')))).toBeNull();
    expect(stripJpegMetadata(Uint8Array.from([...SOI, ...table, ...scan]))).toBeNull();
    expect(stripJpegMetadata(Uint8Array.from([...SOI, 0xff, 0xe1, 0xff, 0xff]))).toBeNull();
  });

  it('keeps the JFIF header and Adobe’s colour transform, and no other application segment', () => {
    const adobe = segment(0xee, [...text('Adobe'), 0, 100, 0, 0, 0, 0, 2]);
    const extras = [
      ...segment(0xe0, text('JFXX\0 a thumbnail with its own Exif')),
      ...segment(0xe0, [...text('JFIF\0'), 1, 2, 0, 0, 1, 0, 1, 0, 0, ...text('owner')]),
      ...segment(0xee, text('not the colour transform')),
      ...segment(0xf0, text('reserved')),
      ...segment(0xfd, text('reserved')),
      ...segment(0xc8, text('reserved')),
    ];
    const input = [...SOI, ...jfif, ...extras, ...adobe, ...table, ...scan, ...EOI];
    expect([...stripJpegMetadata(Uint8Array.from(input))!]).toEqual([
      ...SOI,
      ...jfif,
      ...adobe,
      ...table,
      ...scan,
      ...EOI,
    ]);
  });
});
