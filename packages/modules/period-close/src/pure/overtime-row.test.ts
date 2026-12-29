import { describe, expect, it } from 'vitest';
import { needsOvertimeRow, recomputedStatus } from './overtime';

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

describe('a month worked out again', () => {
  const base = { wasRejected: true, requiresApproval: true, bindingStatutoryMinutes: 0 };

  it('never turns a rejection into an approval by itself', () => {
    expect(recomputedStatus({ ...base, countedMinutes: 120 })).toBe('pending');
    expect(recomputedStatus({ ...base, countedMinutes: 120, requiresApproval: false })).toBe(
      'pending',
    );
    // The company count gone to nothing: the rejection stands.
    expect(recomputedStatus({ ...base, countedMinutes: 0, requiresApproval: false })).toBe(
      'rejected',
    );
    expect(recomputedStatus({ ...base, countedMinutes: 0, bindingStatutoryMinutes: 480 })).toBe(
      'pending',
    );
  });

  it('is pending or approved as the policy says where nothing was rejected', () => {
    const fresh = { ...base, wasRejected: false, countedMinutes: 120 };
    expect(recomputedStatus(fresh)).toBe('pending');
    expect(recomputedStatus({ ...fresh, requiresApproval: false })).toBe('approved');
  });
});
