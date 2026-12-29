import { describe, expect, it } from 'vitest';
import { needsOvertimeRow } from './overtime';

const statutory = { minutes: 480, statutoryFloor: false, statutoryHours: false };
const none = { rawMinutes: 0, exempt: false, hasRow: false };

describe('who gets an overtime row', () => {
  it('is as before for someone eligible while nothing statutory binds', () => {
    expect(needsOvertimeRow({ ...none, statutory })).toBe(false);
    expect(needsOvertimeRow({ ...none, statutory: null })).toBe(false);
    expect(needsOvertimeRow({ ...none, rawMinutes: 30, statutory })).toBe(true);
  });

  it('counts statutory time alone only where the company has made it bind', () => {
    expect(needsOvertimeRow({ ...none, statutory: { ...statutory, statutoryFloor: true } })).toBe(
      true,
    );
    expect(needsOvertimeRow({ ...none, statutory: { ...statutory, statutoryHours: true } })).toBe(
      true,
    );
  });

  it('never makes one for an exempt person, and keeps one that exists', () => {
    expect(needsOvertimeRow({ ...none, rawMinutes: 30, exempt: true, statutory: null })).toBe(
      false,
    );
    expect(needsOvertimeRow({ ...none, hasRow: true, statutory: null })).toBe(true);
  });
});
