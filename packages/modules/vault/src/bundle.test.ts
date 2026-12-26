import { sha256Hex } from '@solarhr/core/storage';
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { makeBundle, pathNamer, splitIntoParts, type BundleFile, type BundleInfo } from './bundle';
import { csvCell } from './csv';

const info: BundleInfo = {
  title: 'File of an invented person',
  madeAt: '2026-12-25T10:00:00.000Z',
  requestedBy: 'Asha Demo',
  approvedBy: 'Ravi Demo',
  reason: 'Yearly audit',
  identifiers: 'masked',
  summary: [['Name', 'Asha Demo']],
  omitted: {},
  gone: 0,
  withheld: [
    { title: 'PAN card', typeName: 'Identity proof', group: 'identity', sha256: ['f'.repeat(64)] },
  ],
};

const file = (path: string, text: string): BundleFile => ({
  path,
  bytes: Buffer.from(text),
  group: 'identity',
  title: path,
  typeName: 'Test',
  documentId: null,
  version: 1,
  created: '2026-12-01',
  expires: '',
  signatures: ['Asha Demo, drawn, 2026-12-01'],
  note: '',
});

describe('export bundles', () => {
  it('lists every file with the hash of the bytes inside the zip', async () => {
    const files = [file('identity/a.pdf', 'first'), file('pay/b.pdf', 'second')];
    const { parts, entries } = await makeBundle(info, files, 1024);
    expect(parts).toHaveLength(1);
    const zip = await JSZip.loadAsync(parts[0]!.bytes);
    const index = JSON.parse(await zip.file('index.json')!.async('string')) as {
      files: { path: string; sha256: string; signatures: string[] }[];
    };
    expect(index.files.map((f) => f.path)).toEqual(files.map((f) => f.path));
    for (const listed of index.files) {
      const inside = await zip.file(listed.path)!.async('nodebuffer');
      expect(sha256Hex(inside)).toBe(listed.sha256);
      expect(listed.signatures).toEqual(['Asha Demo, drawn, 2026-12-01']);
    }
    expect(entries.map((e) => e.sha256)).toEqual(index.files.map((f) => f.sha256));
    const csv = await zip.file('index.csv')!.async('string');
    expect(csv).toContain(entries[1]!.sha256);
    // What a masked export leaves out is named, never carried.
    expect(csv).toContain('PAN card');
    expect(csv).toContain('withheld: holds identity or account numbers in full');
  });

  it('splits what is over the part size, with the one index in every part', async () => {
    const files = [
      file('a/1.txt', 'x'.repeat(60)),
      file('a/2.txt', 'y'.repeat(60)),
      file('a/3.txt', 'z'.repeat(500)),
    ];
    const { parts, entries } = await makeBundle(info, files, 100);
    expect(parts.map((p) => p.part)).toEqual([1, 2, 3]);
    expect(entries.map((e) => e.part)).toEqual([1, 2, 3]);
    for (const part of parts) {
      const zip = await JSZip.loadAsync(part.bytes);
      const index = JSON.parse(await zip.file('index.json')!.async('string')) as {
        parts: number;
        files: unknown[];
      };
      expect(index.parts).toBe(3);
      expect(index.files).toHaveLength(3);
      expect(
        Object.keys(zip.files).filter((name) => name.startsWith('a/') && !name.endsWith('/')),
      ).toHaveLength(1);
    }
  });

  it('fills parts in order and never leaves one empty', () => {
    expect(splitIntoParts([], 10)).toEqual([]);
    expect(splitIntoParts([4, 4, 4, 30, 1], 10)).toEqual([1, 1, 2, 3, 4]);
  });

  it('keeps names safe and different', () => {
    const name = pathNamer();
    expect(name('pay', '../../etc/passwd')).toBe('pay/_.._etc_passwd');
    expect(name('pay', 'Slip.pdf')).toBe('pay/Slip.pdf');
    expect(name('pay', 'slip.pdf')).toBe('pay/slip (2).pdf');
    expect(name('identity', 'प्रमाण पत्र.pdf')).toBe('identity/प्रमाण पत्र.pdf');
  });

  it('keeps the version and the extension of a long title', () => {
    const path = pathNamer()('pay', `${'a'.repeat(200)} v3.pdf`);
    expect(path).toBe(`pay/${'a'.repeat(90)} v3.pdf`);
  });

  it('never lets a cell start a formula', () => {
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell('plain')).toBe('plain');
  });
});
