import { describe, expect, it } from 'vitest';
import {
  aggregateShown,
  fingerprintMonths,
  bonusPayer,
  exactRupees,
  accountingYearOf,
  deadlineState,
  itemWords,
  monthsBetween,
  nextAction,
  refuseActor,
  unpaidNext,
  rupees,
  STALE_STOPS_APPROVAL,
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
  it('compares pay without the declared tax set-up only for who may not read it', () => {
    const base = { v: 1 as const, leave: 'b', policy: 'c', held: 'd', bonus: 'e' };
    const stored = { ...base, pay: 'a', payOpen: 'o' };
    const unread = { ...base, pay: 'x', payOpen: 'o', declarationUnread: true };
    expect(staleReasons(stored, unread)).toEqual([]);
    expect(staleReasons(stored, { ...unread, payOpen: 'p' })).toEqual(['pay_changed']);
    expect(staleReasons(stored, { ...unread, declarationUnread: undefined })).toEqual([
      'pay_changed',
    ]);
    // Figures from before the second hash existed: refused, and recomputed once.
    expect(staleReasons({ ...base, pay: 'a' }, unread)).toEqual(['pay_changed']);
  });
  it('says of every stale reason whether it stops verification and approval', () => {
    // All of them, so a new one is a decision made here and not a default.
    expect(STALE_STOPS_APPROVAL).toEqual({
      pay_changed: true,
      leave_changed: true,
      policy_changed: true,
      held_changed: true,
      bonus_changed: true,
      assets_changed: false,
    });
  });
  it('is stale when the asset register’s approved recoveries change (WP-54)', () => {
    const fp = { v: 1 as const, pay: 'a', leave: 'b', policy: 'c', held: 'd', bonus: 'e' };
    // A fingerprint stored before the part existed matches a person with nothing to recover.
    expect(staleReasons(fp, { ...fp, assets: undefined })).toEqual([]);
    expect(staleReasons(fp, { ...fp, assets: 'h1' })).toEqual(['assets_changed']);
    expect(staleReasons({ ...fp, assets: 'h1' }, { ...fp, assets: 'h2' })).toEqual([
      'assets_changed',
    ]);
    expect(staleReasons({ ...fp, assets: 'h1' }, { ...fp, assets: 'h1' })).toEqual([]);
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
    expect(html).toContain('Net position: you owe');
    expect(html).toContain('Due from you separately (not deducted)');
    expect(html).toContain('₹3,000.00');
    expect(html).toContain('18 Sep 2026');
  });
});

