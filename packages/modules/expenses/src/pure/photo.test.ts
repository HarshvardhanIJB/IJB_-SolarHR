import { crc32 as zlibCrc32, deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { cameraJpeg, exifBlock, jpegSegment } from '../photo-fixtures';
import {
  MAX_CAMERA_BLOCKS,
  MAX_DIRECTORY_ENTRIES,
  MAX_XMP_PACKETS,
  scrubPhotoLocation,
  type ScrubWork,
} from './photo';
import { PNG_SIGNATURE, crc32, pngChunk, pngChunks, pngPixels, stampPng } from './png';

const PLACE = { lat: 18.5204, lng: 73.8567 };
const has = (bytes: Uint8Array | null, text: string) => Buffer.from(bytes!).includes(text);

/** A one-pixel picture, whole and valid. */
const PICTURE = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
/** The same picture with chunks put before its end. */
const withChunks = (...extra: Uint8Array[]) => {
  const chunks = pngChunks(PICTURE)!;
  return Buffer.concat([
    PNG_SIGNATURE,
    ...chunks.slice(0, -1).map((c) => c.whole),
    ...extra,
    chunks.at(-1)!.whole,
  ]);
};

const webp = (...chunks: [string, Buffer][]) => {
  const body = Buffer.concat(
    chunks.map(([type, data]) => {
      const head = Buffer.alloc(8);
      head.write(type, 0, 'latin1');
      head.writeUInt32LE(data.length, 4);
      return Buffer.concat([head, data, Buffer.alloc(data.length % 2)]);
    }),
  );
  const riff = Buffer.alloc(8);
  riff.write('RIFF', 0, 'latin1');
  riff.writeUInt32LE(4 + body.length, 4);
  return Buffer.concat([riff, Buffer.from('WEBP'), body]);
};

describe('a JPEG as it is kept', () => {
  it('gives its place and time, and keeps none of its camera block or comment', () => {
    const file = cameraJpeg(PLACE);
    const done = scrubPhotoLocation(file);
    expect(done.place!.lat).toBeCloseTo(PLACE.lat, 4);
    expect(done.place!.lng).toBeCloseTo(PLACE.lng, 4);
    expect(done.takenAt).toEqual({ local: '2026-09-21T13:05:00', offset: '+05:30' });
    expect(has(done.bytes, 'Exif')).toBe(false);
    expect(has(done.bytes, 'Demo Owner')).toBe(false);
    expect(has(done.bytes, 'invented')).toBe(true);
    expect(scrubPhotoLocation(done.bytes!)).toMatchObject({ changed: false, place: null });
  });

  it('keeps only the way it is to be turned', () => {
    const done = scrubPhotoLocation(cameraJpeg({ ...PLACE, turned: 6 }));
    // The whole of what is stored: a camera block of one value, then the picture.
    const onlyTheTurn = Buffer.from(
      '457869660000' + '49492a0008000000' + '0100' + '120103000100000006000000' + '00000000',
      'hex',
    );
    expect(Buffer.from(done.bytes!)).toEqual(
      Buffer.concat([
        Buffer.from([0xff, 0xd8]),
        jpegSegment(0xe1, onlyTheTurn),
        jpegSegment(0xdb, Buffer.from('invented')),
        jpegSegment(0xda, Buffer.from([1, 1, 0, 0, 63, 0])),
        Buffer.from([0x12, 0x34, 0xff, 0xd9]),
      ]),
    );
    expect(scrubPhotoLocation(done.bytes!)).toMatchObject({ changed: false, place: null });
  });

  it('drops a moving picture appended after it, with the place inside', () => {
    const film = Buffer.from('\0\0\0\x18ftypmp42....moov....\xa9xyz+18.5204+073.8567/', 'latin1');
    const done = scrubPhotoLocation(Buffer.concat([cameraJpeg(PLACE), film]));
    expect(has(done.bytes, 'ftyp')).toBe(false);
    expect(has(done.bytes, '+18.5204')).toBe(false);
  });

  it('drops an XMP packet however it is written', () => {
    const file = cameraJpeg(PLACE);
    const bare = jpegSegment(0xe1, Buffer.from('<rdf:RDF><GPSLatitude>18,31</GPSLatitude>'));
    const done = scrubPhotoLocation(Buffer.concat([file.subarray(0, 2), bare, file.subarray(2)]));
    expect(has(done.bytes, 'GPS')).toBe(false);
  });

  it('gives the same bytes for the same photo, so its hash still matches', () => {
    expect(scrubPhotoLocation(cameraJpeg(PLACE)).bytes).toEqual(
      scrubPhotoLocation(cameraJpeg(PLACE)).bytes,
    );
  });

  it('refuses one whose parts cannot be walked', () => {
    const cut = cameraJpeg(PLACE).subarray(0, 120);
    expect(scrubPhotoLocation(cut).bytes).toBeNull();
    const loose = Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.from('not a segment')]);
    expect(scrubPhotoLocation(loose).bytes).toBeNull();
  });

  it('keeps the southern and western signs', () => {
    expect(scrubPhotoLocation(cameraJpeg({ lat: -33.5, lng: -70.25 })).place).toEqual({
      lat: -33.5,
      lng: -70.25,
    });
  });

  it('takes no time from a camera clock that says an impossible one', () => {
    for (const taken of ['2026:09:21 24:00:00', '2026:09:21 13:60:00', '2026:13:01 10:00:00']) {
      expect(scrubPhotoLocation(cameraJpeg({ ...PLACE, taken })).takenAt).toBeNull();
    }
  });

  it('gives no place from a camera block it cannot read, and drops the block', () => {
    const file = cameraJpeg(PLACE);
    // The GPS pointer now points far outside the block.
    file.writeUInt32LE(9_000_000, file.indexOf('Exif') + 6 + 30);
    const done = scrubPhotoLocation(file);
    expect(done.place).toBeNull();
    expect(has(done.bytes, 'Exif')).toBe(false);
  });
});

