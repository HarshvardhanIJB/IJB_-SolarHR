import { describe, expect, it } from 'vitest';
import { pickVerification, type VerifyCandidate } from './verification';

const candidate = (
  id: string,
  over: Partial<VerifyCandidate> & { work?: number } = {},
): VerifyCandidate => ({
  periodId: id,
  legalEntityId: `entity-${id}`,
  from: '2026-10-26',
  to: '2026-11-25',
  cutOffDate: '2026-11-30',
  status: 'open',
  group: { confirmed: 0, stale: 0, unconfirmed: over.work ?? 3, total: 3 },
  blocked: null,
  ...over,
});

describe('which verification the Team page shows', () => {
  it('shows nothing when the viewer leads nobody, and the one there is when there is one', () => {
    expect(pickVerification([])).toBeNull();
    expect(pickVerification([candidate('a')])?.periodId).toBe('a');
  });

  it('prefers the period with people still to confirm, then the earliest cut-off', () => {
    const done = candidate('done', { work: 0 });
    const later = candidate('later', { cutOffDate: '2026-12-05' });
    const sooner = candidate('sooner', { cutOffDate: '2026-11-30' });
    expect(pickVerification([done, later, sooner])?.periodId).toBe('sooner');
    expect(
      pickVerification([
        candidate('x', { group: { confirmed: 0, stale: 2, unconfirmed: 0, total: 3 } }),
        done,
      ])?.periodId,
    ).toBe('x');
  });

  it('when nobody has work left, shows the most recent period; equal ones keep the given order', () => {
    const older = candidate('older', { work: 0, from: '2026-09-26' });
    const newer = candidate('newer', { work: 0, from: '2026-10-26' });
    expect(pickVerification([older, newer])?.periodId).toBe('newer');
    expect(pickVerification([candidate('first'), candidate('second')])?.periodId).toBe('first');
  });
});