describe('review fixes (WP-37)', () => {
  it('lets an approved settlement be reopened to draft, never a paid one', async () => {
    const { canMove } = await import('./index');
    expect(canMove('approved', 'draft')).toBe(true);
    expect(canMove('paid', 'draft')).toBe(false);
  });

  it('counts continuous service across a seat move, not across a rehire gap', async () => {
    const { continuousServiceStart } = await import('./index');
    const rows = [
      { id: 'a', start: '2015-01-01', end: '2018-06-30' }, // first stint (gratuity paid at exit)
      { id: 'b', start: '2019-01-01', end: '2022-09-30' }, // rehired after a 6-month gap
      { id: 'c', start: '2022-10-01', end: null }, // seat move: the day after b ends
      { id: 'd', start: '2031-01-01', end: null }, // never started by the date
    ];
    expect(continuousServiceStart(rows, 'c', '2026-11-30', null)).toEqual({
      start: '2019-01-01',
      chain: ['b', 'c'],
    });
    // A date of joining inside the chain wins; one from the earlier stint is ignored.
    expect(continuousServiceStart(rows, 'c', '2026-11-30', '2019-02-01')?.start).toBe('2019-02-01');
    expect(continuousServiceStart(rows, 'c', '2026-11-30', '2015-01-01')?.start).toBe('2019-01-01');
    // WP-55's link continues the service even when the dates do not touch.
    const linked = [
      { id: 'x', start: '2020-01-01', end: '2023-03-31', continuedBy: 'y' },
      { id: 'y', start: '2023-04-03', end: null },
    ];
    expect(continuousServiceStart(linked, 'y', '2026-11-30', null)?.start).toBe('2020-01-01');
    expect(continuousServiceStart(rows, 'd', '2026-11-30', null)).toBeNull();
  });

  it('keeps a date of joining inside the chain for a mover whose seats are folded (WP-55 follow-up)', async () => {
    const { continuousServiceStart } = await import('./index');
    // A mover after the fold: one span from the first seat, its own seat since the move.
    const mover = [{ id: 'live', start: '2020-01-01', end: null, seatStart: '2026-04-01' }];
    // The recorded date of joining between the first seat and the move wins, as before the fold.
    expect(continuousServiceStart(mover, 'live', '2026-11-30', '2020-03-01')?.start).toBe(
      '2020-03-01',
    );
    // Before the first seat, or after the move, it does not.
    expect(continuousServiceStart(mover, 'live', '2026-11-30', '2019-12-01')?.start).toBe(
      '2020-01-01',
    );
    expect(continuousServiceStart(mover, 'live', '2026-11-30', '2026-05-01')?.start).toBe(
      '2020-01-01',
    );
    // Someone who never moved is unaffected: the bound is their own start, as it always was.
    const stayer = [{ id: 's', start: '2020-01-01', end: null, seatStart: '2020-01-01' }];
    expect(continuousServiceStart(stayer, 's', '2026-11-30', '2020-03-01')?.start).toBe(
      '2020-01-01',
    );
    expect(continuousServiceStart(stayer, 's', '2026-11-30', '2020-01-01')?.start).toBe(
      '2020-01-01',
    );
    const unfolded = [{ id: 's', start: '2020-01-01', end: null }];
    expect(continuousServiceStart(unfolded, 's', '2026-11-30', '2020-03-01')?.start).toBe(
      '2020-01-01',
    );
  });

  it('gives a free recovery code after one was removed', async () => {
    const { nextRecoveryCode } = await import('./index');
    expect(nextRecoveryCode([])).toBe('r1');
    // r1 and r2 added, r1 removed: the next is r3, not r2 again.
    expect(nextRecoveryCode(['r2'])).toBe('r3');
  });

  it('orders the tracker by deadline and never drops the newest', async () => {
    const { trackerOrder } = await import('./index');
    const rows = [
      { id: 'paid', dueOn: '2026-01-05', openedAt: '2026-01-01', deadline: 'paid_late' as const },
      { id: 'late', dueOn: '2026-11-02', openedAt: '2026-10-30', deadline: 'overdue' as const },
      { id: 'new', dueOn: '2026-12-10', openedAt: '2026-12-08', deadline: 'due' as const },
    ];
    expect(trackerOrder(rows).map((r) => r.id)).toEqual(['late', 'new', 'paid']);
  });

  it('pays a bonus run only when every payable person is paid', async () => {
    const { bonusRunSettled } = await import('./index');
    const p = (outcome: string, paid: boolean, settledElsewhere = false) => ({
      outcome,
      paid,
      settledElsewhere,
    });
    expect(bonusRunSettled([p('eligible', true), p('excluded', false)])).toBe(true);
    // The second pay group's people are not paid yet.
    expect(bonusRunSettled([p('eligible', true), p('ex_gratia', false)])).toBe(false);
    expect(bonusRunSettled([p('eligible', false, true)])).toBe(true);
  });

  it('warns when the bonus pay month ends after the pay-by date', async () => {
    const { payMonthLate } = await import('./index');
    expect(payMonthLate('2027-10-01', '2027-11-30')).toBe(false);
    expect(payMonthLate('2027-12-01', '2027-11-30')).toBe(true);
  });

  it('never puts a leaver’s own settlement in their preparer queue', async () => {
    const { prepareQueue } = await import('./index');
    const rows = [
      { id: 'own', status: 'draft', mine: true },
      { id: 'other', status: 'draft', mine: false },
      { id: 'sent', status: 'verifying', mine: false },
    ];
    expect(prepareQueue(rows).map((r) => r.id)).toEqual(['other']);
  });

  it('writes register money as exact rupee text, never through a float', () => {
    // 2^53 + 1 paise: a float rounds it to …992 and loses the last paisa.
    expect(exactRupees(9007199254740993n)).toBe('90071992547409.93');
    expect(exactRupees('123456789012345678')).toBe('1234567890123456.78');
    expect(exactRupees('5')).toBe('0.05');
    expect(exactRupees('-100050')).toBe('-1000.50');
    expect(exactRupees(null)).toBe('0.00');
  });

  it('decides who should claim a bonus row: an open settlement of the same service, else payroll', () => {
    const old = { id: 'S-old', chain: ['E1'], lastWorkingDay: '2024-03-31', status: 'draft' };
    // Rehired after a gap (new employment E2): the old settlement never takes the new bonus.
    expect(bonusPayer({ employmentId: 'E2' }, [old])).toBeNull();
    // Leaving now from E2, in any stage before paid: that settlement should take it.
    for (const status of ['draft', 'verifying', 'verified', 'approved']) {
      const now = { id: 'S-now', chain: ['E2'], lastWorkingDay: '2026-12-15', status };
      expect(bonusPayer({ employmentId: 'E2' }, [old, now])).toBe('S-now');
    }
    // Review 3, case 3: a paid settlement can take nothing more; payroll takes a row approved later.
    const paid = { id: 'S-paid', chain: ['E2'], lastWorkingDay: '2026-09-18', status: 'paid' };
    expect(bonusPayer({ employmentId: 'E2' }, [paid])).toBeNull();
    expect(bonusPayer({ employmentId: null }, [paid])).toBeNull();
    // A seat move keeps the service: a row computed for the earlier seat goes to the settlement.
    const moved = {
      id: 'S-moved',
      chain: ['E3', 'E4'],
      lastWorkingDay: '2026-12-15',
      status: 'draft',
    };
    expect(bonusPayer({ employmentId: 'E3' }, [moved])).toBe('S-moved');
    // No employment at year end (already left): the latest open settlement takes it.
    expect(
      bonusPayer({ employmentId: null }, [
        old,
        { id: 'S-now', chain: ['E2'], lastWorkingDay: '2026-12-15', status: 'draft' },
      ]),
    ).toBe('S-now');
    expect(bonusPayer({ employmentId: null }, [])).toBeNull();
    // Nobody leaving: payroll.
    expect(bonusPayer({ employmentId: 'E2' }, [])).toBeNull();
  });

  it("never shows a total that is one person's figure without a reveal", () => {
    expect(aggregateShown(1500000n, 1, false)).toBeNull();
    expect(aggregateShown(1500000n, 1, true)).toBe('1500000');
    expect(aggregateShown(3000000n, 2, false)).toBe('3000000');
    expect(aggregateShown(0n, 0, false)).toBe('0');
  });

  it("fingerprints a bonus run's months in a fixed order, whatever order the database returns", () => {
    const months = [
      { personId: 'p2', periodFrom: '2026-08-01', runIds: ['r1'] },
      { personId: 'p1', periodFrom: '2026-09-01', runIds: ['r3', 'r2'] },
      { personId: 'p1', periodFrom: '2026-08-01', runIds: ['r1'] },
    ];
    const expected = fingerprintMonths(months);
    expect(expected[0]).toEqual(['p1', '2026-08-01', ['r1']]);
    expect(expected[1]).toEqual(['p1', '2026-09-01', ['r2', 'r3']]);
    for (const order of [
      [2, 1, 0],
      [1, 0, 2],
      [0, 2, 1],
    ])
      expect(fingerprintMonths(order.map((i) => months[i]!))).toEqual(expected);
  });
});

