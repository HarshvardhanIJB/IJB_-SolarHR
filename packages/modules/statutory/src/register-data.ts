import { and, eq, inArray, sql } from '@solarhr/db/orm';
import { payrollRuns } from '@solarhr/db';
import { ConflictError, type ScopedSession } from '@solarhr/core';
import { dailyRecords, dayCodesFor } from '@solarhr/module-attendance';
import { balancesFor, leaveTaken } from '@solarhr/module-leave';
import { loadRegisterPeople, type RegisterPerson } from '@solarhr/module-payroll-outputs';
import { runsResource } from '@solarhr/module-payroll-run';
import { delegated } from './context';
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
): Promise<{ people: RegisterPerson[]; runs: number }> {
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
  return { people: all, runs: runs.length };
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

export async function registerData(
  s: ScopedSession,
  input: { legalEntityId: string; month: string; kind: RegisterKind },
): Promise<RegisterData & { runs: number }> {
  const { people, runs } = await monthPeople(s, input.legalEntityId, input.month);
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
    // Unpaid leave is not payable, however the day it was taken on came out.
    const taken = ids.length
      ? await leaveTaken(delegated(s, ['leave.export.read']), {
          from: input.month,
          to,
          personIds: ids,
        })
      : null;
    for (const mine of ordered) {
      const first = mine[0]!;
      const mineRecords = records.filter((r) => r.personId === first.personId);
      const row: Record<string, Cell> = {
        employee_code: first.employeeCode ?? '',
        name: first.name,
      };
      let present = 0;
      let absent = 0;
      let leave = 0;
      let holiday = 0;
      let off = 0;
      dayColumns.forEach((_label, i) => {
        const date = addDaysIso(input.month, i);
        const rec = mineRecords.find((r) => r.workDate === date);
        row[`day_${i + 1}`] = rec
          ? (codes?.of(first.personId, date, rec)?.code ?? MARK[rec.status] ?? rec.status)
          : '';
        if (!rec) return;
        if (rec.status === 'present' || rec.status === 'work_from_home' || rec.status === 'on_duty')
          present += 1;
        else if (rec.status === 'half_day') {
          present += 0.5;
          absent += 0.5;
        } else if (rec.status === 'absent') absent += 1;
        else if (rec.status === 'on_leave') leave += 1;
        else if (rec.status === 'holiday') holiday += 1;
        else if (rec.status === 'weekly_off') off += 1;
      });
      row['present'] = present;
      row['absent'] = absent;
      row['leave'] = leave;
      row['holiday'] = holiday;
      row['weekly_off'] = off;
      const unpaid = (taken?.days ?? [])
        .filter(
          (d) =>
            d.personId === first.personId &&
            !d.paid &&
            mineRecords.some((r) => r.workDate === d.date),
        )
        .reduce((sum, d) => sum + d.milliDays / 1000, 0);
      row['payable'] = Math.max(0, present + leave + holiday + off - unpaid);
      rows.push(row);
    }
  } else {
    const before = addDaysIso(input.month, -1);
    for (const mine of ordered) {
      const first = mine[0]!;
      const closing = await balancesFor(delegated(s, ['leave.balance.read']), {
        personId: first.personId,
        asOf: to,
      });
      const opening = await balancesFor(delegated(s, ['leave.balance.read']), {
        personId: first.personId,
        asOf: before,
      });
      for (const type of closing.filter((c) => c.tracked)) {
        const open = opening.find((o) => o.leaveTypeId === type.leaveTypeId);
        rows.push({
          employee_code: first.employeeCode ?? '',
          name: first.name,
          leave_type: type.name,
          opening: days(open?.balanceMilli ?? 0),
          accrued_year: days(type.accruedYearMilli),
          taken_year: days(type.takenYearMilli),
          closing: days(type.balanceMilli),
        });
      }
    }
  }
  return { rows, dayColumns, runs };
}