describe('a PNG as it is kept', () => {
  it('keeps the picture and drops camera, text (compressed or not) and what follows', () => {
    const file = Buffer.concat([
      withChunks(
        pngChunk('eXIf', exifBlock(PLACE)),
        pngChunk('zTXt', Buffer.concat([Buffer.from('XML:com.adobe.xmp\0\0'), deflateSync('GPS')])),
        pngChunk('tEXt', Buffer.from('Author\0Demo Owner')),
      ),
      Buffer.from('a trailer with a place in it'),
    ]);
    const done = scrubPhotoLocation(file);
    expect(done.place!.lat).toBeCloseTo(PLACE.lat, 4);
    expect(pngChunks(done.bytes!)!.map((c) => c.type)).toEqual(['IHDR', 'IDAT', 'IEND']);
    expect(has(done.bytes, 'trailer')).toBe(false);
  });

  it('leaves a picture that has nothing else exactly as it was', () => {
    expect(scrubPhotoLocation(PICTURE)).toMatchObject({ changed: false, place: null });
  });

  it('refuses one that is cut off', () => {
    expect(scrubPhotoLocation(PICTURE.subarray(0, PICTURE.length - 8)).bytes).toBeNull();
  });

  it('can be told from another by its pixels', () => {
    const one = stampPng(PICTURE, 'an invented note');
    expect(has(pngPixels(one), 'an invented note')).toBe(true);
    expect(scrubPhotoLocation(one).changed).toBe(false);
    expect(crc32(Buffer.from('invented'))).toBe(zlibCrc32(Buffer.from('invented')) >>> 0);
  });
});

