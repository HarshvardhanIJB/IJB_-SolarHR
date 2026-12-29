import { describe, expect, it } from 'vitest';
import {
  NOT_IN_REGISTER,
  OWED_BY_ADJUSTMENT,
  PAID_AFTER_EXIT,
  SETTLED_BY_ADJUSTMENT,
  overtimeRegisterRows,
  REJECTED,
  type OvertimePaidPerson,
} from './overtime-rows';

const line = (date: string, minutes: number, statutoryMinutes: number) => ({
  date,
  normalMinutes: 480,
  overtimeMinutes: minutes,
  statutoryMinutes,
  basis: 'daily',
  approvedByNames: ['Invented Approver'],
  consentAt: null,
  restDayDueBy: null,
  restDayTakenOn: null,
  rejected: false,
  paidAfterExit: false,
  verifiedBy: 'Invented Verifier, 2026-10-28',
});
const person: OvertimePaidPerson = {
  employeeCode: 'E1',
  name: 'Invented Person',
  paid: 100_001n,
  paidAs: 'Overtime',
  compared: { holiday: 100_000n, covered: 0n, statutory: 120_000n, paidByStatute: false },
  lines: [line('2026-10-05', 120, 120), line('2026-10-06', 60, 60)],
};
const sum = (rows: ReturnType<typeof overtimeRegisterRows>, column: string) =>
  rows.reduce((total, row) => total + (row[column] as bigint), 0n);

describe('the overtime register rows', () => {
  it('add up to what the pay run paid, to the paisa', () => {
    const rows = overtimeRegisterRows(person);
    expect(sum(rows, 'amount')).toBe(100_001n);
    expect(sum(rows, 'statutory_amount')).toBe(120_000n);
    // Holiday pay for other hours is shown and not taken off.
    expect(sum(rows, 'holiday_amount')).toBe(100_000n);
    expect(sum(rows, 'difference')).toBe(19_999n);
  });

  it('give statutory pay to the days whose statutory minutes it paid', () => {
    // One company hour on a weekday, and eight statutory hours on a Sunday paying ₹2,000.
    const rows = overtimeRegisterRows({
      ...person,
      paid: 200_000n,
      compared: { holiday: 0n, covered: 0n, statutory: 200_000n, paidByStatute: true },
      lines: [line('2026-10-05', 60, 0), line('2026-10-11', 0, 480)],
    });
    expect(rows.map((r) => r['amount'])).toEqual([0n, 200_000n]);
    expect(rows[1]).toMatchObject({ rate: 25_000n });
  });

  it('say of a rejected month’s day that nothing of it is paid', () => {
    const [row] = overtimeRegisterRows({
      ...person,
      paid: 0n,
      compared: null,
      lines: [{ ...line('2026-10-05', 0, 120), rejected: true }],
    });
    expect(row).toMatchObject({ paid_as: REJECTED, amount: 0n });
  });

  it('say of a leaver’s day left to be paid after exit that it is', () => {
    const [row] = overtimeRegisterRows({
      ...person,
      paid: 0n,
      compared: null,
      lines: [{ ...line('2026-10-05', 120, 120), paidAfterExit: true }],
    });
    expect(row).toMatchObject({ paid_as: PAID_AFTER_EXIT, amount: 0n });
    // Where a run did pay for them (taken on again), the label is not put beside the amount.
    const [paidNow] = overtimeRegisterRows({
      ...person,
      lines: [{ ...line('2026-10-05', 120, 120), paidAfterExit: true }],
    });
    expect(paidNow).toMatchObject({ paid_as: 'Overtime' });
  });

  it('say of a day owed to someone taken on again how it is settled', () => {
    for (const [adjustment, words] of [
      ['owed', OWED_BY_ADJUSTMENT],
      ['settled', SETTLED_BY_ADJUSTMENT],
    ] as const) {
      const [row] = overtimeRegisterRows({
        ...person,
        paid: 0n,
        compared: null,
        lines: [{ ...line('2026-10-05', 120, 120), adjustment }],
      });
      expect(row).toMatchObject({ paid_as: words, amount: 0n });
    }
  });

  it('keep someone paid with no day in the register, and say so', () => {
    const [row] = overtimeRegisterRows({ ...person, lines: [] });
    expect(row).toMatchObject({ amount: 100_001n, verified_by: NOT_IN_REGISTER });
    expect(overtimeRegisterRows({ ...person, lines: [], paid: 0n })).toEqual([]);
  });
});
