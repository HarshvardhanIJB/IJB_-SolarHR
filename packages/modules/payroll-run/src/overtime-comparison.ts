import { and, asc, eq, inArray, ne } from '@solarhr/db/orm';
import {
  payrollRunPeople,
  payrollRuns,
  people,
  periodClosePeriods,
  settlementOvertimeOwed,
  settlements,
} from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import { fromJson } from '@solarhr/payroll';
import { AUDIT, SEAL } from './constants';
import { require_, unseal } from './context';
import type { RowExtras } from './gather';
import { comparisonStanding, latestByRun } from './pure/extras';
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
  /** The overtime paid came of the statutory minutes. */
  paidByStatute: boolean;
  /** The month's overtime was rejected. */
  rejected: boolean;
}

interface Found {
  rows: (Omit<OvertimeComparisonRow, 'personName'> & { runId: string })[];
  /** Eligible people a run worked out with overtime and has no comparison for. */
  notCompared: string[];
}

async function rowsOf(
  s: ScopedSession,
  runs: readonly { id: string; status: string }[],
): Promise<Found> {
  if (runs.length === 0) return { rows: [], notCompared: [] };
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
  const out: Found = { rows: [], notCompared: [] };
  for (const row of rows) {
    if (!row.extrasEnc) continue;
    const extras = fromJson<RowExtras>(await unseal(s, SEAL.extras, row.extrasEnc));
    const found = extras.overtimeComparison;
    const standing = comparisonStanding({
      eligible: Boolean(extras.time.overtimeStatutory),
      compared: Boolean(found),
      statutoryMinutes: extras.time.overtimeStatutory?.minutes ?? 0,
      overtimeMinutes: extras.time.overtimeMinutes,
    });
    if (standing === 'not_compared') out.notCompared.push(row.personId);
    if (!found) continue;
    const status = runs.find((r) => r.id === row.runId)!.status;
    out.rows.push({
      runId: row.runId,
      personId: row.personId,
      final: status === 'locked' || status === 'paid',
      paidMinutes: found.paidMinutes,
      statutoryMinutes: found.statutoryMinutes,
      basis: found.basis,
      overtime: found.overtimePaise.toString(),
      weeklyOffHoliday: found.offDayHolidayPaise.toString(),
      covered: found.coveredPaise.toString(),
      statutory: found.statutoryPaise.toString(),
      difference: found.differencePaise.toString(),
      paidByStatute: found.paidByStatute,
      rejected: found.rejected,
    });
  }
  // Compared by one of the runs is compared.
  const compared = new Set(out.rows.map((r) => r.personId));
  out.notCompared = [...new Set(out.notCompared.filter((id) => !compared.has(id)))];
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

async function namesById(s: ScopedSession, ids: readonly string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const rows = await s.tx
    .select({ name: people.fullName })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), inArray(people.id, [...ids])))
    .orderBy(asc(people.fullName));
  return rows.map((r) => r.name);
}

/**
 * The comparison for the runs that pay one attendance period, one line a person, and who could not be
 * compared. Needs `payroll.run.read` and `payroll.result.read`; the read is audited.
 */
export async function overtimeComparisons(
  s: ScopedSession,
  input: { periodId: string },
): Promise<{ rows: OvertimeComparisonRow[]; notCompared: string[]; paidAfterExit: string[] }> {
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
  const after = await s.tx
    .selectDistinct({ personId: settlementOvertimeOwed.personId })
    .from(settlementOvertimeOwed)
    .innerJoin(settlements, eq(settlements.id, settlementOvertimeOwed.settlementId))
    .innerJoin(
      periodClosePeriods,
      and(
        eq(periodClosePeriods.legalEntityId, settlementOvertimeOwed.legalEntityId),
        eq(periodClosePeriods.fromDate, settlementOvertimeOwed.periodFrom),
      ),
    )
    .where(
      and(
        eq(settlementOvertimeOwed.orgId, s.actor.orgId),
        eq(periodClosePeriods.id, input.periodId),
        inArray(settlements.status, ['approved', 'paid']),
        inArray(
          settlementOvertimeOwed.legalEntityId,
          runs.map((r) => r.legalEntityId),
        ),
      ),
    );
  const paidAfterExit = await namesById(
    s,
    after.map((r) => r.personId),
  );
  if (found.rows.length === 0 && found.notCompared.length === 0 && paidAfterExit.length === 0)
    return { rows: [], notCompared: [], paidAfterExit: [] };
  await s.audit({
    action: 'payroll.result.read_overtime_comparison',
    entityType: AUDIT.run,
    entityId: runs[0]?.id ?? input.periodId,
    metadata: { periodId: input.periodId, people: found.rows.length },
  });
  // The latest run that worked a person out answers for them: the runs are in the order made.
  const latest = latestByRun(
    found.rows,
    runs.map((r) => r.id),
  );
  return {
    rows: await named(
      s,
      latest.map(({ runId: _runId, ...r }) => r),
    ),
    notCompared: await namesById(s, found.notCompared),
    paidAfterExit,
  };
}

/** The comparison of named runs, for the statutory overtime register. The same rights. */
export async function runOvertimeComparisons(
  s: ScopedSession,
  input: { runIds: readonly string[] },
): Promise<{ rows: Omit<OvertimeComparisonRow, 'personName'>[]; notCompared: string[] }> {
  require_(s, p['payroll.run.read']);
  require_(s, p['payroll.result.read']);
  if (input.runIds.length === 0) return { rows: [], notCompared: [] };
  const runs = await s.list(runsResource, {
    where: inArray(payrollRuns.id, [...input.runIds]),
    orderBy: [asc(payrollRuns.createdAt)],
    limit: 50,
  });
  const found = await rowsOf(s, runs);
  // As on the screen: the latest run that worked a person out answers for them.
  const latest = latestByRun(
    found.rows,
    runs.map((r) => r.id),
  );
  return {
    rows: latest.map(({ runId: _runId, ...r }) => r),
    notCompared: await namesById(s, found.notCompared),
  };
}
