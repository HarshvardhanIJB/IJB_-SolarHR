import { and, eq, inArray, sql } from '@solarhr/db/orm';
import { payrollRuns } from '@solarhr/db';
import { ConflictError, type ScopedSession } from '@solarhr/core';
import { dailyRecords, dayCodesFor } from '@solarhr/module-attendance';
import { balancesFor, leaveYearOf, periodBalances, readLeaveSettings } from '@solarhr/module-leave';
import { loadRegisterPeople, type RegisterPerson } from '@solarhr/module-payroll-outputs';
import { closedOvertimeRegister, payableDays } from '@solarhr/module-period-close';
import { runOvertimeComparisons, runsResource } from '@solarhr/module-payroll-run';
import { delegated } from './context';
import { attendanceCounts } from './pure/day-counts';
import { addDaysIso, monthBounds, type Cell, type RegisterKind } from './pure';

/*
 * The rows of each statutory register, read from what the other modules already store: the register
 * rows payroll outputs wrote when each run was locked, the attendance module's daily records and the
 * leave ledger's balances. Nothing is recomputed here.
 */

export interface RegisterData {
  rows: Record<string, Cell>[];
  /** Day columns of the muster (1..n of the month). */
  dayColumns: string[];
}

const sumCodes = (p: RegisterPerson, ...codes: string[]): bigint =>
  p.lines
    .filter((l) => l.effect === 'deduction' && codes.includes(l.code))
    .reduce((a, l) => a + l.amount, 0n);

async function monthPeople(
  s: ScopedSession,
  legalEntityId: string,
  month: string,
): Promise<{
  people: RegisterPerson[];
  runs: number;
  runIds: string[];
  closes: CloseUsed[];
}> {
  const { to } = monthBounds(month);
  const runs = await delegated(s, ['payroll.run.read']).list(runsResource, {
    where: and(
      eq(payrollRuns.legalEntityId, legalEntityId),
      sql`${payrollRuns.periodFrom} >= ${month}`,
      sql`${payrollRuns.periodFrom} <= ${to}`,
      inArray(payrollRuns.status, ['locked', 'paid']),
    ),
    limit: 50,
  });
  const all: RegisterPerson[] = [];
  for (const run of runs) {
    const stored = await loadRegisterPeople(s, run.id);
    // The register rows are written by the worker after a run is locked: until then there is nothing to read.
    if (stored.length === 0) throw new ConflictError('errors.statutory.outputsPending');
    all.push(...stored);
  }
  // The closes the runs were paid from, the regular run's first.
  const closes = [...runs]
    .sort((a, b) => Number(b.kind === 'regular') - Number(a.kind === 'regular'))
    .flatMap((r) =>
      r.attendancePeriodId && r.snapshotVersion !== null
        ? [{ periodId: r.attendancePeriodId, version: r.snapshotVersion }]
        : [],
    );
  return { people: all, runs: runs.length, runIds: runs.map((r) => r.id), closes };
}

type CloseUsed = { periodId: string; version: number };

/** Each person's paid days as period close holds them in the closes the runs were paid from. */
async function paidDays(
  s: ScopedSession,
  closes: readonly CloseUsed[],
  personIds: readonly string[],
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (const close of closes) {
    const { people } = await payableDays(delegated(s, ['period.snapshot.read']), {
      ...close,
      personIds,
    });
    for (const p of people) if (!out.has(p.personId)) out.set(p.personId, Number(p.paidDays));
  }
  return out;
}

/** One row per person for the month (people in several runs of the month are added together). */
function merge(people: readonly RegisterPerson[]): Map<string, RegisterPerson[]> {
  const by = new Map<string, RegisterPerson[]>();
  for (const p of people) by.set(p.personId, [...(by.get(p.personId) ?? []), p]);
  return by;
}

const MARK: Record<string, string> = {
  present: 'P',
  half_day: '½',
  absent: 'A',
  weekly_off: 'WO',
  holiday: 'H',
  on_leave: 'L',
  work_from_home: 'WFH',
  on_duty: 'OD',
};

const days = (milli: number) => (milli / 1000).toString();

const hours = (minutes: number) => Math.round((minutes / 60) * 100) / 100;

