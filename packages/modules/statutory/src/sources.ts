import { and, asc, eq, inArray, sql } from '@solarhr/db/orm';
import { payrollRuns } from '@solarhr/db';
import { ConflictError, locationsResource, type ScopedSession } from '@solarhr/core';
import { figuresOf, loadRegisterPeople } from '@solarhr/module-payroll-outputs';
import { runStatutoryFacts, runSummary, runsResource } from '@solarhr/module-payroll-run';
import { delegated } from './context';
import { edliCeiling, ruleBook } from './rules';
import type { RunReference, SourceLine, SourcePerson } from './pure';

/*
 * What a filing is built from: the locked or paid runs of the entity for the month, read through the
 * payroll modules' own read functions (nothing is recomputed). The wages each contribution was worked
 * out on come from payroll-run's `runStatutoryFacts`: one audited read per run, no calculation sheet is
 * opened.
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
  // The state of a person's work location, for a person whose run did not name a state.
  const states = new Map(
    (await delegated(s, ['core.location.read']).list(locationsResource)).map((l) => [
      l.id,
      l.stateCode,
    ]),
  );
  const book = await ruleBook(s);
  const runs: RunInfo[] = [];
  const refs: RunReference[] = [];
  const people: SourcePerson[] = [];
  for (const run of rows) {
    const summary = await runSummary(s, { runId: run.id });
    const stored = await loadRegisterPeople(s, run.id);
    // The register rows are written by the worker after a run is locked: until then there is nothing to read.
    if (stored.length === 0) throw new ConflictError('errors.statutory.outputsPending');
    const facts = new Map(
      (await runStatutoryFacts(s, { runId: run.id })).map((f) => [f.personId, f]),
    );
    const figures = figuresOf(summary);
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
      employerContributions: figures.employerContributions,
      deductions: figures.deductions,
      establishments: summary.establishments.map((e) => ({
        totalEpfWages: BigInt(e.totalEpfWages),
        adminCharges: BigInt(e.adminCharges),
        topUp: BigInt(e.topUp),
      })),
    });
    const big = (text: string | null | undefined) => (text == null ? null : BigInt(text));
    for (const p of stored) {
      const f = facts.get(p.personId);
      people.push({
        personId: p.personId,
        employeeCode: p.employeeCode,
        name: p.name,
        runId: run.id,
        runKind: run.kind as SourcePerson['runKind'],
        state: p.state,
        workState:
          f?.workState ?? (p.dims.locationId ? (states.get(p.dims.locationId) ?? null) : null),
        lines: p.lines.map((l): SourceLine => ({
          code: l.code,
          section: l.section,
          effect: l.effect,
          amount: l.amount,
          forPeriod: l.forPeriod,
        })),
        gross: p.totals.gross,
        time:
          f && f.payableDays !== null
            ? {
                payableDays: f.payableDays,
                lopDays: f.lopDays ?? '0',
                employedFrom: f.employedFrom ?? run.periodFrom,
                employedTo: f.employedTo ?? run.periodTo,
              }
            : null,
        wages: {
          pfWage: big(f?.pfWage),
          contributionWage: big(f?.contributionWage),
          epsWage: big(f?.epsWage),
          esiWage: big(f?.esiWage),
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
