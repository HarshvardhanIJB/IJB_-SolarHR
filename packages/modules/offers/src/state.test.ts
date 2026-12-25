import { describe, expect, it } from 'vitest';
import { OFFER_STATES as DB_STATES } from '@solarhr/db';
import {
  actionsFrom,
  addDays,
  canTransition,
  classifyBand,
  classifyBudget,
  daysBetween,
  diffVersions,
  exceptionFlags,
  isExpired,
  nextState,
  OFFER_ACTIONS,
  OFFER_STATES,
  remindersDue,
  submitProblems,
  type VersionContent,
} from './state';
import { formatAmount, formatDay, formatRupees } from './format';

describe('offer states and transitions', () => {
  it('lists the same states as the database', () => {
    expect([...OFFER_STATES]).toEqual([...DB_STATES]);
  });

  it('walks the happy path', () => {
    let state = 'draft' as (typeof OFFER_STATES)[number];
    for (const action of ['submit', 'approve', 'send', 'accept'] as const) {
      const next = nextState(state, action);
      expect(next, `${state} + ${action}`).not.toBeNull();
      state = next!;
    }
    expect(state).toBe('accepted');
  });

  it('refuses a move that is not listed', () => {
    expect(nextState('draft', 'accept')).toBeNull();
    expect(nextState('approved', 'accept')).toBeNull();
    expect(nextState('sent', 'submit')).toBeNull();
    expect(canTransition('declined', 'withdraw')).toBe(false);
    expect(canTransition('withdrawn', 'new_version')).toBe(false);
    expect(canTransition('accepted', 'withdraw')).toBe(false);
    expect(canTransition('pending_approval', 'withdraw')).toBe(false);
  });

  it('keeps a closed offer closed', () => {
    for (const closed of ['declined', 'withdrawn'] as const) {
      expect(actionsFrom(closed)).toEqual([]);
    }
  });

  it('withdrawing an accepted offer goes through a request, which can be turned down', () => {
    expect(nextState('accepted', 'request_withdrawal')).toBe('withdrawal_pending');
    expect(nextState('withdrawal_pending', 'approve_withdrawal')).toBe('withdrawn');
    expect(nextState('withdrawal_pending', 'reject_withdrawal')).toBe('accepted');
  });

  it('sends a returned proposal back to draft and starts new versions from the right states', () => {
    expect(nextState('pending_approval', 'send_back')).toBe('draft');
    expect(nextState('revision_requested', 'new_version')).toBe('draft');
    expect(nextState('expired', 'new_version')).toBe('draft');
    expect(nextState('rejected', 'new_version')).toBe('draft');
    expect(canTransition('sent', 'new_version')).toBe(false);
  });

  it('closes a no-show, which only an undo reopens', () => {
    expect(actionsFrom('did_not_join')).toEqual(['undo_did_not_join']);
  });

  it('every action leads somewhere from at least one state', () => {
    for (const action of OFFER_ACTIONS) {
      expect(
        OFFER_STATES.some((s) => canTransition(s, action)),
        action,
      ).toBe(true);
    }
  });
});

describe('band and budget exceptions', () => {
  const band = { minPaise: 600_000_00n, maxPaise: 900_000_00n };
  it('reads the place against a band, edges included', () => {
    expect(classifyBand(600_000_00n, band)).toBe('within');
    expect(classifyBand(900_000_00n, band)).toBe('within');
    expect(classifyBand(599_999_99n, band)).toBe('below');
    expect(classifyBand(900_000_01n, band)).toBe('above');
    expect(classifyBand(1n, null)).toBe('none');
  });

  it('judges the budget maximum always and the minimum only when declared', () => {
    expect(classifyBudget(1n, { minPaise: 0n, maxPaise: 900n })).toBe('within');
    expect(classifyBudget(899n, { minPaise: 900n, maxPaise: 1000n })).toBe('below');
    expect(classifyBudget(1001n, { minPaise: 900n, maxPaise: 1000n })).toBe('above');
    expect(classifyBudget(1000n, { minPaise: 900n, maxPaise: 1000n })).toBe('within');
    expect(classifyBudget(5n, null)).toBe('none');
  });

  it('marks an exception for any place outside, and none for within or unknown', () => {
    expect(exceptionFlags({ bandState: 'above', budgetState: 'within' })).toEqual({
      bandException: true,
      budgetException: false,
    });
    expect(exceptionFlags({ bandState: 'within', budgetState: 'below' })).toEqual({
      bandException: false,
      budgetException: true,
    });
    expect(exceptionFlags({ bandState: 'none', budgetState: 'none' })).toEqual({
      bandException: false,
      budgetException: false,
    });
  });

  const base = {
    wageOk: true,
    hasStructure: true,
    hasLocation: true,
    flags: { bandException: false, budgetException: false },
    reason: null,
    joiningDate: '2030-06-03',
    validUntil: '2030-05-20',
    today: '2030-05-01',
  };
  it('lets a clean proposal through', () => {
    expect(submitProblems(base)).toEqual([]);
  });
  it('never lets a proposal that fails the wage rule through, reason or not', () => {
    expect(submitProblems({ ...base, wageOk: false })).toEqual(['wage_rule']);
    expect(
      submitProblems({
        ...base,
        wageOk: false,
        flags: { bandException: true, budgetException: false },
        reason: 'A long enough reason for the exception.',
      }),
    ).toEqual(['wage_rule']);
  });
  it('wants the place of work to submit, and says so alongside the other problems', () => {
    expect(submitProblems({ ...base, hasLocation: false })).toEqual(['no_location']);
    expect(submitProblems({ ...base, hasLocation: false, wageOk: false })).toEqual([
      'no_location',
      'wage_rule',
    ]);
  });
  it('lets an exception through only with a written reason', () => {
    const flags = { bandException: true, budgetException: true };
    expect(submitProblems({ ...base, flags })).toEqual(['exception_reason_required']);
    expect(submitProblems({ ...base, flags, reason: 'too short' })).toEqual([
      'exception_reason_required',
    ]);
    expect(
      submitProblems({ ...base, flags, reason: 'Scarce skill; matches the best offer we lost.' }),
    ).toEqual([]);
  });
  it('checks the dates against the organisation date it is given', () => {
    expect(
      submitProblems({ ...base, joiningDate: '2030-04-30', validUntil: '2030-04-29' }),
    ).toEqual(['joining_in_past', 'validity_in_past']);
    expect(submitProblems({ ...base, validUntil: '2030-06-04' })).toEqual([
      'validity_after_joining',
    ]);
  });
});

