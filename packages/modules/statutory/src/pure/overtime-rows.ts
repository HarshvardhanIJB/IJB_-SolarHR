import type { Cell } from './register';

/*
 * The rows of the overtime register behind a month's pay. Pure. The pay is the runs' overtime line,
 * shared over the person's days by their hours; for someone eligible the statutory figure the runs
 * kept is shared the same way beside it. Every rupee the runs paid is in some row, so the totals are
 * the pay run's: someone paid with no day in the register gets a row that says so.
 */

export interface OvertimePaidPerson {
  employeeCode: string;
  name: string;
  /** The overtime the month's runs paid, and the payslip's label for it. */
  paid: bigint;
  paidAs: string;
  /** The statutory comparison the runs kept; null where there is none. */
  compared: {
    holiday: bigint;
    covered: bigint;
    statutory: bigint;
    /** The overtime paid came of the statutory minutes, so it is shared by them. */
    paidByStatute: boolean;
  } | null;
  lines: readonly {
    date: string;
    normalMinutes: number;
    overtimeMinutes: number;
    statutoryMinutes: number | null;
    basis: string | null;
    approvedByNames: readonly string[];
    consentAt: string | null;
    restDayDueBy: string | null;
    restDayTakenOn: string | null;
    rejected: boolean;
    paidAfterExit: boolean;
    adjustment?: 'owed' | 'settled' | null;
    verifiedBy: string;
  }[];
}

export const NOT_IN_REGISTER = 'Paid, not in the register';
export const REJECTED = 'Rejected: not paid';
export const PAID_AFTER_EXIT = 'Paid after exit';
export const OWED_BY_ADJUSTMENT = 'Owed, to be settled by adjustment';
export const SETTLED_BY_ADJUSTMENT = 'Settled by adjustment';

const hours = (minutes: number) => Math.round((minutes / 60) * 100) / 100;

/** A month's sum split over lines by their minutes; the last line takes what rounding leaves. */
export function shares(amount: bigint, minutes: readonly number[]): bigint[] {
  const total = minutes.reduce((a, b) => a + b, 0);
  let given = 0n;
  return minutes.map((own, i) => {
    const share =
      i === minutes.length - 1 || total === 0
        ? amount - given
        : (amount * BigInt(own)) / BigInt(total);
    given += share;
    return share;
  });
}

export function overtimeRegisterRows(person: OvertimePaidPerson): Record<string, Cell>[] {
  const { compared, lines, paid, paidAs } = person;
  const who = { employee_code: person.employeeCode, name: person.name };
  if (lines.length === 0) {
    if (paid === 0n) return [];
    return [
      {
        ...who,
        date: '',
        normal_hours: '',
        overtime_hours: '',
        statutory_hours: '',
        basis: '',
        paid_as: paidAs,
        rate: '',
        amount: paid,
        holiday_amount: compared ? compared.holiday : '',
        statutory_amount: compared ? compared.statutory : '',
        difference: compared ? compared.statutory - compared.covered - paid : '',
        approved_by: '',
        consent: '',
        rest_day: '',
        verified_by: NOT_IN_REGISTER,
      },
    ];
  }
  const statutory = lines.map((l) => l.statutoryMinutes ?? 0);
  // The money goes to the days whose minutes it paid: the company's count, or the statutory ones.
  const worked = compared?.paidByStatute ? statutory : lines.map((l) => l.overtimeMinutes);
  const amounts = shares(paid, worked);
  const holidays = shares(compared?.holiday ?? 0n, statutory);
  const covered = shares(compared?.covered ?? 0n, statutory);
  const statutoryAmounts = shares(compared?.statutory ?? 0n, statutory);
  const total = worked.reduce((a, b) => a + b, 0);
  return lines.map((line, i) => ({
    ...who,
    date: line.date,
    normal_hours: hours(line.normalMinutes),
    overtime_hours: hours(line.overtimeMinutes),
    statutory_hours: line.statutoryMinutes === null ? '' : hours(line.statutoryMinutes),
    basis: line.basis ?? '',
    paid_as: line.rejected
      ? REJECTED
      : paid !== 0n
        ? paidAs
        : line.adjustment === 'owed'
          ? OWED_BY_ADJUSTMENT
          : line.adjustment === 'settled'
            ? SETTLED_BY_ADJUSTMENT
            : line.paidAfterExit
              ? PAID_AFTER_EXIT
              : paidAs,
    rate: total === 0 ? 0n : (paid * 60n) / BigInt(total),
    amount: amounts[i]!,
    // Compared only for someone eligible whom a run worked out.
    holiday_amount: compared ? holidays[i]! : '',
    statutory_amount: compared ? statutoryAmounts[i]! : '',
    difference: compared ? statutoryAmounts[i]! - covered[i]! - amounts[i]! : '',
    approved_by: line.approvedByNames.join(', '),
    consent: line.consentAt?.slice(0, 10) ?? '',
    rest_day: line.restDayTakenOn
      ? `Given ${line.restDayTakenOn}`
      : line.restDayDueBy
        ? `Due by ${line.restDayDueBy}`
        : '',
    verified_by: line.verifiedBy,
  }));
}
