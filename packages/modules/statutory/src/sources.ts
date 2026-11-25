import { and, asc, eq, inArray, sql } from '@solarhr/db/orm';
import { contributionSettings, payrollRuns } from '@solarhr/db';
import { locationsResource, type ScopedSession } from '@solarhr/core';
import { gatherRun } from '@solarhr/module-payroll-outputs';
import { runsResource } from '@solarhr/module-payroll-run';
import { delegated } from './context';
import { edliCeiling, ruleBook } from './rules';
import { stepMoney, type RunReference, type SourceLine, type SourcePerson } from './pure';

/*
 * What a filing is built from: the locked or paid runs of the entity for the month, read through the
 * payroll modules' own read functions (nothing is recomputed). The wages each contribution was worked
 * out on are read back from the stored calculation sheets by the engine's own variable names.
 */

export interface RunInfo {
  runId: string;
  kind: 'regular' | 'supplementary' | 'off_cycle';
  periodFrom: string;
  periodTo: string;
  payDate: string;
  label: string | null;
  status: 'locked' | 'paid';
}

export interface Sources {
  runs: RunInfo[];
  refs: RunReference[];
  people: SourcePerson[];
  edliCeiling: bigint | null;
}

export interface SourceInput {
  legalEntityId: string;
  periodFrom: string;
  periodTo: string;
}

/** Test seam: replaces the payroll read (the module's tests use it for months no seeded run covers). */
export type SourceLoader = (s: ScopedSession, input: SourceInput) => Promise<Sources>;

const PF_CODES = ['pf.employee', 'pf.employer_epf', 'pf.eps', 'pf.edli', 'pf.admin'];
const ESI_CODES = ['esi.employee', 'esi.employer'];

export async function loadSources(s: ScopedSession, input: SourceInput): Promise<Sources> {
  const rows = await s.list(runsResource, {
    where: and(
      eq(payrollRuns.legalEntityId, input.legalEntityId),
      sql`${payrollRuns.periodFrom} >= ${input.periodFrom}`,
      sql`${payrollRuns.periodFrom} <= ${input.periodTo}`,
      inArray(payrollRuns.status, ['locked', 'paid']),
    ),
    orderBy: [asc(payrollRuns.createdAt)],
    limit: 50,
  });
  const states = new Map(
    (await delegated(s, ['core.location.read']).list(locationsResource)).map((l) => [
      l.id,
      l.stateCode,
    ]),
  );
  // The state a person's professional tax and welfare fund follow is the one in their contribution settings
  // on the month's last day (what the payroll engine used), else the state of their work location.
  const settingStates = new Map<string, string>();
  const book = await ruleBook(s);
  const runs: RunInfo[] = [];
  const refs: RunReference[] = [];
  const people: SourcePerson[] = [];
  for (const run of rows) {
    const g = await gatherRun(s, run.id);
    runs.push({
      runId: run.id,
      kind: run.kind as RunInfo['kind'],
      periodFrom: run.periodFrom,
      periodTo: run.periodTo,
      payDate: run.payDate,
      label: run.label ?? null,
      status: run.status as RunInfo['status'],
    });
    refs.push({
      runId: run.id,
      employerContributions: g.figures.employerContributions,
      deductions: g.figures.deductions,
      establishments: g.summary.establishments.map((e) => ({
        totalEpfWages: BigInt(e.totalEpfWages),
        adminCharges: BigInt(e.adminCharges),
        topUp: BigInt(e.topUp),
      })),
    });
    const settings = g.people.length
      ? await s.tx
          .select({
            employmentId: contributionSettings.employmentId,
            stateCode: contributionSettings.stateCode,
          })
          .from(contributionSettings)
          .where(
            and(
              eq(contributionSettings.orgId, s.actor.orgId),
              inArray(
                contributionSettings.employmentId,
                g.people.map((p) => p.employmentId),
              ),
              inArray(contributionSettings.status, ['active', 'superseded']),
              sql`${contributionSettings.effectiveFrom} <= ${input.periodTo}`,
              sql`(${contributionSettings.effectiveTo} is null or ${contributionSettings.effectiveTo} >= ${input.periodTo})`,
            ),
          )
      : [];
    for (const row of settings) settingStates.set(row.employmentId, row.stateCode);
    for (const p of g.people) {
      const sheet = g.sheets.get(p.personId);
      const lineOf = (code: string) =>
        sheet?.sections.flatMap((x) => x.lines).find((l) => l.code === code);
      const wage = (codes: readonly string[], variable: string): bigint | null => {
        for (const code of codes) {
          const line = lineOf(code);
          const value = line ? stepMoney(line.explain, variable) : null;
          if (value !== null) return value;
        }
        return null;
      };
      people.push({
        personId: p.personId,
        employeeCode: p.employeeCode,
        name: p.name,
        runId: run.id,
        runKind: run.kind as SourcePerson['runKind'],
        state: p.state,
        workState:
          settingStates.get(p.employmentId) ??
          (p.dims.locationId ? (states.get(p.dims.locationId) ?? null) : null),
        lines: p.lines.map(
          (l): SourceLine => ({
            code: l.code,
            section: l.section,
            effect: l.effect,
            amount: l.amount,
            forPeriod: l.forPeriod,
          }),
        ),
        gross: p.totals.gross,
        time: sheet?.time
          ? {
              payableDays: sheet.time.payableDays,
              lopDays: sheet.time.lopDays,
              employedFrom: sheet.time.employedFrom,
              employedTo: sheet.time.employedTo,
            }
          : null,
        wages: {
          pfWage: wage(PF_CODES, 'pf_wage'),
          contributionWage: wage(PF_CODES, 'contribution_wage'),
          epsWage: wage(['pf.eps', 'pf.employer_epf'], 'eps_wage'),
          esiWage: wage(ESI_CODES, 'esi_wage'),
        },
      });
    }
  }
  return {
    runs,
    refs,
    people,
    edliCeiling: edliCeiling(book, input.periodFrom),
  };
}