describe('what changed between versions', () => {
  const v1: VersionContent = {
    annualPayPaise: 800_000_00n,
    currentPayPaise: 600_000_00n,
    structureVersionId: 's1',
    joiningDate: '2030-06-03',
    validUntil: '2030-05-20',
    locationId: 'l1',
    bandException: false,
    budgetException: false,
  };
  const labels = {
    location: (id: string | null) => (id === 'l2' ? 'Pune' : id === 'l1' ? 'Ahmedabad' : null),
    structure: (id: string) => `Structure ${id}`,
  };
  it('has nothing to compare for the first version', () => {
    expect(diffVersions(null, v1, labels)).toEqual([]);
  });
  it('says which way pay moved and never carries an amount', () => {
    const changes = diffVersions(v1, { ...v1, annualPayPaise: 850_000_00n }, labels);
    expect(changes).toEqual([{ field: 'annualPay', direction: 'up' }]);
    expect(JSON.stringify(changes)).not.toMatch(/\d{6}/);
    expect(diffVersions(v1, { ...v1, annualPayPaise: 700_000_00n }, labels)[0]).toEqual({
      field: 'annualPay',
      direction: 'down',
    });
  });
  it('shows before and after for the plain fields', () => {
    const changes = diffVersions(
      v1,
      { ...v1, joiningDate: '2030-06-10', locationId: 'l2', bandException: true },
      labels,
    );
    expect(changes).toContainEqual({ field: 'joiningDate', from: '2030-06-03', to: '2030-06-10' });
    expect(changes).toContainEqual({ field: 'location', from: 'Ahmedabad', to: 'Pune' });
    expect(changes).toContainEqual({ field: 'exception', from: 'none', to: 'band' });
  });
  it('is empty when nothing changed', () => {
    expect(diffVersions(v1, { ...v1 }, labels)).toEqual([]);
  });
});

describe('expiry and reminders', () => {
  it('is valid through the validity date and expired the day after', () => {
    expect(isExpired('2030-05-20', '2030-05-20')).toBe(false);
    expect(isExpired('2030-05-20', '2030-05-21')).toBe(true);
  });
  it('counts days without clocks', () => {
    expect(daysBetween('2030-05-20', '2030-05-23')).toBe(3);
    expect(addDays('2030-02-27', 3)).toBe('2030-03-02');
  });
  const leads = [3, 1];
  it('sends nothing before the first lead time', () => {
    expect(
      remindersDue({ validUntil: '2030-05-20', today: '2030-05-10', leads, handled: [] }),
    ).toEqual({
      send: null,
      handle: [],
    });
  });
  it('sends the reminder when a lead time is reached, once', () => {
    const first = remindersDue({
      validUntil: '2030-05-20',
      today: '2030-05-17',
      leads,
      handled: [],
    });
    expect(first).toEqual({ send: 3, handle: [3] });
    const again = remindersDue({
      validUntil: '2030-05-20',
      today: '2030-05-17',
      leads,
      handled: [3],
    });
    expect(again).toEqual({ send: null, handle: [] });
    const later = remindersDue({
      validUntil: '2030-05-20',
      today: '2030-05-19',
      leads,
      handled: [3],
    });
    expect(later).toEqual({ send: 1, handle: [1] });
  });
  it('a late run sends one reminder and marks the skipped one handled', () => {
    const plan = remindersDue({
      validUntil: '2030-05-20',
      today: '2030-05-20',
      leads,
      handled: [],
    });
    expect(plan.send).toBe(1);
    expect(plan.handle.sort()).toEqual([1, 3]);
  });
  it('sends none once expired', () => {
    expect(
      remindersDue({ validUntil: '2030-05-20', today: '2030-05-21', leads, handled: [] }),
    ).toEqual({
      send: null,
      handle: [],
    });
  });
});

describe('rupee text', () => {
  it('groups in lakhs and crores', () => {
    expect(formatRupees(0n)).toBe('₹ 0');
    expect(formatRupees(123_00n)).toBe('₹ 123');
    expect(formatRupees(12_345_00n)).toBe('₹ 12,345');
    expect(formatRupees(8_00_000_00n)).toBe('₹ 8,00,000');
    expect(formatRupees(1_23_45_678_90n)).toBe('₹ 1,23,45,678.90');
    expect(formatAmount(8_00_000_00n)).toBe('8,00,000');
    expect(formatRupees(5n)).toBe('₹ 0.05');
  });
  it('writes days as dd Mon yyyy', () => {
    expect(formatDay('2030-06-03')).toBe('03 Jun 2030');
  });
});