describe('unpaidNext: only an action the code accepts now, else why not (review 4, F3)', () => {
  const none = { employedInPayMonth: true, inPayGroup: true, payMonthRun: null };
  const settlement = (status: string, blocked = false, runLocked = false) => ({
    ...none,
    should: { status, blocked, runLocked },
  });
  it('sends a draft settlement to be computed, unless a problem blocks it', () => {
    expect(unpaidNext(settlement('draft'))).toEqual({ action: 'compute_settlement', cannot: null });
    expect(unpaidNext(settlement('draft', true))).toEqual({
      action: null,
      cannot: 'settlement_blocked',
    });
  });
  it('sends a settlement back or reopens it, unless a locked run pays it', () => {
    for (const status of ['verifying', 'verified', 'approved'])
      expect(unpaidNext(settlement(status)).action).toBe('reopen_settlement');
    expect(unpaidNext(settlement('approved', false, true))).toEqual({
      action: null,
      cannot: 'settlement_run_locked',
    });
  });
  it('points a former employee at a supplementary run of the group that last paid them (WP-39)', () => {
    type AfterExit = NonNullable<Parameters<typeof unpaidNext>[0]['afterExit']> | null;
    const former = (afterExit: AfterExit) =>
      unpaidNext({
        should: null,
        employedInPayMonth: false,
        inPayGroup: false,
        payMonthRun: { status: 'locked', personState: 'included' },
        afterExit,
      });
    expect(former({ payGroupId: 'g', monthLocked: true, draftRunId: null })).toEqual({
      action: 'after_exit_start_run',
      cannot: null,
    });
    expect(former({ payGroupId: 'g', monthLocked: true, draftRunId: 'r' })).toEqual({
      action: 'after_exit_add_to_run',
      cannot: null,
    });
    expect(former({ payGroupId: 'g', monthLocked: false, draftRunId: null })).toEqual({
      action: null,
      cannot: 'after_exit_month_open',
    });
    expect(former({ payGroupId: null, monthLocked: true, draftRunId: null })).toEqual({
      action: null,
      cannot: 'after_exit_no_pay_group',
    });
    expect(former(null)).toEqual({ action: null, cannot: 'after_exit_no_pay_group' });
    // Already in the open run: compute it, or include them again; never "add" (review of 7171b89).
    const inRun = { payGroupId: 'g', monthLocked: true, draftRunId: 'r' } as const;
    expect(former({ ...inRun, draftPersonState: 'included' }).action).toBe(
      'after_exit_compute_run',
    );
    expect(former({ ...inRun, draftPersonState: 'excluded' }).action).toBe(
      'after_exit_include_again',
    );
    expect(former({ ...inRun, draftPersonState: 'absent' }).action).toBe('after_exit_add_to_run');
    // Someone who has died: never through payroll after exit, whatever else holds.
    expect(former({ ...inRun, notThroughPayroll: true })).toEqual({
      action: null,
      cannot: 'after_exit_not_through_payroll',
    });
    // A settlement still pays first (it is never a dead end, never paid twice).
    expect(
      unpaidNext({
        should: { status: 'draft', blocked: false, runLocked: false },
        employedInPayMonth: false,
        inPayGroup: false,
        payMonthRun: null,
        afterExit: { payGroupId: 'g', monthLocked: true, draftRunId: null },
      }).action,
    ).toBe('compute_settlement');
  });
  it('says so when no pay group of the legal entity includes them (no run would)', () => {
    expect(
      unpaidNext({ should: null, employedInPayMonth: true, inPayGroup: false, payMonthRun: null }),
    ).toEqual({ action: null, cannot: 'no_pay_group' });
  });
  it('points payroll rows at the pay-month run, putting back someone excluded, or a supplementary run', () => {
    const at = (status: string | null, personState = 'included') =>
      unpaidNext({
        should: null,
        employedInPayMonth: true,
        inPayGroup: true,
        payMonthRun: status ? { status, personState } : null,
      }).action;
    expect(at(null)).toBe('pay_month_run');
    expect(at('draft')).toBe('pay_month_run');
    expect(at('draft', 'excluded')).toBe('include_in_pay_month_run');
    expect(at('approved', 'excluded')).toBe('include_in_pay_month_run');
    expect(at('locked')).toBe('supplementary_run');
    expect(at('paid', 'excluded')).toBe('supplementary_run');
    expect(at('draft', 'absent')).toBe('pay_month_run');
    expect(at('locked', 'absent')).toBe('supplementary_run');
  });
});
