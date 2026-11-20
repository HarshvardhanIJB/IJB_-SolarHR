import { describe, expect, it } from 'vitest';
import {
  actionsFrom,
  canTransition,
  isFinal,
  nextState,
  OPEN_STATES,
  requisitionActions,
  requisitionStates,
} from './state';
import { seatFlagOf } from './service';

describe('requisition states', () => {
  it('follows the documented path and refuses everything else', () => {
    expect(nextState('draft', 'submit')).toBe('submitted');
    expect(nextState('submitted', 'approve')).toBe('approved');
    expect(nextState('submitted', 'reject')).toBe('rejected');
    expect(nextState('submitted', 'send_back')).toBe('draft');
    expect(nextState('submitted', 'withdraw')).toBe('draft');
    expect(nextState('approved', 'hold')).toBe('on_hold');
    expect(nextState('on_hold', 'resume')).toBe('approved');
    expect(nextState('approved', 'fill')).toBe('filled');
    expect(nextState('on_hold', 'close')).toBe('closed');
    expect(nextState('draft', 'cancel')).toBe('cancelled');
    expect(() => nextState('draft', 'approve')).toThrow();
    expect(() => nextState('filled', 'cancel')).toThrow();
    expect(() => nextState('rejected', 'submit')).toThrow();
  });

  it('every final state accepts no action, and every action has a source state', () => {
    for (const state of requisitionStates.filter(isFinal)) {
      expect(actionsFrom(state)).toEqual([]);
    }
    for (const action of requisitionActions) {
      expect(requisitionStates.some((s) => canTransition(s, action))).toBe(true);
    }
  });

  it('a seat is occupied while the requisition is open, free once it is final', () => {
    expect([...OPEN_STATES].sort()).toEqual(['approved', 'draft', 'on_hold', 'submitted']);
    for (const state of requisitionStates) {
      expect(isFinal(state)).toBe(!OPEN_STATES.includes(state));
    }
  });
});

describe('seat flag of an approved requisition', () => {
  const approved = { state: 'approved', positionId: 'p', targetJoinDate: '2027-01-15' } as const;
  const holder = (endDate: string | null) =>
    ({
      status: 'active',
      holder: { endDate },
    }) as never;

  it('is quiet while the seat is vacant, or its holder leaves before the target date', () => {
    expect(seatFlagOf(approved, { status: 'active', holder: null })).toBeNull();
    expect(seatFlagOf(approved, holder('2026-12-31'))).toBeNull();
  });

  it('flags a seat that is held, frozen, closed or gone', () => {
    expect(seatFlagOf(approved, holder(null))).toBe('held');
    expect(seatFlagOf(approved, holder('2027-02-01'))).toBe('held');
    expect(seatFlagOf(approved, { status: 'frozen', holder: null })).toBe('frozen');
    expect(seatFlagOf(approved, { status: 'closed', holder: null })).toBe('closed');
    expect(seatFlagOf(approved, undefined)).toBe('missing');
  });

  it('only looks at approved or held requisitions', () => {
    expect(seatFlagOf({ ...approved, state: 'draft' }, holder(null))).toBeNull();
    expect(seatFlagOf({ ...approved, state: 'on_hold' }, holder(null))).toBe('held');
    expect(seatFlagOf({ ...approved, state: 'filled' }, holder(null))).toBeNull();
  });
});