describe('a WebP as it is kept', () => {
  const frame = Buffer.from('invented frame');

  it('keeps the frame and drops EXIF, XMP and what follows', () => {
    const flags = Buffer.from([0x0c, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const file = Buffer.concat([
      webp(
        ['VP8X', flags],
        ['VP8 ', frame],
        ['EXIF', exifBlock(PLACE)],
        ['XMP ', Buffer.from('<rdf:RDF>GPS</rdf:RDF>')],
      ),
      Buffer.from('trailer'),
    ]);
    const done = scrubPhotoLocation(file);
    expect(done.place).not.toBeNull();
    expect(Buffer.from(done.bytes!)).toEqual(webp(['VP8X', Buffer.alloc(10)], ['VP8 ', frame]));
  });

  it('refuses one without a picture or cut off', () => {
    expect(scrubPhotoLocation(webp(['EXIF', exifBlock(PLACE)])).bytes).toBeNull();
    const file = webp(['VP8 ', frame]);
    expect(scrubPhotoLocation(file.subarray(0, file.length - 4)).bytes).toBeNull();
  });
});

describe('a PDF as it is kept', () => {
  it('has its embedded photo’s GPS zeroed and a GPS XMP packet spaced out, in the same length', () => {
    const file = Buffer.concat([
      Buffer.from('%PDF-1.4 stream '),
      cameraJpeg(PLACE),
      Buffer.from(' <x:xmpmeta>GPS</x:xmpmeta> <rdf:RDF>GPS</rdf:RDF> /Author (Demo Vendor)'),
    ]);
    const done = scrubPhotoLocation(file);
    expect(done.bytes!.length).toBe(file.length);
    expect(done.place).not.toBeNull();
    expect(scrubPhotoLocation(done.bytes!).place).toBeNull();
    expect(has(done.bytes, 'GPS')).toBe(false);
    // What the issuer put in the document stays: an invoice may be signed.
    expect(has(done.bytes, 'Demo Vendor')).toBe(true);
  });

  it('is left exactly as it was when there is nothing to take out', () => {
    const file = Buffer.from('%PDF-1.4 an invented bill');
    expect(scrubPhotoLocation(file)).toMatchObject({ changed: false, place: null, takenAt: null });
  });
});

/** `count` camera headers that all point at one directory of `entries` empty entries. */
function sharedDirectory(count: number, entries: number): Buffer {
  const headers = Buffer.alloc(count * 14);
  const directory = headers.length;
  for (let i = 0; i < count; i += 1) {
    headers.write('Exif\0\0II*\0', i * 14, 'latin1');
    headers.writeUInt32LE(directory - (i * 14 + 6), i * 14 + 10);
  }
  const table = Buffer.alloc(2 + entries * 12 + 4);
  table.writeUInt16LE(entries, 0);
  return Buffer.concat([headers, table]);
}

const tally = (): ScrubWork => ({ blocks: 0, entries: 0, searched: 0 });
const PDF = Buffer.from('%PDF-1.4 ');

describe('a file built to be expensive to read', () => {
  it('is refused before a huge directory is walked', () => {
    // Few enough blocks to be let through, so it is the directory itself that is refused.
    const few = tally();
    expect(
      scrubPhotoLocation(Buffer.concat([PDF, sharedDirectory(3, 65_535)]), few).bytes,
    ).toBeNull();
    expect(few.entries).toBe(0);
    const work = tally();
    const file = Buffer.concat([PDF, sharedDirectory(2_000, 65_535)]);
    expect(scrubPhotoLocation(file, work).bytes).toBeNull();
    expect(work.entries).toBeLessThanOrEqual(MAX_DIRECTORY_ENTRIES);
    expect(work.blocks).toBeLessThanOrEqual(MAX_CAMERA_BLOCKS);
    expect(work.searched).toBeLessThanOrEqual(2 * file.length);
  });

  it('reads a directory once, and refuses past the number of camera blocks a file can hold', () => {
    const work = tally();
    expect(scrubPhotoLocation(sharedDirectory(2_000, 100), work).bytes).toBeNull();
    expect(work).toMatchObject({ blocks: MAX_CAMERA_BLOCKS });
    // Refused while the blocks were still being counted, or after one reading of the directory.
    expect(work.entries).toBeLessThanOrEqual(100);
    const within = tally();
    scrubPhotoLocation(sharedDirectory(MAX_CAMERA_BLOCKS, 100), within);
    expect(within.entries).toBe(100);
  });

  it('is not one of many pages: a PDF of twenty scans is stored, each without its place', () => {
    const pages = Array.from({ length: 20 }, () => cameraJpeg(PLACE));
    const work = tally();
    const done = scrubPhotoLocation(Buffer.concat([PDF, ...pages]), work);
    expect(done.bytes).not.toBeNull();
    expect(done.place).not.toBeNull();
    expect(work.blocks).toBe(20);
    expect(scrubPhotoLocation(done.bytes!).place).toBeNull();
  });

  it('is refused for more XMP packets than a file has, having searched each only to its end', () => {
    const many = Buffer.concat([PDF, Buffer.from('<rdf:RDF></rdf:RDF>'.repeat(20_000))]);
    const work = tally();
    expect(scrubPhotoLocation(many, work).bytes).toBeNull();
    expect(work.searched).toBeLessThanOrEqual(5 * many.length);
    const allowed = Buffer.concat([
      PDF,
      Buffer.from('<rdf:RDF></rdf:RDF>'.repeat(MAX_XMP_PACKETS)),
      Buffer.alloc(100_000),
    ]);
    const fine = tally();
    expect(scrubPhotoLocation(allowed, fine)).toMatchObject({ changed: false });
    // A search for GPS that ran to the end from every packet would be hundreds of times this.
    expect(fine.searched).toBeLessThanOrEqual(5 * allowed.length);
  });

  it('is refused for GPS values laid over one another', () => {
    const block = Buffer.alloc(26 + 2 + 100 * 12 + 4);
    block.write('II*\0', 0, 'latin1');
    block.writeUInt32LE(8, 4);
    block.writeUInt16LE(1, 8);
    block.writeUInt16LE(0x8825, 10);
    block.writeUInt16LE(4, 12);
    block.writeUInt32LE(1, 14);
    block.writeUInt32LE(26, 18);
    block.writeUInt16LE(100, 26);
    for (let i = 0; i < 100; i += 1) {
      const at = 28 + i * 12;
      block.writeUInt16LE(99, at);
      block.writeUInt16LE(1, at + 2);
      block.writeUInt32LE(1_000, at + 4);
    }
    const marked = jpegSegment(0xe1, Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), block]));
    const file = Buffer.concat([
      cameraJpeg(PLACE).subarray(0, 2),
      marked,
      Buffer.from([0xff, 0xd9]),
    ]);
    expect(scrubPhotoLocation(file).bytes).toBeNull();
  });
});

