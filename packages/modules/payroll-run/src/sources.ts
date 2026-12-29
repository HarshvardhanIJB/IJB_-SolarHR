import { and, eq } from '@solarhr/db/orm';
import { payrollRunPeople } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';

/*
 * The seam later packages plug into: loans, reimbursements, incentives, benefit premiums. A source
 * returns, for the people of a run, one-off earnings, deductions and recoveries; the run adds them to
 * each person's engine input and shows every item on the run with the source's label. Sources are
 * registered once when their package is imported. This package knows none of them.
 */

export interface PayrollInputItem {
  /** Unique among this source's items for one person in one run (lowercase letters, digits, `_`, `.`, `-`). */
  code: string;
  /** Words shown on the calculation sheet. */
  label: string;
  kind: 'earning' | 'deduction' | 'recovery';
  /** Paise, positive. */
  amount: bigint;
  /** Earnings: the pay category (a `wages_definition.bases` variable) and whether it is taxable. */
  category?: string;
  taxable?: boolean;
  /** Deductions and recoveries: the priority type the policy ranks, and whether it is paid to a cooperative society. */
  recoveryType?: string;
  cooperative?: boolean;
}

export interface PayrollSourceRun {
  id: string;
  kind: 'regular' | 'supplementary' | 'off_cycle';
  legalEntityId: string;
  periodFrom: string;
  periodTo: string;
  payDate: string;
}

/**
 * A person of a run, as a source sees them. `afterExit` (WP-39, additive): their employment
 * (`employmentId`, in the run's legal entity) ended before the run's period and the run pays them
 * one-off items only, computed in the engine's after-exit mode. A source that has amounts due after
 * exit (a bonus today; arrears, an incentive or a refund later) returns them for such a person like
 * for anyone else; a source with nothing for former employees leaves them out.
 */
export interface PayrollSourcePerson {
  personId: string;
  employmentId: string;
  afterExit?: boolean;
}

/**
 * The people of a run whom it pays a month to, for a source whose items go with a month's pay:
 * everyone in a regular run; in a supplementary run those HR included as a whole month (someone added
 * for a one-off payment has had the month, and what goes with it, from the run that paid the month).
 * Nobody in an off-cycle run, and nobody paid after exit.
 */
export async function paidTheMonth(
  s: ScopedSession,
  run: Pick<PayrollSourceRun, 'id' | 'kind'>,
  people: readonly PayrollSourcePerson[],
): Promise<string[]> {
  if (run.kind === 'off_cycle') return [];
  const ids = people.filter((x) => !x.afterExit).map((x) => x.personId);
  if (run.kind === 'regular') return ids;
  const rows = await s.tx
    .select({ personId: payrollRunPeople.personId })
    .from(payrollRunPeople)
    .where(
      and(
        eq(payrollRunPeople.orgId, s.actor.orgId),
        eq(payrollRunPeople.runId, run.id),
        eq(payrollRunPeople.mode, 'full'),
      ),
    );
  const full = new Set(rows.map((r) => r.personId));
  return ids.filter((id) => full.has(id));
}

/**
 * Why the run asks. `compute`: the run stores what it gets (a compute); a source may commit to the
 * items here (take a claim, lock rows). `read`: the staleness fingerprint, the run checks and the pay
 * preview; the answer must be what a compute would get now, and the source must not lock or write.
 */
export type PayrollSourcePurpose = 'compute' | 'read';

/** Something a source would give a person of a run but for another run holding it. */
export interface HeldElsewhere {
  personId: string;
  /** The run that holds it. */
  runId: string;
  /** What is held, in words: "Expense claim EXP-00016". */
  what: string;
}

/** The statuses of a run that is not yet final: what it holds no other run takes. */
export const UNLOCKED_RUN_STATUSES = ['draft', 'verifying', 'approving', 'approved'] as const;

export interface PayrollInputSource {
  /** Stable key, lowercase letters, digits and `_`. Part of every item's line code. */
  key: string;
  /** Words shown next to the source's items. */
  label: string;
  /**
   * The items for the people of a run. Called with the session of the person computing (its scope
   * and permissions apply) and must give the same answer for the same facts: the run stores what it
   * got, and a recompute asks again.
   */
  load(
    s: ScopedSession,
    input: {
      run: PayrollSourceRun;
      people: PayrollSourcePerson[];
      purpose: PayrollSourcePurpose;
    },
  ): Promise<ReadonlyMap<string, readonly PayrollInputItem[]>>;
  /**
   * What other unfinished runs hold for these people, asked by the run's checks so that a claim or a
   * recovery is never left out without a word. Reads only. For a source that holds its items.
   */
  heldElsewhere?(
    s: ScopedSession,
    input: { run: PayrollSourceRun; personIds: string[] },
  ): Promise<HeldElsewhere[]>;
}

const sources = new Map<string, PayrollInputSource>();

export function registerPayrollInputSource(source: PayrollInputSource): void {
  if (!/^[a-z][a-z0-9_]{0,31}$/.test(source.key))
    throw new Error(`Invalid source key "${source.key}".`);
  sources.set(source.key, source);
}

export function listPayrollInputSources(): PayrollInputSource[] {
  return [...sources.values()].sort((a, b) => (a.key < b.key ? -1 : 1));
}

export function resetPayrollInputSources(): void {
  sources.clear();
}

/**
 * A shortfall carried from an earlier month is deducted by the engine without the words its source
 * gave it. A source names its own codes here (the codes without the `carried.` prefix), so the sheet
 * and the payslip say what is being recovered.
 */
export type CarriedNamer = (
  s: ScopedSession,
  codes: readonly string[],
) => Promise<ReadonlyMap<string, string>>;

const namers: CarriedNamer[] = [];

export function registerCarriedNamer(namer: CarriedNamer): void {
  namers.push(namer);
}

export async function carriedNames(
  s: ScopedSession,
  codes: readonly string[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (codes.length === 0) return out;
  for (const namer of namers) for (const [code, name] of await namer(s, codes)) out.set(code, name);
  return out;
}

/**
 * A deduction carried from an earlier month may no longer be owed by the time the next run is
 * computed (its loan was written off or closed). A source answers, for the carried codes it knows,
 * which ones must not be taken; a code no source speaks for is still owed.
 */
export type CarriedOwedCheck = (
  s: ScopedSession,
  codes: readonly string[],
) => Promise<ReadonlySet<string>>;

const owedChecks: CarriedOwedCheck[] = [];

export function registerCarriedOwedCheck(check: CarriedOwedCheck): void {
  owedChecks.push(check);
}

/** Of the carried codes, those no longer owed. */
export async function codesNoLongerOwed(
  s: ScopedSession,
  rows: Iterable<readonly { result: { carryForwards?: readonly { code: string }[] } }[]>,
): Promise<ReadonlySet<string>> {
  const codes = new Set<string>();
  for (const list of rows)
    for (const row of list) for (const c of row.result.carryForwards ?? []) codes.add(c.code);
  const out = new Set<string>();
  if (codes.size === 0) return out;
  for (const check of owedChecks) for (const code of await check(s, [...codes])) out.add(code);
  return out;
}
