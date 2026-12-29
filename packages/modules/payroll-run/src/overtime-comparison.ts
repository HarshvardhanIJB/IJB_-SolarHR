import { and, asc, eq, inArray, ne } from '@solarhr/db/orm';
import { payrollRunPeople, payrollRuns, people } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import { fromJson } from '@solarhr/payroll';
import { AUDIT, SEAL } from './constants';
import { require_, unseal } from './context';
import type { RowExtras } from './gather';
import { payrollRunPermissions as p } from './permissions';
import { runsResource } from './resources';

/*
 * For HR: what an eligible person is paid for overtime beside what the statutory rule would give,
 * kept by each computed run. Information only: it refuses nothing and appears on no payslip.
 */

export interface OvertimeComparisonRow {
  personId: string;
  personName: string;
  /** The run is locked or paid; otherwise this is what it would pay. */
  final: boolean;
  paidMinutes: number;
  statutoryMinutes: number;
  basis: 'daily' | 'weekly';
  /** Paise, as text: the overtime line, and holiday-work pay for the weekly offs in full. */
  overtime: string;
  weeklyOffHoliday: string;
  /** Of the holiday pay, what pays for hours the statutory figure counts. */
  covered: string;
  statutory: string;
  /** Statutory less what was paid for these hours; under zero where more was paid. */
  difference: string;
}

async function rowsOf(
  s: ScopedSession,
  runs: readonly { id: string; status: string }[],
): Promise<(Omit<OvertimeComparisonRow, 'personName'> & { runId: string })[]> {
  if (runs.length === 0) return [];
  const rows = await s.tx
    .select({
      runId: payrollRunPeople.runId,
      personId: payrollRunPeople.personId,
      state: payrollRunPeople.state,
      extrasEnc: payrollRunPeople.extrasEnc,
    })
    .from(payrollRunPeople)
    .where(
      and(
        eq(payrollRunPeople.orgId, s.actor.orgId),
        inArray(
          payrollRunPeople.runId,
          runs.map((r) => r.id),
        ),
        ne(payrollRunPeople.state, 'excluded'),
      ),
    )
    .orderBy(asc(payrollRunPeople.personId));
  const out: (Omit<OvertimeComparisonRow, 'personName'> & { runId: string })[] = [];
  for (const row of rows) {
    if (!row.extrasEnc) continue;
    const found = fromJson<RowExtras>(
      await unseal(s, SEAL.extras, row.extrasEnc),
    ).overtimeComparison;
    if (!found) continue;
    const status = runs.find((r) => r.id === row.runId)!.status;
    out.push({
      runId: row.runId,
      personId: row.personId,
      final: status === 'locked' || status === 'paid',
      paidMinutes: found.paidMinutes,
      statutoryMinutes: found.statutoryMinutes,
      basis: found.basis,
      overtime: found.overtimePaise.toString(),
      weeklyOffHoliday: found.weeklyOffHolidayPaise.toString(),
      covered: found.coveredPaise.toString(),
      statutory: found.statutoryPaise.toString(),
      difference: found.differencePaise.toString(),
    });
  }
  return out;
}

async function named(
  s: ScopedSession,
  rows: readonly Omit<OvertimeComparisonRow, 'personName'>[],
): Promise<OvertimeComparisonRow[]> {
  if (rows.length === 0) return [];
  const names = new Map(
    (
      await s.tx
        .select({ id: people.id, name: people.fullName })
        .from(people)
        .where(
          and(
            eq(people.orgId, s.actor.orgId),
            inArray(
              people.id,
              rows.map((r) => r.personId),
            ),
          ),
        )
    ).map((r) => [r.id, r.name]),
  );
  return rows
    .map((r) => ({ ...r, personName: names.get(r.personId) ?? '' }))
    .sort((a, b) => a.personName.localeCompare(b.personName));
}

/**
 * The comparison for the runs that pay one attendance period, one line a person. Needs
 * `payroll.run.read` and `payroll.result.read`; the read is audited.
 */
export async function overtimeComparisons(
  s: ScopedSession,
  input: { periodId: string },
): Promise<OvertimeComparisonRow[]> {
  require_(s, p['payroll.run.read']);
  require_(s, p['payroll.result.read']);
  const runs = await s.list(runsResource, {
    where: and(
      eq(payrollRuns.attendancePeriodId, input.periodId),
      ne(payrollRuns.status, 'cancelled'),
    ),
    orderBy: [asc(payrollRuns.createdAt)],
    limit: 50,
  });
  const found = await rowsOf(s, runs);
  if (found.length === 0) return [];
  await s.audit({
    action: 'payroll.result.read_overtime_comparison',
    entityType: AUDIT.run,
    entityId: found[0]!.runId,
    metadata: { periodId: input.periodId, people: found.length },
  });
  // The latest run that worked a person out answers for them.
  const latest = new Map(found.map((r) => [r.personId, r]));
  return named(
    s,
    [...latest.values()].map(({ runId: _runId, ...r }) => r),
  );
}

/** The comparison of named runs, for the statutory overtime register. The same rights. */
export async function runOvertimeComparisons(
  s: ScopedSession,
  input: { runIds: readonly string[] },
): Promise<Omit<OvertimeComparisonRow, 'personName'>[]> {
  require_(s, p['payroll.run.read']);
  require_(s, p['payroll.result.read']);
  if (input.runIds.length === 0) return [];
  const runs = await s.list(runsResource, {
    where: inArray(payrollRuns.id, [...input.runIds]),
    limit: 50,
  });
  return (await rowsOf(s, runs)).map(({ runId: _runId, ...r }) => r);
}