/** A month's sum split over lines by their minutes; the last line takes what rounding leaves. */
function shares(amount: bigint, minutes: readonly number[]): bigint[] {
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

/**
 * The overtime register behind the month's pay: a line per person and day from the closes the runs
 * were paid from. The pay is the runs' overtime line, shared over the person's days by their hours;
 * for someone eligible the statutory figure the runs kept is shared the same way beside it.
 */
async function overtimeRows(
  s: ScopedSession,
  ordered: readonly RegisterPerson[][],
  runIds: readonly string[],
  closes: readonly CloseUsed[],
): Promise<Record<string, Cell>[]> {
  const registers = [];
  for (const periodId of new Set(closes.map((c) => c.periodId)))
    registers.push(
      await closedOvertimeRegister(delegated(s, ['period.snapshot.read']), { periodId }),
    );
  const compared = await runOvertimeComparisons(
    delegated(s, ['payroll.run.read', 'payroll.result.read']),
    { runIds },
  );
  const rows: Record<string, Cell>[] = [];
  for (const mine of ordered) {
    const first = mine[0]!;
    const paid = mine.flatMap((p) =>
      p.lines.filter((l) => l.code === 'ot.overtime' || l.code.endsWith('.ot.overtime')),
    );
    const amount = paid.reduce((a, l) => a + l.amount, 0n);
    const lines = registers.flatMap((r) =>
      r.lines
        .filter((l) => l.personId === first.personId)
        .map((l) => ({ ...l, verification: r.verification })),
    );
    const own = compared.filter((c) => c.personId === first.personId);
    const sum = (pick: (c: (typeof own)[number]) => string) =>
      own.reduce((a, c) => a + BigInt(pick(c)), 0n);
    const worked = lines.map((l) => l.overtimeMinutes);
    const statutory = lines.map((l) => l.statutoryMinutes ?? 0);
    const amounts = shares(amount, worked);
    const holidays = shares(
      sum((c) => c.weeklyOffHoliday),
      statutory,
    );
    const statutoryAmounts = shares(
      sum((c) => c.statutory),
      statutory,
    );
    const total = worked.reduce((a, b) => a + b, 0);
    lines.forEach((line, i) => {
      rows.push({
        employee_code: first.employeeCode ?? '',
        name: first.name,
        date: line.date,
        normal_hours: hours(line.normalMinutes),
        overtime_hours: hours(line.overtimeMinutes),
        statutory_hours: line.statutoryMinutes === null ? '' : hours(line.statutoryMinutes),
        basis: line.basis ?? '',
        paid_as: paid[0]?.label ?? '',
        rate: total === 0 ? 0n : (amount * 60n) / BigInt(total),
        amount: amounts[i]!,
        // Compared only for someone eligible whom a run worked out.
        holiday_amount: own.length > 0 ? holidays[i]! : '',
        statutory_amount: own.length > 0 ? statutoryAmounts[i]! : '',
        difference: own.length > 0 ? statutoryAmounts[i]! - holidays[i]! - amounts[i]! : '',
        approved_by: line.approvedByNames.join(', '),
        consent: line.consentAt?.slice(0, 10) ?? '',
        rest_day: line.restDayTakenOn
          ? `Given ${line.restDayTakenOn}`
          : line.restDayDueBy
            ? `Due by ${line.restDayDueBy}`
            : '',
        verified_by: !line.verification
          ? 'Not verified'
          : `${line.verification.byName}, ${line.verification.at.slice(0, 10)}` +
            (line.verification.stale ? ' (changed since)' : ''),
      });
    });
  }
  return rows;
}

export async function registerData(
  s: ScopedSession,
  input: { legalEntityId: string; month: string; kind: RegisterKind },
): Promise<RegisterData & { runs: number }> {
  const { people, runs, runIds, closes } = await monthPeople(s, input.legalEntityId, input.month);
  const grouped = merge(people);
  const ordered = [...grouped.values()].sort((a, b) => a[0]!.name.localeCompare(b[0]!.name));
  const { to } = monthBounds(input.month);
  const dayColumns: string[] = [];
  for (let d = input.month, n = 1; d <= to; d = addDaysIso(d, 1), n += 1)
    dayColumns.push(String(n));
  const rows: Record<string, Cell>[] = [];

  if (input.kind === 'wage') {
    for (const mine of ordered) {
      const first = mine[0]!;
      const gross = mine.reduce((a, p) => a + p.totals.gross, 0n);
      const ded = mine.reduce((a, p) => a + p.totals.deductions, 0n);
      const pf = mine.reduce((a, p) => a + sumCodes(p, 'pf.employee', 'pf.voluntary'), 0n);
      const esi = mine.reduce((a, p) => a + sumCodes(p, 'esi.employee'), 0n);
      const pt = mine.reduce((a, p) => a + sumCodes(p, 'pt.employee'), 0n);
      const lwf = mine.reduce((a, p) => a + sumCodes(p, 'lwf.employee'), 0n);
      const tds = mine.reduce((a, p) => a + sumCodes(p, 'tds'), 0n);
      const regular = mine.find((p) => p.time) ?? first;
      rows.push({
        employee_code: first.employeeCode ?? '',
        name: first.name,
        days_payable: regular.time?.payableDays ?? '',
        lop_days: regular.time?.lopDays ?? '',
        gross,
        pf_employee: pf,
        esi_employee: esi,
        pt,
        lwf,
        tds,
        other_deductions: ded - pf - esi - pt - lwf - tds,
        deductions: ded,
        net: gross - ded,
        employer_contributions: mine.reduce((a, p) => a + p.totals.employerContributions, 0n),
      });
    }
  } else if (input.kind === 'deductions') {
    for (const mine of ordered)
      for (const p of mine)
        for (const l of p.lines)
          if (
            l.effect === 'deduction' &&
            (l.section === 'deductions' || l.section === 'recoveries')
          )
            rows.push({
              employee_code: p.employeeCode ?? '',
              name: p.name,
              nature: l.section === 'recoveries' ? 'Advance or loan recovered' : 'Deduction',
              description: l.label,
              amount: l.amount,
            });
  } else if (input.kind === 'overtime') {
    rows.push(...(await overtimeRows(s, ordered, runIds, closes)));
  } else if (input.kind === 'attendance') {
    const ids = ordered.map((m) => m[0]!.personId);
    const records = ids.length
      ? await dailyRecords(delegated(s, ['attendance.record.read']), {
          personIds: ids,
          from: input.month,
          to,
        })
      : [];
    // The company's codes where it has saved some; the register's own letters otherwise.
    const codes = ids.length
      ? await dayCodesFor(s, { personIds: ids, from: input.month, to })
      : null;
    const paid = await paidDays(s, closes, ids);
    for (const mine of ordered) {
      const first = mine[0]!;
      const mineRecords = records.filter((r) => r.personId === first.personId);
      const row: Record<string, Cell> = {
        employee_code: first.employeeCode ?? '',
        name: first.name,
      };
      dayColumns.forEach((_label, i) => {
        const date = addDaysIso(input.month, i);
        const rec = mineRecords.find((r) => r.workDate === date);
        row[`day_${i + 1}`] = rec
          ? (codes?.of(first.personId, date, rec)?.code ?? MARK[rec.status] ?? rec.status)
          : '';
      });
      Object.assign(row, attendanceCounts(mineRecords.map((r) => ({ status: r.status }))));
      // One rule for a paid day: period close's, from the close the pay was made on. (A run's own
      // payable days are its pay basis, which can be the pay month, a fixed number or working days.)
      row['payable'] = paid.get(first.personId) ?? '';
      rows.push(row);
    }
  } else {
    // By the ledger's own dates, up to the month's end: `balancesFor` answers with every entry, later
    // ones included, so it only says here which leave types keep a balance.
    const since = async (from: string) =>
      new Map(
        (
          await periodBalances(delegated(s, ['leave.balance.read']), {
            personIds: ordered.map((m) => m[0]!.personId),
            from,
            to,
          })
        ).map((b) => [`${b.personId}|${b.leaveTypeId}`, b]),
      );
    const month = await since(input.month);
    const year = await since(leaveYearOf(to, (await readLeaveSettings(s)).yearStarts).from);
    for (const mine of ordered) {
      const first = mine[0]!;
      const types = await balancesFor(delegated(s, ['leave.balance.read']), {
        personId: first.personId,
        asOf: to,
      });
      for (const type of types.filter((c) => c.tracked)) {
        const moved = month.get(`${first.personId}|${type.leaveTypeId}`);
        const sofar = year.get(`${first.personId}|${type.leaveTypeId}`);
        rows.push({
          employee_code: first.employeeCode ?? '',
          name: first.name,
          leave_type: type.name,
          opening: days(moved?.openingMilli ?? 0),
          accrued_year: days(sofar?.creditedMilli ?? 0),
          taken_year: days(sofar?.takenMilli ?? 0),
          closing: days(moved?.closingMilli ?? 0),
        });
      }
    }
  }
  return { rows, dayColumns, runs };
}
