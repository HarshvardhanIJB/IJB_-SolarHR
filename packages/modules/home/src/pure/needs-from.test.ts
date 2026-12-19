import { describe, expect, it } from 'vitest';
import {
  exitRows,
  acknowledgementRows,
  expenseRows,
  onboardingRows,
  filingRows,
  payrollRows,
  performanceRows,
  probationRows,
  taskRows,
  verificationRows,
  type RunFact,
} from './needs-from';

const task = (id: string, over: Partial<Parameters<typeof taskRows>[0][number]> = {}) => ({
  id,
  status: 'open',
  dueDate: '2026-12-01',
  overdue: false,
  title: `Task ${id}`,
  ...over,
});

describe('rows from other modules’ work', () => {
  it('joining tasks: only open ones, own first-day tasks open the welcome page, owned ones the task list, at most five', () => {
    const rows = taskRows(
      [task('a'), task('closed', { status: 'done' })],
      [
        { ...task('b'), joinerName: 'Uma' },
        { ...task('c', { dueDate: '2026-11-01' }), joinerName: 'Uma' },
        ...['d', 'e', 'f', 'g'].map((id) => ({ ...task(id), joinerName: 'Uma' })),
      ],
      '2026-11-06',
    );
    expect(rows).toHaveLength(5);
    expect(rows.find((r) => r.id.endsWith(':a'))).toMatchObject({
      href: '/staff/welcome',
      detail: 'Task a',
    });
    expect(rows.find((r) => r.id.endsWith(':c'))).toMatchObject({
      href: '/staff/joining/tasks',
      overdue: true,
      detail: 'Uma: Task c',
    });
    expect(rows.some((r) => r.id.endsWith(':closed'))).toBe(false);
    expect(rows[0]!.overdue).toBe(true); // overdue first
  });

  it('acknowledgement: one row for what is not signed, the nearest due date, the title when there is one', () => {
    expect(
      acknowledgementRows(
        [{ status: 'signed', dueDate: null, overdue: false, policyTitle: 'A' }],
        '2026-11-06',
      ),
    ).toEqual([]);
    const one = acknowledgementRows(
      [
        {
          status: 'requested',
          dueDate: '2026-11-01',
          overdue: false,
          policyTitle: 'Code of conduct',
        },
      ],
      '2026-11-06',
    );
    expect(one[0]).toMatchObject({
      count: 1,
      overdue: true,
      detail: 'Code of conduct',
      dueOn: '2026-11-01',
    });
    const two = acknowledgementRows(
      [
        { status: 'ready', dueDate: '2026-12-01', overdue: false, policyTitle: 'A' },
        { status: 'requested', dueDate: '2026-11-20', overdue: false, policyTitle: 'B' },
      ],
      '2026-11-06',
    );
    expect(two[0]).toMatchObject({ count: 2, dueOn: '2026-11-20', overdue: false, detail: null });
    // Acknowledged on the Company page, where the person's policies are listed: not the joiner's welcome page.
    expect(two[0]!.href).toBe('/staff/company');
  });

  it('onboarding: one row with the number of files, urgent when one is overdue, none when there are none', () => {
    expect(onboardingRows([])).toEqual([]);
    expect(onboardingRows([{ overdue: false }, { overdue: true }])[0]).toMatchObject({
      count: 2,
      overdue: true,
      href: '/staff/hiring/onboarding',
    });
  });

  it('payroll stage: approved runs to lock, locked runs to pay, only with the right, never for the person who acted before', () => {
    const run = (id: string, status: string, over: Record<string, string | null> = {}) => ({
      id,
      status,
      payDate: '2026-11-30',
      groupName: 'Head office',
      actorIds: { preparedBy: 'p', verifiedBy: 'v', approvedBy: 'a', lockedBy: 'l', ...over },
    });
    const refuse = (action: 'lock' | 'pay', actor: string, who: RunFact['actorIds']) =>
      (action === 'lock' && actor === who.approvedBy) ||
      (action === 'pay' && actor === who.lockedBy)
        ? 'no'
        : null;
    const runs = [run('1', 'approved'), run('2', 'locked'), run('3', 'draft'), run('4', 'paid')];
    expect(
      payrollRows(runs, 'x', { lock: true, pay: true }, refuse).map((r) => [r.id, r.params]),
    ).toEqual([
      ['payroll_stage:1:lock', { action: 'lock' }],
      ['payroll_stage:2:pay', { action: 'pay' }],
    ]);
    expect(payrollRows(runs, 'x', { lock: true, pay: false }, refuse)).toHaveLength(1);
    expect(payrollRows(runs, 'x', { lock: false, pay: false }, refuse)).toEqual([]);
    expect(payrollRows(runs, 'a', { lock: true, pay: true }, refuse).map((r) => r.id)).toEqual([
      'payroll_stage:2:pay',
    ]);
    expect(payrollRows(runs, 'l', { lock: true, pay: true }, refuse).map((r) => r.id)).toEqual([
      'payroll_stage:1:lock',
    ]);
  });

  it('verification: the manager’s own level while people are left and nothing holds them up; HR’s close; nothing otherwise', () => {
    const period = {
      id: 'p1',
      from: '2026-10-26',
      to: '2026-11-25',
      cutOffDate: '2026-11-27',
      status: 'verification',
    };
    const team = (over: Record<string, unknown>) => ({
      period,
      group: { unconfirmed: 2, stale: 1, total: 4 },
      blocked: null,
      ...over,
    });
    const rows = verificationRows({ team: team({}), readyToClose: [] }, '2026-11-26');
    expect(rows).toEqual([
      expect.objectContaining({
        id: 'verification:p1',
        count: 3,
        dueOn: '2026-11-27',
        overdue: false,
        href: '/staff/attendance/verification',
      }),
    ]);
    expect(verificationRows({ team: team({}), readyToClose: [] }, '2026-11-28')[0]!.overdue).toBe(
      true,
    );
    for (const none of [
      null,
      team({ blocked: 'not_ended' }),
      team({ blocked: 'waiting_for_below' }),
      team({ group: null }),
      team({ group: { unconfirmed: 0, stale: 0, total: 4 } }),
      team({ period: { ...period, status: 'closed' } }),
    ])
      expect(verificationRows({ team: none, readyToClose: [] }, '2026-11-26')).toEqual([]);
    const close = verificationRows(
      { team: null, readyToClose: [{ ...period, status: 'ready' }] },
      '2026-11-26',
    );
    expect(close).toEqual([
      expect.objectContaining({
        id: 'verification:close:p1',
        href: '/staff/attendance/periods/p1/close',
        params: expect.objectContaining({ work: 'close' }),
      }),
    ]);
  });

  it('probation: reviews for whoever may review, decisions for whoever may decide, the earliest end date, overdue once it has passed', () => {
    const item = (endDate: string, review: unknown = null) => ({ endDate, review });
    const items = [
      item('2026-11-20'),
      item('2026-11-12'),
      item('2026-11-30', { id: 'r' }),
      item('2027-01-01'),
    ];
    const both = probationRows(items, { review: true, decide: true }, '2026-11-06', 30);
    expect(both.map((r) => [r.id, r.count, r.dueOn, r.overdue])).toEqual([
      ['probation:review', 2, '2026-11-12', false],
      ['probation:decision', 1, '2026-11-30', false],
    ]);
    expect(
      probationRows(items, { review: true, decide: false }, '2026-11-13', 30)[0],
    ).toMatchObject({
      overdue: true,
      href: '/staff/people/probation',
    });
    expect(
      probationRows(items, { review: false, decide: true }, '2026-11-06', 30).map((r) => r.id),
    ).toEqual(['probation:decision']);
    expect(probationRows(items, { review: false, decide: false }, '2026-11-06', 30)).toEqual([]);
    expect(probationRows([], { review: true, decide: true }, '2026-11-06', 30)).toEqual([]);
    // The page's day decides, whatever day the server is on: on 20 December all four are ending or over.
    expect(
      probationRows(items, { review: true, decide: false }, '2026-12-20', 30)[0],
    ).toMatchObject({
      count: 3,
      overdue: true,
    });
    // And on the day the window opens the far one is still not.
    expect(probationRows(items, { review: true, decide: false }, '2026-11-06', 30)[0]!.count).toBe(
      2,
    );
  });

  it('expenses: a row for claims at the desk and one for claims to pay, none for zero or for no right', () => {
    expect(expenseRows({ verify: null, pay: null })).toEqual([]);
    expect(
      expenseRows({ verify: { count: 0, oldest: null }, pay: { count: 0, oldest: null } }),
    ).toEqual([]);
    const rows = expenseRows({
      verify: { count: 3, oldest: '2026-11-02' },
      pay: { count: 1, oldest: '2026-11-04' },
    });
    expect(rows).toEqual([
      {
        id: 'expense_verify:desk',
        kind: 'expense_verify',
        count: 3,
        href: '/staff/expenses/verify',
        dueOn: '2026-11-02',
      },
      {
        id: 'expense_pay:payments',
        kind: 'expense_pay',
        count: 1,
        href: '/staff/expenses/payments',
        dueOn: '2026-11-04',
      },
    ]);
  });
});

