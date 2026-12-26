import { describe, expect, it } from 'vitest';
import { matchesAccept } from './accept';

const pdf = { name: 'Aadhaar.PDF', type: 'application/pdf' };
const photo = { name: 'me.jpg', type: 'image/jpeg' };
const program = { name: 'setup.exe', type: 'application/x-msdownload' };

describe('matchesAccept', () => {
  it('takes anything when there is no list', () => {
    expect(matchesAccept(program)).toBe(true);
    expect(matchesAccept(program, '')).toBe(true);
  });
  it('matches extensions, types and families, whatever the case', () => {
    expect(matchesAccept(pdf, '.pdf,image/*')).toBe(true);
    expect(matchesAccept(pdf, 'application/pdf')).toBe(true);
    expect(matchesAccept(photo, '.pdf, image/*')).toBe(true);
  });
  it('refuses what is not listed', () => {
    expect(matchesAccept(program, '.pdf,image/*')).toBe(false);
    expect(matchesAccept(photo, 'application/pdf')).toBe(false);
  });
});
