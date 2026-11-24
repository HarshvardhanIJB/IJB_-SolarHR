import { describe, expect, it } from 'vitest';
import {
  acknowledgementRows,
  onboardingRows,
  payrollRows,
  taskRows,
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
});