describe('filings due', () => {
  it('is one row for the filings the person owns that are due or late, urgent when any is late, dated by the earliest', () => {
    expect(filingRows([])).toEqual([]);
    expect(
      filingRows([
        { id: 'a', dueDate: '2026-10-15', overdue: false },
        { id: 'b', dueDate: '2026-09-15', overdue: true },
      ]),
    ).toEqual([
      {
        id: 'filings_due:mine',
        kind: 'filings_due',
        count: 2,
        href: '/staff/compliance',
        dueOn: '2026-09-15',
        overdue: true,
      },
    ]);
    expect(filingRows([{ id: 'a', dueDate: '2026-10-15', overdue: false }])[0]!.overdue).toBe(
      false,
    );
  });
});

describe('settlement rows (WP-37)', () => {
  it('makes one row per waiting stage, overdue when a pay-by date passed', async () => {
    const { settlementRows } = await import('./needs-from');
    expect(settlementRows({ prepare: null, pay: null, late: null })).toEqual([]);
    expect(
      settlementRows({
        late: null,
        prepare: { count: 2, earliestDue: '2026-09-21', overdue: true },
        pay: { count: 1, earliestDue: '2026-09-23', overdue: false },
      }),
    ).toEqual([
      {
        id: 'settlement_prepare:desk',
        kind: 'settlement_prepare',
        count: 2,
        href: '/staff/payroll/settlements',
        dueOn: '2026-09-21',
        overdue: true,
      },
      {
        id: 'settlement_pay:payroll',
        kind: 'settlement_pay',
        count: 1,
        href: '/staff/payroll/settlements',
        dueOn: '2026-09-23',
        overdue: false,
      },
    ]);
  });
  it('words exit work: proposals, clearance, waiting settlements, letters and the own interview', () => {
    expect(
      exitRows({
        proposals: 0,
        clearance: 0,
        waitingOnClearance: 0,
        letters: 0,
        interview: null,
        access: 0,
        noAdministrator: 0,
        noticeMissing: 0,
        setAside: 0,
        setAsideEnded: 0,
      }),
    ).toEqual([]);
    expect(
      exitRows({
        proposals: 1,
        clearance: 3,
        waitingOnClearance: 2,
        letters: 2,
        interview: { caseId: 'c1' },
        access: 1,
        noAdministrator: 1,
        noticeMissing: 1,
        setAside: 1,
        setAsideEnded: 1,
      }).map((r) => [r.kind, r.count, r.href]),
    ).toEqual([
      ['no_administrator', 1, '/staff/people'],
      ['exit_access', 1, '/staff/people/exits'],
      ['exit_set_aside', 1, '/staff/people/exits'],
      ['exit_set_aside_ended', 1, '/staff/people/exits'],
      ['exit_notice_missing', 1, '/staff/settings/grades'],
      ['exit_proposal', 1, '/staff/people/exits'],
      ['exit_clearance', 3, '/staff/people/exits/clearance'],
      ['exit_settlement_waiting', 2, '/staff/people/exits'],
      ['exit_letter', 2, '/staff/people/exits'],
      ['exit_interview', 1, '/staff/me/exit'],
    ]);
  });
});

