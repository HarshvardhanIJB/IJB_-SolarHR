import { isValidSensitive } from '@solarhr/core';

/*
 * Invented identifiers for tests: format-valid numbers of people who do not exist. Aadhaar-style
 * numbers get their check digit from core's own checker.
 */

export function aadhaar(seed: number): string {
  const base = `9999${String(seed).padStart(7, '0')}`.slice(0, 11);
  for (let digit = 0; digit <= 9; digit++) {
    const candidate = `${base}${digit}`;
    if (isValidSensitive('aadhaar', candidate)) return candidate;
  }
  throw new Error('no check digit');
}

export const pan = (seed: number) =>
  `ZZZP${'ABCDEFGHJKLMNPQRSTUVWXYZ'[seed % 24]}${String(1000 + (seed % 9000))}${'ABCDEFGHJKLMNPQRSTUVWXYZ'[(seed * 7) % 24]}`;
export const uan = (seed: number) => `1000${String(seed).padStart(8, '0')}`;
export const esic = (seed: number) => `3100${String(seed).padStart(6, '0')}`;
export const account = (seed: number) => `5001${String(seed).padStart(8, '0')}`;
export const IFSC = 'DEMO0001234';

/** A small valid PDF-looking file for uploads (content checks look at the header only). */
export const tinyPdf = () =>
  Buffer.concat([Buffer.from('%PDF-1.4\n% invented document for tests\n'), Buffer.alloc(64, 32)]);

/** A valid 1×1 PNG. */
export const tinyPng = () =>
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64',
  );
