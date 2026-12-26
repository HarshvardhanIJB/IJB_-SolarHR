import { describe, expect, it } from 'vitest';
import { pickForRun } from './document-layouts';

/* Which version a run's register is issued in: what was approved by the time it was locked. */
describe('the layout a locked run’s register is issued in', () => {
  const version = (id: string, effectiveFrom: string, decided: string) => ({
    id,
    legalEntityId: null,
    effectiveFrom,
    decidedAt: new Date(decided),
  });
  const run = {
    legalEntityId: 'entity',
    periodTo: '2026-08-31',
    lockedAt: new Date('2026-09-03T10:00:00Z'),
  };
  const before = version('before', '2026-04-01', '2026-08-01T10:00:00Z');
  const after = version('after', '2026-04-01', '2026-09-10T10:00:00Z');
  const datedBack = version('dated back', '2026-07-01', '2026-10-01T10:00:00Z');

  it('leaves out what was approved after the lock, however it is dated', () => {
    expect(pickForRun([before, after, datedBack], run)?.id).toBe('before');
    expect(pickForRun([after, datedBack], run)).toBeNull();
  });

  it('takes what was approved by the lock, for the run’s month', () => {
    const later = version('later month', '2026-09-01', '2026-08-02T10:00:00Z');
    expect(pickForRun([before, later], run)?.id).toBe('before');
    expect(pickForRun([after], { ...run, lockedAt: new Date('2026-09-11T00:00:00Z') })?.id).toBe(
      'after',
    );
  });
});