describe('performance rows', () => {
  it('make a row for each piece of work and none for nothing', () => {
    expect(
      performanceRows({
        selfReview: null,
        peerFeedback: null,
        managerReviews: null,
        peersToApprove: null,
        calibration: null,
        release: null,
        acknowledge: null,
        goalsOverdue: null,
      }),
    ).toEqual([]);
    const rows = performanceRows({
      selfReview: { cycleName: 'FY 26-27', dueOn: '2027-04-10', overdue: true },
      peerFeedback: { count: 2, dueOn: '2027-04-17', overdue: false },
      managerReviews: { count: 3, dueOn: '2027-04-24', overdue: false },
      peersToApprove: { count: 1 },
      calibration: { cycleName: 'FY 26-27' },
      release: { cycleName: 'FY 26-27' },
      acknowledge: { cycleName: 'FY 26-27' },
      goalsOverdue: { count: 2, oldest: '2027-01-31' },
    });
    expect(rows.map((r) => r.kind)).toEqual([
      'review_self',
      'review_peer',
      'review_manager',
      'review_peers_approve',
      'review_calibration',
      'review_release',
      'review_acknowledge',
      'goal_overdue',
    ]);
    expect(rows[0]).toMatchObject({
      overdue: true,
      detail: 'FY 26-27',
      href: '/staff/performance/reviews/mine',
    });
    expect(rows[7]).toMatchObject({ count: 2, overdue: true, dueOn: '2027-01-31' });
  });
});
