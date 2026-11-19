import { ValidationError } from '../errors';

/*
 * Spreadsheet safety. Formulas are never evaluated: formula cells are rejected on import and
 * cells that could become formulas are neutralised on export (CSV/Excel injection). Uploads are
 * limited in size, rows, columns and decompressed size.
 */

const FORMULA_START = /^[=+\-@\t\r]/;

/** Export: prefix with an apostrophe so spreadsheet software shows text, never a formula. */
export function neutralizeCell(value: string): string {
  return FORMULA_START.test(value) ? `'${value}` : value;
}

/** Import: undo `neutralizeCell` (an escaped value comes back as it was). */
export function unneutralizeCell(value: string): string {
  return /^'[=+\-@\t\r]/.test(value) ? value.slice(1) : value;
}

/** Characters that start a formula in a spreadsheet and never belong in master data. */
export function looksLikeFormula(value: string): boolean {
  return /^[=@]/.test(value.trimStart());
}

const MASK = /^X{2,}[A-Za-z0-9]{0,4}$/;

/** Masks a sensitive value for export: all but the last four characters become X. */
export function maskForExport(value: string): string {
  const keep = value.length > 6 ? 4 : 0;
  return `${'X'.repeat(Math.max(value.length - keep, 4))}${keep ? value.slice(-keep) : ''}`;
}

export function isMaskedValue(value: string): boolean {
  return MASK.test(value);
}

/** Refuses oversize files and zip bombs before any parsing: checks the zip directory. */
export function assertSafeWorkbookFile(bytes: Uint8Array, limits: { maxFileBytes: number }): void {
  if (bytes.length === 0) throw new ValidationError('errors.excel.emptyFile');
  if (bytes.length > limits.maxFileBytes) throw new ValidationError('errors.excel.fileTooLarge');
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length);
  if (buffer.readUInt32LE(0) !== 0x04034b50) throw new ValidationError('errors.excel.notAWorkbook');
  // End of central directory record: last 22+ bytes.
  let eocd = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65_557); i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ValidationError('errors.excel.notAWorkbook');
  const entries = buffer.readUInt16LE(eocd + 10);
  if (entries > 200) throw new ValidationError('errors.excel.notAWorkbook');
  let offset = buffer.readUInt32LE(eocd + 16);
  let total = 0;
  for (let i = 0; i < entries; i++) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50)
      throw new ValidationError('errors.excel.notAWorkbook');
    total += buffer.readUInt32LE(offset + 24);
    offset +=
      46 +
      buffer.readUInt16LE(offset + 28) +
      buffer.readUInt16LE(offset + 30) +
      buffer.readUInt16LE(offset + 32);
  }
  if (total > limits.maxFileBytes * 20) throw new ValidationError('errors.excel.fileTooLarge');
}
