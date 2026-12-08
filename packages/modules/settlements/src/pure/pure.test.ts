import { describe, expect, it } from 'vitest';
import {
  accountingYearOf,
  deadlineState,
  itemWords,
  monthsBetween,
  nextAction,
  refuseActor,
  rupees,
  staleReasons,
  statementBody,
  weekday,
  workingDaysAfter,
} from './index';

describe('settlement stages', () => {
  const who = { personUserId: 'leaver', preparedBy: 'prep', verifiedBy: 'ver' };
  it('refuses the leaver, the preparer as verifier, and earlier actors as approver', () => {
    expect(refuseActor('prepare', 'leaver', who)).toBe('errors.settlements.ownSettlement');
    expect(refuseActor('verify', 'prep', who)).toBe('errors.settlements.verifierIsPreparer');
    expect(refuseActor('approve', 'prep', who)).toBe('errors.settlements.approverActedBefore');
    expect(refuseActor('approve', 'ver', who)).toBe('errors.settlements.approverActedBefore');
    expect(refuseActor('approve', 'hr', who)).toBeNull();
    expect(refuseActor('verify', 'other', who)).toBeNull();
  });
  it('names who acts next', () => {
    expect(nextAction('draft', false)?.action).toBe('prepare');
    expect(nextAction('verifying', false)?.action).toBe('verify');
    expect(nextAction('verified', false)?.action).toBe('approve');
    expect(nextAction('approved', false)?.action).toBe('pay');
    expect(nextAction('approved', true)).toBeNull();
    expect(nextAction('paid', false)).toBeNull();
  });
  it('tracks the deadline', () => {
    const base = { dueOn: '2026-09-21', paidOn: null };
    expect(deadlineState({ ...base, status: 'draft' }, '2026-09-20')).toBe('due');
    expect(deadlineState({ ...base, status: 'draft' }, '2026-09-21')).toBe('due_today');
    expect(deadlineState({ ...base, status: 'approved' }, '2026-09-22')).toBe('overdue');
    expect(deadlineState({ ...base, status: 'paid', paidOn: '2026-09-21' }, '2026-10-01')).toBe(
      'paid_on_time',
    );
    expect(deadlineState({ ...base, status: 'paid', paidOn: '2026-09-30' }, '2026-10-01')).toBe(
      'paid_late',
    );
    expect(deadlineState({ ...base, status: 'cancelled' }, '2026-10-01')).toBe('none');
  });
  it('names what changed since the draft was computed', () => {
    const fp = { v: 1 as const, pay: 'a', leave: 'b', policy: 'c', held: 'd', bonus: 'e' };
    expect(staleReasons(fp, fp)).toEqual([]);
    expect(staleReasons(fp, { ...fp, leave: 'x', held: 'y' })).toEqual([
      'leave_changed',
      'held_changed',
    ]);
    expect(staleReasons(null, fp)).toEqual([]);
  });
});

describe('dates', () => {
  it('counts working days past weekly offs and holidays', () => {
    expect(weekday('2026-09-18')).toBe(5); // Friday
    expect(weekday('2026-09-20')).toBe(7); // Sunday
    expect(workingDaysAfter('2026-09-18', 2, [7], new Set())).toBe('2026-09-21');
    expect(workingDaysAfter('2026-09-18', 2, [6, 7], new Set(['2026-09-21']))).toBe('2026-09-23');
    expect(workingDaysAfter('2026-09-18', 0, [7], new Set())).toBe('2026-09-18');
  });
  it('finds the accounting year and its months', () => {
    expect(accountingYearOf('2026-09-18', 4)).toEqual({ from: '2026-04-01', to: '2027-03-31' });
    expect(accountingYearOf('2027-02-01', 4)).toEqual({ from: '2026-04-01', to: '2027-03-31' });
    expect(accountingYearOf('2027-02-01', 1)).toEqual({ from: '2027-01-01', to: '2027-12-31' });
    expect(monthsBetween('2026-11-01', '2027-02-01')).toEqual([
      '2026-11-01',
      '2026-12-01',
      '2027-01-01',
      '2027-02-01',
    ]);
  });
});

describe('words and the statement', () => {
  it('words a settlement item for the payroll sheet', () => {
    expect(
      itemWords({
        label: 'settlement.item.encashment',
        labelParams: { leave: 'Earned leave', days: '12', part: 'exempt' },
      }),
    ).toBe('Leave encashment: Earned leave, 12 days (exempt)');
    expect(
      itemWords({ label: 'settlement.item.noticeRecovery', labelParams: { days: '20' } }),
    ).toBe('Notice not served: 20 days');
  });
  it('prints rupees with Indian grouping and escapes every value', () => {
    expect(rupees(12345678901n)).toBe('₹12,34,56,789.01');
    expect(rupees(-50n)).toBe('−₹0.50');
    const html = statementBody({
      reference: 'FNF-ABC123 (Sep 2026)',
      name: 'Invented <Person>',
      employeeCode: 'E-1',
      joiningDate: '2023-04-01',
      lastWorkingDay: '2026-09-18',
      reason: 'Resignation',
      service: '3 years 5 months 18 days',
      notice: '30 of 60 days served',
      earnings: [{ label: 'Basic', amount: 1800000n }],
      deductions: [{ label: 'Notice not served: 30 days', amount: 900000n }],
      held: [],
      gross: 1800000n,
      totalDeductions: 900000n,
      paidNow: 900000n,
      payable: 900000n,
      recoverable: 1200000n,
      net: -300000n,
      paidOn: '2026-09-30',
      notes: [],
    });
    expect(html).toContain('Invented &lt;Person&gt;');
    expect(html).toContain('Net amount you owe');
    expect(html).toContain('₹3,000.00');
    expect(html).toContain('18 Sep 2026');
  });
});
