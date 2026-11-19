import { describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import {
  assertSafeWorkbookFile,
  isMaskedValue,
  looksLikeFormula,
  maskForExport,
  neutralizeCell,
  unneutralizeCell,
} from './safety';
import { rupeesToPaise } from './validate';

describe('formula injection', () => {
  it.each(['=1+1', '+1+1', '-2+3', '@SUM(A1)', '\t=1', '\r=1', '=HYPERLINK("http://evil","x")'])(
    'neutralises %j on export',
    (value) => {
      const safe = neutralizeCell(value);
      expect(safe).toBe(`'${value}`);
      expect(unneutralizeCell(safe)).toBe(value);
    },
  );
  it('leaves ordinary text alone', () => {
    for (const value of ['Engineering', '12-34', 'a=b', "'quoted", ''])
      expect(neutralizeCell(value)).toBe(value);
    expect(unneutralizeCell("'quoted")).toBe("'quoted");
  });
  it('recognises text that starts like a formula', () => {
    expect(looksLikeFormula('=SUM(1)')).toBe(true);
    expect(looksLikeFormula('  @x')).toBe(true);
    expect(looksLikeFormula('+91 90000 00000')).toBe(false);
  });
});

describe('masking', () => {
  it('masks all but the last four characters and recognises masked values', () => {
    expect(maskForExport('ABCDE1234F')).toBe('XXXXXX234F');
    expect(isMaskedValue('XXXXXX234F')).toBe(true);
    expect(isMaskedValue('ABCDE1234F')).toBe(false);
    expect(isMaskedValue(maskForExport('123'))).toBe(true);
  });
});

describe('money', () => {
  it('parses rupees to integer paise without floats', () => {
    expect(rupeesToPaise('1,23,456.7')).toBe(12345670n);
    expect(rupeesToPaise(100)).toBe(10000n);
    expect(rupeesToPaise('0.05')).toBe(5n);
    expect(rupeesToPaise('1.234')).toBeUndefined();
    expect(rupeesToPaise('abc')).toBeUndefined();
  });
});

describe('file limits', () => {
  const limits = { maxFileBytes: 1024 * 1024 };
  it('refuses empty, oversize and non-zip files', () => {
    expect(() => assertSafeWorkbookFile(new Uint8Array(), limits)).toThrow();
    expect(() => assertSafeWorkbookFile(new Uint8Array(2 * 1024 * 1024), limits)).toThrow();
    expect(() =>
      assertSafeWorkbookFile(Buffer.from('plain text, not a workbook'), limits),
    ).toThrow();
  });
  it('refuses a zip that claims to expand far beyond the limit', async () => {
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet('Data').addRow(['a']);
    const bytes = Buffer.from(await workbook.xlsx.writeBuffer());
    expect(() => assertSafeWorkbookFile(bytes, limits)).not.toThrow();
    // Patch the first central-directory entry to claim a 4 GB uncompressed size.
    let eocd = bytes.length - 22;
    while (bytes.readUInt32LE(eocd) !== 0x06054b50) eocd--;
    const entry = bytes.readUInt32LE(eocd + 16);
    bytes.writeUInt32LE(0xf0000000, entry + 24);
    expect(() => assertSafeWorkbookFile(bytes, limits)).toThrow();
  });
});
