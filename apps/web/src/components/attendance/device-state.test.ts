import { describe, expect, it } from 'vitest';
import { canImport, type DryRunCounts } from './device-state';

const none: DryRunCounts = {
  toImport: 0,
  toConfirm: 0,
  unknown: [],
  closed: { reads: 0 },
  noEmployment: 0,
  outsideAccess: 0,
  held: 0,
};

describe('what a dry run lets the button do', () => {
  it('sends waiting reads to a second person even when none goes straight in', () => {
    expect(canImport({ ...none, toConfirm: 2 }, 'waiting')).toBe(true);
    expect(canImport({ ...none, toConfirm: 2 }, 'file')).toBe(true);
  });

  it('keeps a file’s waiting reads, and does nothing for waiting reads that still wait', () => {
    const unknown = { ...none, unknown: [{ reads: 1 }] };
    expect(canImport(unknown, 'file')).toBe(true);
    expect(canImport(unknown, 'waiting')).toBe(false);
    expect(canImport(none, 'file')).toBe(false);
    expect(canImport({ ...none, toImport: 1 }, 'waiting')).toBe(true);
  });
});