describe('a block with no end of its own', () => {
  it('refuses a PDF whose GPS packet never closes, and leaves one without GPS alone', () => {
    const open = Buffer.from('%PDF-1.4 <rdf:RDF> then GPS somewhere later');
    expect(scrubPhotoLocation(open).bytes).toBeNull();
    const harmless = Buffer.from('%PDF-1.4 <rdf:RDF> and nothing of a place');
    expect(scrubPhotoLocation(harmless)).toMatchObject({ changed: false });
  });

  it('refuses a PDF with an unmarked camera block it cannot read, rather than blank to the end', () => {
    const file = Buffer.from('%PDF-1.4 Exif\0\0II*\0\xff\xff\xff\xff the rest of it', 'latin1');
    expect(scrubPhotoLocation(file).bytes).toBeNull();
  });

  it('keeps a picture that happens to hold such bytes, since it is rebuilt', () => {
    const file = cameraJpeg(PLACE, 'Exif\0\0II*\0\xff\xff\xff\xff');
    const done = scrubPhotoLocation(file);
    expect(done.bytes).not.toBeNull();
    expect(done.place).not.toBeNull();
  });
});

describe('a PNG’s small chunks', () => {
  it('keeps them only at the size their kind has, and always an empty end', () => {
    const chunks = pngChunks(PICTURE)!;
    const file = Buffer.concat([
      PNG_SIGNATURE,
      chunks[0]!.whole,
      pngChunk('gAMA', Buffer.from('owner name')),
      pngChunk('pHYs', Buffer.alloc(9)),
      chunks[1]!.whole,
      pngChunk('IEND', Buffer.from('a place')),
    ]);
    const done = scrubPhotoLocation(file);
    const kept = pngChunks(done.bytes!)!;
    expect(kept.map((c) => c.type)).toEqual(['IHDR', 'pHYs', 'IDAT', 'IEND']);
    expect(kept.at(-1)!.data).toHaveLength(0);
    expect(has(done.bytes, 'a place')).toBe(false);
  });
});

describe('a WebP animation', () => {
  it('drops what is in a frame besides its picture', () => {
    const chunk = (type: string, data: Buffer) => webp([type, data]).subarray(12);
    const header = Buffer.alloc(16);
    const frame = Buffer.concat([
      header,
      chunk('VP8 ', Buffer.from('pixels')),
      chunk('XMP ', Buffer.from('GPS')),
    ]);
    const done = scrubPhotoLocation(webp(['ANMF', frame]));
    expect(has(done.bytes, 'GPS')).toBe(false);
    expect(Buffer.from(done.bytes!)).toEqual(
      webp(['ANMF', Buffer.concat([header, chunk('VP8 ', Buffer.from('pixels'))])]),
    );
  });
});
