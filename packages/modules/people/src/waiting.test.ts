import { describe, expect, it } from 'vitest';
import { nobodyAssigned, type WaitingDetail } from './waiting';

const detail = (
  assignments: WaitingDetail['assignments'],
  status = 'pending',
  round = 1,
): WaitingDetail => ({
  request: { status, round },
  steps: [
    { id: 'old', round: 1, status: round === 1 ? 'active' : 'skipped' },
    { id: 'new', round: 2, status: round === 2 ? 'active' : 'waiting' },
  ],
  assignments,
});

describe('a request nobody is there to decide', () => {
  it('is one whose waiting step has no pending approver', () => {
    expect(nobodyAssigned(detail([]))).toBe(true);
    expect(nobodyAssigned(detail([{ requestStepId: 'old', status: 'reassigned' }]))).toBe(true);
    // An approver of an earlier round does not count for the round now waiting.
    expect(
      nobodyAssigned(detail([{ requestStepId: 'old', status: 'pending' }], 'pending', 2)),
    ).toBe(true);
  });

  it('is not one with an approver, nor one that is no longer waiting', () => {
    expect(nobodyAssigned(detail([{ requestStepId: 'old', status: 'pending' }]))).toBe(false);
    expect(nobodyAssigned(detail([], 'sent_back'))).toBe(false);
    expect(nobodyAssigned(detail([], 'approved'))).toBe(false);
  });
});
