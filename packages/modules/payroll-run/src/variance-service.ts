import { and, desc, eq, inArray, lt } from '@solarhr/db/orm';
import {
  payrollRunPeople,
  payrollRuns,
  payrollVarianceReviews,
  rulePacks,
  ruleVersions,
} from '@solarhr/db';
import { type ScopedSession } from '@solarhr/core';
import { fromJson, type EmployeeInput, type EmployeeResult } from '@solarhr/payroll';
import { SEAL } from './constants';
import { namesOf, require_, unseal } from './context';
import type { RowExtras, RunRow } from './gather';
import { policyBook, readPolicy } from './policy';
import { payrollRunPermissions as p } from './permissions';
import { runsResource } from './resources';
import {
  runVariance,
  salaryKeyOf,
  varianceTotals,
  type PersonSnapshot,
  type Thresholds,
  type Variance,
} from './pure';

/*
 * Variance of a regular run against the previous locked run of its pay group: per person the change
 * in gross, deductions and net, with the reasons the system can name, and a flag where it is over the
 * thresholds held as data (or a person joined, left or is held). The verifier marks flagged people
 * as looked at before passing the run on.
 */

export interface VarianceView {
  available: boolean;
  previousRunId: string | null;
  previousPeriodFrom: string | null;
  thresholds: Thresholds;
  people: Variance[];
  totals: ReturnType<typeof varianceTotals>;
}

async function snapshots(s: ScopedSession, runId: string): Promise<Map<string, PersonSnapshot>> {
  const rows = await s.tx
    .select()
    .from(payrollRunPeople)
    .where(and(eq(payrollRunPeople.orgId, s.actor.orgId), eq(payrollRunPeople.runId, runId)));
  const out = new Map<string, PersonSnapshot>();
  for (const r of rows) {
    if (r.mode === 'release' || r.state === 'excluded' || !r.resultEnc || !r.inputEnc) continue;
    const result = fromJson<EmployeeResult>(await unseal(s, SEAL.result, r.resultEnc));
    const input = fromJson<EmployeeInput>(await unseal(s, SEAL.input, r.inputEnc));
    const extras = r.extrasEnc
      ? fromJson<RowExtras>(await unseal(s, SEAL.extras, r.extrasEnc))
      : null;
    out.set(r.personId, {
      lateLopPeriods: (extras?.time.lateLop ?? []).map((l) => l.payPeriodFrom),
      reversalPeriods: (extras?.time.reversals ?? []).map((l) => l.payPeriodFrom),
      state: r.state as 'included' | 'held',
      mode: r.mode as 'full' | 'one_off',
      blocked: result.status !== 'ok',
      totals: {
        gross: result.totals.gross,
        deductions: result.totals.deductions,
        net: result.totals.net,
        employerCost: result.totals.employerCost,
      },
      lopDays: result.facts.time?.lopDays ?? input.time.lopDays,
      lines: result.lines.map((l) => ({ code: l.code, section: l.section, amount: l.amount })),
      salaryKey: salaryKeyOf(input.salary.at(-1)),
      period: { from: input.period.from, to: input.period.to },
      joiningDate: input.employment.joiningDate,
      exitDate: input.employment.exitDate ?? null,
      pinIds: result.pin.versionIds,
    });
  }
  return out;
}

/** Variance of a run: internal (no permission check, decrypts); the public reads check the right first. */
export async function runVarianceView(s: ScopedSession, run: RunRow): Promise<VarianceView> {
  const book = await policyBook(s);
  const thresholds = readPolicy(book, run.payDate).thresholds;
  const empty: VarianceView = {
    available: false,
    previousRunId: null,
    previousPeriodFrom: null,
    thresholds,
    people: [],
    totals: varianceTotals([]),
  };
  if (run.kind !== 'regular') return empty;
  const [previous] = await s.tx
    .select()
    .from(payrollRuns)
    .where(
      and(
        eq(payrollRuns.orgId, s.actor.orgId),
        eq(payrollRuns.payGroupId, run.payGroupId),
        eq(payrollRuns.kind, 'regular'),
        inArray(payrollRuns.status, ['locked', 'paid']),
        lt(payrollRuns.periodFrom, run.periodFrom),
      ),
    )
    .orderBy(desc(payrollRuns.periodFrom))
    .limit(1);
  const current = await snapshots(s, run.id);
  const before = previous ? await snapshots(s, previous.id) : new Map<string, PersonSnapshot>();
  const people = runVariance(current, before, thresholds);
  return {
    available: !!previous,
    previousRunId: previous?.id ?? null,
    previousPeriodFrom: previous?.periodFrom ?? null,
    thresholds,
    people: previous ? people : people.map((v) => ({ ...v, flagged: false, flagReasons: [] })),
    totals: varianceTotals(people),
  };
}

