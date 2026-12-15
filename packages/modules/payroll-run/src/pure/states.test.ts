import { describe, expect, it } from 'vitest';
import {
  MOVES,
  RUN_STATUSES,
  canMove,
  canRecompute,
  isEditable,
  isFrozen,
  refuseActor,
  stageOf,
} from './states';

describe('run states', () => {
  it('moves forward one stage at a time and back to draft until it is locked', () => {
    expect(canMove('draft', 'verifying')).toBe(true);
    expect(canMove('verifying', 'approving')).toBe(true);
    expect(canMove('approving', 'approved')).toBe(true);
    expect(canMove('approved', 'locked')).toBe(true);
    expect(canMove('locked', 'paid')).toBe(true);
    for (const back of ['verifying', 'approving', 'approved'] as const)
      expect(canMove(back, 'draft')).toBe(true);
    // No skipping, no going back from lock, no way out of paid or cancelled.
    expect(canMove('draft', 'approving')).toBe(false);
    expect(canMove('draft', 'locked')).toBe(false);
    expect(canMove('verifying', 'locked')).toBe(false);
    expect(canMove('locked', 'draft')).toBe(false);
    expect(canMove('locked', 'approved')).toBe(false);
    expect(MOVES.paid).toEqual([]);
    expect(MOVES.cancelled).toEqual([]);
    expect(canMove('verifying', 'cancelled')).toBe(false);
    expect(canMove('draft', 'cancelled')).toBe(true);
  });

  it('allows editing and recompute in draft only, and freezes a locked or paid run', () => {
    for (const s of RUN_STATUSES) {
      expect(isEditable(s)).toBe(s === 'draft');
      expect(canRecompute(s)).toBe(s === 'draft');
      expect(isFrozen(s)).toBe(s === 'locked' || s === 'paid');
    }
  });

  it('places each status on the five-stage rail', () => {
    expect(stageOf('draft').index).toBe(0);
    expect(stageOf('verifying').stage).toBe('verify');
    expect(stageOf('approving').stage).toBe('approve');
    expect(stageOf('approved').stage).toBe('lock');
    expect(stageOf('locked').stage).toBe('pay');
    expect(stageOf('paid').index).toBeGreaterThan(stageOf('locked').index);
  });
});

describe('who may act', () => {
  const who = { preparedBy: 'p', verifiedBy: 'v', approvedBy: 'a', lockedBy: 'l' };

  it('keeps preparer, verifier and approver three different people', () => {
    expect(refuseActor('verify', 'p', who)).toBe('errors.payrollRun.stage.verifierIsPreparer');
    expect(refuseActor('verify', 'v', who)).toBeNull();
    expect(refuseActor('approve', 'p', who)).toBe('errors.payrollRun.stage.approverActedBefore');
    expect(refuseActor('approve', 'v', who)).toBe('errors.payrollRun.stage.approverActedBefore');
    expect(refuseActor('approve', 'a', who)).toBeNull();
  });

  it('keeps nobody on two consecutive stages', () => {
    expect(refuseActor('lock', 'a', who)).toBe('errors.payrollRun.stage.lockerIsApprover');
    expect(refuseActor('lock', 'p', who)).toBeNull();
    expect(refuseActor('pay', 'l', who)).toBe('errors.payrollRun.stage.payerIsLocker');
    expect(refuseActor('pay', 'a', who)).toBeNull();
  });

  it('never lets a person paid after exit in the run take it through any stage (WP-39)', () => {
    const paying = { ...who, paidAfterExit: ['d'] };
    for (const action of ['send', 'verify', 'approve', 'lock', 'pay'] as const) {
      expect(refuseActor(action, 'd', paying)).toBe('errors.payrollRun.stage.ownPayment');
      expect(refuseActor(action, 'x', paying)).toBeNull();
    }
    // Without anyone paid after exit nothing changes (a regular run's rules as before).
    expect(refuseActor('send', 'p', who)).toBeNull();
    expect(refuseActor('approve', 'a', { ...who, paidAfterExit: [] })).toBeNull();
  });

  it('does not refuse anyone before the earlier stages have acted', () => {
    const none = { preparedBy: null, verifiedBy: null, approvedBy: null, lockedBy: null };
    expect(refuseActor('approve', 'x', none)).toBeNull();
    expect(refuseActor('lock', 'x', none)).toBeNull();
  });
});