export interface VarianceRowView {
  personId: string;
  personName: string;
  reasons: Variance['reasons'];
  flagged: boolean;
  flagReasons: Variance['flagReasons'];
  /** The rules that changed since last month, by the pack's own name and the date the change took effect. */
  rules: { name: string; from: string }[];
  reviewed: boolean;
  /** Paise as text. */
  gross: { previous: string; current: string; change: string };
  deductions: { previous: string; current: string; change: string };
  net: { previous: string; current: string; change: string };
}

const text = (x: { previous: bigint; current: bigint; change: bigint }) => ({
  previous: x.previous.toString(),
  current: x.current.toString(),
  change: x.change.toString(),
});

/** Rule versions (by the engine's version id) → the rule's display name and the date the version took effect. */
async function ruleNames(
  s: ScopedSession,
  versionKeys: readonly string[],
): Promise<Map<string, { name: string; from: string }>> {
  const out = new Map<string, { name: string; from: string }>();
  if (versionKeys.length === 0) return out;
  const versions = await s.tx
    .select({
      key: ruleVersions.versionKey,
      pack: ruleVersions.packKey,
      from: ruleVersions.effectiveFrom,
    })
    .from(ruleVersions)
    .where(
      and(
        eq(ruleVersions.orgId, s.actor.orgId),
        inArray(ruleVersions.versionKey, [...versionKeys]),
      ),
    );
  const packKeys = [...new Set(versions.map((v) => v.pack.split(':')[0]!))];
  const packs =
    packKeys.length === 0
      ? []
      : await s.tx
          .select({ key: rulePacks.key, label: rulePacks.label })
          .from(rulePacks)
          .where(and(eq(rulePacks.orgId, s.actor.orgId), inArray(rulePacks.key, packKeys)));
  const labels = new Map(packs.map((x) => [x.key, x.label]));
  for (const v of versions) {
    const pack = v.pack.split(':')[0]!;
    out.set(v.key, { name: labels.get(pack) ?? '', from: v.from });
  }
  return out;
}

/** The variance of a run against the previous one. Needs `payroll.result.read`. */
export async function getVariance(
  s: ScopedSession,
  input: { runId: string },
): Promise<{
  available: boolean;
  previousPeriodFrom: string | null;
  thresholds: { percentBp: string; amount: string };
  flagged: number;
  unreviewed: number;
  totals: {
    gross: ReturnType<typeof text>;
    deductions: ReturnType<typeof text>;
    net: ReturnType<typeof text>;
  };
  people: VarianceRowView[];
}> {
  require_(s, p['payroll.run.read']);
  require_(s, p['payroll.result.read']);
  const run = await s.get(runsResource, input.runId);
  const view = await runVarianceView(s, run);
  const names = await namesOf(
    s,
    view.people.map((v) => v.personId),
  );
  const reviewed = new Set(
    (
      await s.tx
        .select({ personId: payrollVarianceReviews.personId })
        .from(payrollVarianceReviews)
        .where(
          and(
            eq(payrollVarianceReviews.orgId, s.actor.orgId),
            eq(payrollVarianceReviews.runId, run.id),
          ),
        )
    ).map((r) => r.personId),
  );
  const named = await ruleNames(s, [...new Set(view.people.flatMap((v) => v.changedPins))]);
  const rulesOf = (pins: readonly string[]) => {
    // One chip per rule: a rule with several new versions is named once, with the latest date.
    const byName = new Map<string, string>();
    for (const pin of pins) {
      const n = named.get(pin);
      if (!n || n.name === '') continue;
      const had = byName.get(n.name);
      if (had === undefined || had < n.from) byName.set(n.name, n.from);
    }
    return [...byName.entries()]
      .map(([name, from]) => ({ name, from }))
      .sort((a, b) => (a.name < b.name ? -1 : 1));
  };
  const people = view.people.map((v) => ({
    personId: v.personId,
    rules: rulesOf(v.changedPins),
    personName: names.get(v.personId) ?? '',
    reasons: v.reasons,
    flagged: v.flagged,
    flagReasons: v.flagReasons,
    reviewed: reviewed.has(v.personId),
    gross: text(v.gross),
    deductions: text(v.deductions),
    net: text(v.net),
  }));
  return {
    available: view.available,
    previousPeriodFrom: view.previousPeriodFrom,
    thresholds: {
      percentBp: view.thresholds.percentBp.toString(),
      amount: view.thresholds.amount.toString(),
    },
    flagged: people.filter((x) => x.flagged).length,
    unreviewed: people.filter((x) => x.flagged && !x.reviewed).length,
    totals: {
      gross: text(view.totals.gross),
      deductions: text(view.totals.deductions),
      net: text(view.totals.net),
    },
    people,
  };
}
