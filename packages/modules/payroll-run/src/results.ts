import { and, asc, eq, inArray } from '@solarhr/db/orm';
import { payrollRunPeople, payrollRuns, people } from '@solarhr/db';
import { ConflictError, NotFoundError, type ScopedSession } from '@solarhr/core';
import { personCondition } from '@solarhr/module-people';
import { fromJson, type EmployeeInput, type EmployeeResult } from '@solarhr/payroll';
import { AUDIT, SEAL } from './constants';
import { can, namesOf, require_, unseal } from './context';
import type { RowExtras } from './gather';
import { payrollRunPermissions as p } from './permissions';
import { paidReleaseWhere, paysRelease } from './release-check';
import { runsResource } from './resources';
import { carriedNames } from './sources';
import {
  blockWords,
  formatExplainSteps,
  issueWords,
  lineWords,
  oneOffKind,
  ARREARS_SECTION,
  arrearsCauseOf,
  arrearsPeriodOf,
  lawWords,
  taxLineWords,
  totalsOnlyLines,
  totalsOnlyTds,
  type ArrearsCause,
  SECTION_WORDS,
  type RunTotals,
} from './pure';
import { unseal as unsealText } from './context';
import { withAbsenceReasons } from './supplementary';

/*
 * Reading a run's results: the people table, one person's calculation sheet, and the read functions
 * later packages use (payslips, registers, the bank file, the journal, filings). Pay figures are
 * sealed; every function here that opens them needs `payroll.result.read` on top of the run's own read
 * right, and opening one person's sheet writes an audit entry. Amounts leave as text (paise), because
 * the transport carries no bigint.
 */

const T = (n: bigint) => n.toString();

/** The tax-declarations module's verifier right: this package does not depend on that module. */
const HEAD_DETAIL = 'tax.declaration.verify';

export interface PersonRowView {
  personId: string;
  personName: string;
  employeeCode: string | null;
  state: 'included' | 'excluded' | 'held';
  mode: 'full' | 'one_off' | 'release';
  reason: string | null;
  resultStatus: 'ok' | 'blocked' | null;
  issueCodes: string[];
  releasesHold: boolean;
  /** Paise as text; null unless the reader holds `payroll.result.read`. */
  gross: string | null;
  deductions: string | null;
  net: string | null;
  employerCost: string | null;
  /** What this row pays out in the run (own net unless held, plus a released hold). */
  payNet: string | null;
  flags: string[];
  /** WP-39: paid one-off items after their employment ended (no days, no salary). */
  afterExit: boolean;
}

async function personNames(s: ScopedSession, ids: readonly string[]) {
  const names = await namesOf(s, ids);
  return names;
}

/** The people of a run with their figures (when allowed). Needs `payroll.run.read`. */
export async function listRunPeople(
  s: ScopedSession,
  input: { runId: string },
): Promise<PersonRowView[]> {
  require_(s, p['payroll.run.read']);
  const run = await s.get(runsResource, input.runId);
  const rows = await s.tx
    .select()
    .from(payrollRunPeople)
    .where(and(eq(payrollRunPeople.orgId, s.actor.orgId), eq(payrollRunPeople.runId, run.id)));
  const names = await personNames(
    s,
    rows.map((r) => r.personId),
  );
  const code = new Map<string, string | null>();
  const codes = await s.tx.execute<{ person_id: string; code: string | null }>(
    sqlCodes(
      s.actor.orgId,
      rows.map((r) => r.personId),
    ),
  );
  for (const r of codes.rows) code.set(r.person_id, r.code);
  const amounts = can(s, p['payroll.result.read']);
  // Why each was left out, with an absence choice's own words for those who may read the case.
  const reasons = await withAbsenceReasons(
    s,
    run.periodFrom,
    new Map(rows.flatMap((r) => (r.reason ? [[r.personId, r.reason] as const] : []))),
  );
  const out: PersonRowView[] = [];
  for (const r of rows) {
    const view: PersonRowView = {
      personId: r.personId,
      personName: names.get(r.personId) ?? '',
      employeeCode: code.get(r.personId) ?? null,
      state: r.state as PersonRowView['state'],
      mode: r.mode as PersonRowView['mode'],
      reason: reasons.get(r.personId) ?? null,
      resultStatus: (r.resultStatus as PersonRowView['resultStatus']) ?? null,
      issueCodes: r.issueCodes,
      releasesHold: paysRelease(r),
      afterExit: r.afterExit,
      gross: null,
      deductions: null,
      net: null,
      employerCost: null,
      payNet: null,
      flags: [],
    };
    if (amounts && r.resultEnc) {
      const result = fromJson<EmployeeResult>(await unseal(s, SEAL.result, r.resultEnc));
      view.gross = T(result.totals.gross);
      view.deductions = T(result.totals.deductions);
      view.net = T(result.totals.net);
      view.employerCost = T(result.totals.employerCost);
      view.payNet = r.state === 'held' || result.status !== 'ok' ? '0' : T(result.totals.net);
      const flags = new Set<string>();
      if (result.lines.some((l) => l.section === 'arrears' && l.amount !== 0n)) {
        const extras = r.extrasEnc
          ? fromJson<RowExtras>(await unseal(s, SEAL.extras, r.extrasEnc))
          : null;
        const known = {
          lateLop: (extras?.time.lateLop ?? []).map((l) => l.payPeriodFrom),
          reversals: (extras?.time.reversals ?? []).map((l) => l.payPeriodFrom),
        };
        for (const l of result.lines.filter((x) => x.section === 'arrears' && x.amount !== 0n))
          flags.add(
            ARREARS_SECTION[
              arrearsCauseOf(arrearsPeriodOf(l.code) ?? l.forPeriod ?? null, known, l.amount)
            ],
          );
      }
      if (result.lines.some((l) => oneOffKind(l.code) === 'ot')) flags.add('overtime');
      if (result.lines.some((l) => ['adj', 'src'].includes(oneOffKind(l.code) ?? '')))
        flags.add('adjustment');
      if (result.facts.time && result.facts.time.lopDays !== '0') flags.add('loss_of_pay');
      if (result.facts.time && result.facts.time.employedFrom > run.periodFrom) flags.add('joined');
      if (result.facts.time && result.facts.time.employedTo < run.periodTo) flags.add('left');
      view.flags = [...flags];
    }
    if (r.afterExit) view.flags.push('after_exit');
    if (r.state === 'held') view.flags.push('held');
    if (paysRelease(r)) view.flags.push('release');
    out.push(view);
  }
  return out.sort((a, b) =>
    a.personName < b.personName ? -1 : a.personName > b.personName ? 1 : 0,
  );
}

import { sql } from '@solarhr/db/orm';
function sqlCodes(orgId: string, personIds: readonly string[]) {
  if (personIds.length === 0)
    return sql`select null::uuid as person_id, null::text as code where false`;
  return sql`select e.person_id, d.employee_code as code
               from employments e left join employment_details d on d.employment_id = e.id
              where e.org_id = ${orgId}::uuid and e.continued_by_employment_id is null
                and e.person_id in (${sql.join(
                  personIds.map((id) => sql`${id}::uuid`),
                  sql`, `,
                )})`;
}

export interface SheetLine {
  code: string;
  section: string;
  effect: 'earning' | 'deduction' | 'employer';
  /** The line in words. */
  label: string;
  /** Paise as text. */
  amount: string;
  requested: string | null;
  taxable: boolean | null;
  forPeriod: string | null;
  /** One plain sentence where the system can say it, else null. */
  sentence: { key: string; params: Record<string, string> } | null;
  explain: { title: string; steps: { depth: number; text: string; value: string }[] }[];
}

export interface PersonSheet {
  personId: string;
  personName: string;
  employeeCode: string | null;
  state: PersonRowView['state'];
  mode: PersonRowView['mode'];
  reason: string | null;
  period: { from: string; to: string; payDate: string };
  status: 'ok' | 'blocked';
  time: {
    employedFrom: string;
    employedTo: string;
    employedDays: string;
    basisDays: string;
    payableDays: string;
    lopDays: string;
  } | null;
  attendance: {
    from: string | null;
    to: string | null;
    inSnapshot: boolean;
    overtimeMinutes: number;
    lateLop: { payPeriodFrom: string; milli: number }[];
    reversals: { payPeriodFrom: string; milli: number }[];
  } | null;
  sections: { section: string; heading: string; lines: SheetLine[] }[];
  /**
   * WP-39: a payment after exit: the last day of employment, which levies the after-exit pack
   * applied, and whether a PAN was on record. Null for everyone else.
   */
  afterExit: NonNullable<EmployeeResult['facts']['afterExit']> | null;
  totals: {
    gross: string;
    deductions: string;
    net: string;
    employerContributions: string;
    employerCost: string;
  };
  carryForwards: { code: string; type: string; amount: string; reason: string }[];
  issues: { code: string; severity: 'warning' | 'blocking'; words: string }[];
  adjustments: { label: string; kind: string; amount: string; reason: string }[];
  sources: {
    key: string;
    label: string;
    items: { label: string; kind: string; amount: string }[];
  }[];
  priced: { code: string; label: string; explain: string[] }[];
  tax: {
    law: string;
    taxYear: string;
    regime: { requested: string; applied: string; change: string };
    comparison: { new: string; old: string; lower: string; difference: string };
    proofsOnly: boolean;
    regimes: {
      regime: string;
      annualTax: string;
      lines: {
        key: string;
        label: string;
        role: string;
        amount: string;
        reference: string | null;
      }[];
    }[];
    tds: {
      method: string;
      amount: string;
      lines: { key: string; label: string; role: string; amount: string }[];
    };
  } | null;
  /** Rule versions used, as ids: shown only to people who may see the rules. */
  versionIds: string[];
  /** Paise of a hold this row releases in this run, as text. */
  releasedNet: string | null;
}

const monthWords = (iso: string) => {
  const names = [
    'January',
    'February',
    'March',
    'April',
    'May',
    'June',
    'July',
    'August',
    'September',
    'October',
    'November',
    'December',
  ];
  const [y, m] = iso.split('-').map(Number) as [number, number];
  return `${names[m - 1]} ${y}`;
};

/** A source's own name for what it carried, or the engine's neutral words. */
const carriedLabel = (name: string | undefined, fallback: string): string =>
  name ? `${name}, carried from an earlier month` : fallback;

function sentenceFor(
  line: EmployeeResult['lines'][number],
  result: EmployeeResult,
  cause: ArrearsCause,
): SheetLine['sentence'] {
  const time = result.facts.time;
  if (line.section === 'earnings' && time && line.code.startsWith('earning.'))
    return { key: 'prorated', params: { payable: time.payableDays, basis: time.basisDays } };
  if (line.code.startsWith('arrears.') && line.forPeriod)
    return {
      key: cause === 'late_lop' ? 'lateLop' : cause === 'reversal' ? 'lopTakenBack' : 'arrears',
      params: { period: monthWords(line.forPeriod) },
    };
  if (line.code === 'pf.employee' && result.facts.pf)
    return { key: 'pf', params: { wage: T(result.facts.pf.contributionWage) } };
  if (line.code === 'tds' && result.facts.tax)
    return { key: 'tds', params: { regime: result.facts.tax['regime'] ?? '' } };
  if (oneOffKind(line.code) === 'ot') return { key: 'overtime', params: {} };
  return null;
}

/** Whether the caller's grant of a permission covers this person. */
async function inScope(s: ScopedSession, permission: string, personId: string): Promise<boolean> {
  const condition = await personCondition(s, permission);
  const [seen] = await s.tx
    .select({ id: people.id })
    .from(people)
    .where(and(condition, eq(people.id, personId)));
  return seen !== undefined;
}

/** One person's calculation sheet: every line with its explanation, the tax sheet, the issues. Needs `payroll.result.read`; the opening is audited. */
export async function getPersonSheet(
  s: ScopedSession,
  input: { runId: string; personId: string },
): Promise<PersonSheet> {
  require_(s, p['payroll.run.read']);
  require_(s, p['payroll.result.read']);
  const run = await s.get(runsResource, input.runId);
  const [row] = await s.tx
    .select()
    .from(payrollRunPeople)
    .where(and(eq(payrollRunPeople.runId, run.id), eq(payrollRunPeople.personId, input.personId)));
  if (!row) throw new NotFoundError();
  if (!row.resultEnc) throw new ConflictError('errors.payrollRun.noResult');
  const result = fromJson<EmployeeResult>(await unseal(s, SEAL.result, row.resultEnc));
  const extras = row.extrasEnc
    ? fromJson<RowExtras>(await unseal(s, SEAL.extras, row.extrasEnc))
    : null;
  const names = await personNames(s, [row.personId]);
  const [codeRow] = (
    await s.tx.execute<{ person_id: string; code: string | null }>(
      sqlCodes(s.actor.orgId, [row.personId]),
    )
  ).rows;
  await s.audit({
    action: 'payroll.result.opened',
    entityType: AUDIT.result,
    entityId: row.id,
    metadata: { runId: run.id, personId: row.personId },
  });
  let releasedNet: string | null = null;
  if (paysRelease(row)) {
    const [held] = await s.tx
      .select()
      .from(payrollRunPeople)
      .where(eq(payrollRunPeople.id, row.releasesRowId));
    if (held?.resultEnc) {
      const r = fromJson<EmployeeResult>(await unseal(s, SEAL.result, held.resultEnc));
      releasedNet = T(r.totals.net);
    }
  }
  const sections: PersonSheet['sections'] = [];
  const bySection = new Map<string, SheetLine[]>();
  const known = {
    lateLop: (extras?.time.lateLop ?? []).map((l) => l.payPeriodFrom),
    reversals: (extras?.time.reversals ?? []).map((l) => l.payPeriodFrom),
  };
  const carried = await carriedNames(
    s,
    result.lines.filter((l) => l.code.startsWith('carried.')).map((l) => l.code.slice(8)),
  );
  for (const line of result.lines) {
    const cause: ArrearsCause =
      line.section === 'arrears'
        ? arrearsCauseOf(arrearsPeriodOf(line.code) ?? line.forPeriod ?? null, known, line.amount)
        : 'revision';
    const section = line.section === 'arrears' ? ARREARS_SECTION[cause] : line.section;
    const list = bySection.get(section) ?? [];
    list.push({
      code: line.code,
      section,
      effect: line.effect,
      label: line.code.startsWith('carried.')
        ? carriedLabel(carried.get(line.code.slice(8)), lineWords(line, monthWords, cause))
        : lineWords(line, monthWords, cause),
      amount: T(line.amount),
      requested: line.requested !== undefined ? T(line.requested) : null,
      taxable: line.taxable ?? null,
      forPeriod: line.forPeriod ?? null,
      sentence: sentenceFor(line, result, cause),
      explain: line.explain.map((b) => ({
        title: blockWords(b.title),
        steps: formatExplainSteps(b.steps),
      })),
    });
    bySection.set(section, list);
  }
  for (const [section, lines] of bySection)
    sections.push({ section, heading: SECTION_WORDS[section] ?? section, lines });
  const sheet = result.taxSheet;
  // What a person claims (heads, rent, loans, an earlier employer) is shown to a declaration
  // verifier and to the person; everyone else who may open the sheet sees the totals.
  const [whose] = await s.tx
    .select({ userId: people.userId })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), eq(people.id, row.personId)));
  const headDetail =
    (s.actor.userId !== null && whose?.userId === s.actor.userId) ||
    (can(s, HEAD_DETAIL) && (await inScope(s, HEAD_DETAIL, row.personId)));
  const lines = <L extends { key: string }>(all: L[], totals: (x: L[]) => L[]) =>
    headDetail ? all : totals(all);
  return {
    personId: row.personId,
    personName: names.get(row.personId) ?? '',
    employeeCode: codeRow?.code ?? null,
    state: row.state as PersonRowView['state'],
    mode: row.mode as PersonRowView['mode'],
    reason: row.reason,
    period: { from: run.periodFrom, to: run.periodTo, payDate: run.payDate },
    status: result.status,
    time: result.facts.time ?? null,
    afterExit: result.facts.afterExit ?? null,
    attendance:
      extras && !row.afterExit
        ? {
            from: extras.time.attendanceFrom,
            to: extras.time.attendanceTo,
            inSnapshot: extras.time.inSnapshot,
            overtimeMinutes: extras.time.overtimeMinutes,
            lateLop: extras.time.lateLop,
            reversals: extras.time.reversals,
          }
        : null,
    sections,
    totals: {
      gross: T(result.totals.gross),
      deductions: T(result.totals.deductions),
      net: T(result.totals.net),
      employerContributions: T(result.totals.employerContributions),
      employerCost: T(result.totals.employerCost),
    },
    carryForwards: result.carryForwards.map((c) => ({
      code: c.code,
      type: c.type,
      amount: T(c.amount),
      reason: c.reason,
    })),
    issues: [...new Map(result.issues.map((i) => [`${i.code}:${i.severity}`, i])).values()].map(
      (i) => ({
        code: i.code,
        severity: i.severity,
        words: issueWords(i.code),
      }),
    ),
    adjustments: (extras?.adjustments ?? []).map((a) => ({
      label: a.label,
      kind: a.kind,
      amount: T(a.amount),
      reason: a.reason,
    })),
    sources: (extras?.sources ?? []).map((src) => ({
      key: src.key,
      label: src.label,
      items: src.items.map((i) => ({ label: i.label, kind: i.kind, amount: T(i.amount) })),
    })),
    priced: (extras?.priced ?? []).map((x) => ({
      code: x.code,
      label: x.label,
      explain: x.explain,
    })),
    tax: sheet
      ? {
          law: lawWords(sheet.law),
          taxYear: sheet.taxYear,
          regime: {
            requested: sheet.regime.requested,
            applied: sheet.regime.applied,
            change: sheet.regime.change,
          },
          comparison: {
            new: T(sheet.comparison.new),
            old: T(sheet.comparison.old),
            lower: sheet.comparison.lower,
            difference: T(sheet.comparison.difference),
          },
          proofsOnly: sheet.proofsOnly,
          regimes: sheet.regimes.map((r) => ({
            regime: r.regime,
            annualTax: T(r.annualTax),
            lines: lines(
              r.lines.map((l) => ({
                key: l.key,
                label: taxLineWords(l.key, l.labelKey),
                role: l.role as string,
                amount: T(l.amount),
                reference: l.reference ? `${l.reference.section}` : null,
              })),
              totalsOnlyLines,
            ),
          })),
          tds: {
            method: sheet.tds.method,
            amount: T(sheet.tds.amount),
            lines: lines(
              sheet.tds.lines.map((l) => ({
                key: l.key,
                label: taxLineWords(l.key, l.labelKey),
                role: l.role as string,
                amount: T(l.amount),
              })),
              totalsOnlyTds,
            ),
          },
        }
      : null,
    versionIds: [...result.pin.versionIds],
    releasedNet,
  };
}

// ---------------------------------------------------------------------------------------------
// Read functions for later packages (locked runs only).

export interface RunSummary {
  runId: string;
  kind: 'regular' | 'supplementary' | 'off_cycle';
  status: 'locked' | 'paid';
  payGroupId: string;
  legalEntityId: string;
  periodFrom: string;
  periodTo: string;
  payDate: string;
  lockedAt: string;
  paid: { on: string; reference: string } | null;
  /** The people counted in the run, and the totals as text (paise). */
  totals: Record<keyof Omit<RunTotals, never>, string>;
  /** Rule versions used anywhere in the run. */
  versionIds: string[];
  policyVersionIds: string[];
  establishments: { entity: string; totalEpfWages: string; adminCharges: string; topUp: string }[];
}

export interface LockedLine {
  code: string;
  section: string;
  effect: 'earning' | 'deduction' | 'employer';
  /** The engine's label key (or the structure's own label): resolve with `lineWords`. */
  labelKey: string;
  labelParams: Record<string, string>;
  amount: string;
  forPeriod: string | null;
  taxable: boolean | null;
}

export interface LockedPerson {
  personId: string;
  employmentId: string;
  state: 'included' | 'held';
  mode: 'full' | 'one_off' | 'release';
  /** Whether the net is paid by this run (held people are not; releases are). */
  paidHere: boolean;
  /** Paise as text: the net paid out for this person by this run (own net unless held, plus a released hold). */
  payNet: string;
  lines: LockedLine[];
  totals: {
    gross: string;
    deductions: string;
    net: string;
    employerContributions: string;
    employerCost: string;
  };
  carryForwards: { code: string; type: string; amount: string; reason: string }[];
  taxSheet: unknown | null;
  versionIds: string[];
  /** The earlier run's row this one releases, if any. */
  releasesRowId: string | null;
  /** The calculation counted pay brought in from before this product paid them. */
  earlierPayElsewhere: boolean;
  /** WP-39: paid after the employment ended; `exitDate` is its last day (null otherwise). */
  afterExit: boolean;
  exitDate: string | null;
  /**
   * Held, released and paid apart, by date paid. `paidOn` is the day this run was paid (null until it
   * is). `ownNet` is the net of this run's own calculation; `heldNet` is the part of it held back (not
   * paid by this run, tax and statutory deductions already taken in this run's period); `releasedNet`
   * is an earlier held net paid by this run, with `releasedFrom` naming the run it was calculated in.
   * For a held row, `releasedIn` names the locked run that paid it, or null while it is still held.
   */
  paidOn: string | null;
  ownNet: string;
  heldNet: string;
  releasedNet: string;
  releasedFrom: { runId: string; periodFrom: string; payDate: string } | null;
  releasedIn: { runId: string; paidOn: string | null } | null;
}

async function lockedRun(s: ScopedSession, runId: string) {
  require_(s, p['payroll.run.read']);
  require_(s, p['payroll.result.read']);
  const run = await s.get(runsResource, runId);
  if (run.status !== 'locked' && run.status !== 'paid')
    throw new ConflictError('errors.payrollRun.notLocked');
  return run;
}

/** The summary of a locked or paid run. Needs `payroll.run.read` and `payroll.result.read`. */
export async function runSummary(s: ScopedSession, input: { runId: string }): Promise<RunSummary> {
  const run = await lockedRun(s, input.runId);
  const stored = fromJson<{
    totals: Record<string, bigint | number>;
    establishments: {
      entity: string;
      totalEpfWages: bigint;
      adminCharges: bigint;
      topUp: bigint;
    }[];
    pin: { versionIds: string[] };
    policyVersionIds: string[];
  }>(await unseal(s, SEAL.totals, run.totalsEnc!));
  return {
    runId: run.id,
    kind: run.kind as RunSummary['kind'],
    status: run.status as 'locked' | 'paid',
    payGroupId: run.payGroupId,
    legalEntityId: run.legalEntityId,
    periodFrom: run.periodFrom,
    periodTo: run.periodTo,
    payDate: run.payDate,
    lockedAt: run.lockedAt!.toISOString(),
    paid: run.paidOn ? { on: run.paidOn, reference: run.bankReference ?? '' } : null,
    totals: Object.fromEntries(
      Object.entries(stored.totals).map(([k, v]) => [k, String(v)]),
    ) as RunSummary['totals'],
    versionIds: stored.pin.versionIds,
    policyVersionIds: stored.policyVersionIds,
    establishments: stored.establishments.map((e) => ({
      entity: e.entity,
      totalEpfWages: T(e.totalEpfWages),
      adminCharges: T(e.adminCharges),
      topUp: T(e.topUp),
    })),
  };
}

/**
 * Every person of a locked or paid run with their lines (codes, label keys, amounts), employer lines,
 * the tax sheet and the rule versions. For payslips, registers, the bank file, the journal and
 * filings. Needs `payroll.run.read` and `payroll.result.read`; the read is audited once per call.
 */
export async function runPeopleLocked(
  s: ScopedSession,
  input: { runId: string },
): Promise<LockedPerson[]> {
  const run = await lockedRun(s, input.runId);
  const rows = await s.tx
    .select()
    .from(payrollRunPeople)
    .where(and(eq(payrollRunPeople.orgId, s.actor.orgId), eq(payrollRunPeople.runId, run.id)))
    .orderBy(asc(payrollRunPeople.personId));
  await s.audit({
    action: 'payroll.result.read_locked',
    entityType: AUDIT.run,
    entityId: run.id,
    metadata: { people: rows.length },
  });
  const out: LockedPerson[] = [];
  for (const r of rows) {
    if (r.state === 'excluded') continue;
    let result: EmployeeResult | null = null;
    if (r.resultEnc)
      result = fromJson<EmployeeResult>(await unsealText(s, SEAL.result, r.resultEnc));
    let released = 0n;
    let releasedFrom: LockedPerson['releasedFrom'] = null;
    // Released pay is shown only where it was paid: the one definition (`paysRelease`).
    if (paysRelease(r)) {
      const [held] = await s.tx
        .select()
        .from(payrollRunPeople)
        .where(eq(payrollRunPeople.id, r.releasesRowId));
      if (held?.resultEnc)
        released = fromJson<EmployeeResult>(await unsealText(s, SEAL.result, held.resultEnc)).totals
          .net;
      if (held) {
        const [from] = await s.tx.select().from(payrollRuns).where(eq(payrollRuns.id, held.runId));
        if (from)
          releasedFrom = { runId: from.id, periodFrom: from.periodFrom, payDate: from.payDate };
      }
    }
    let releasedIn: LockedPerson['releasedIn'] = null;
    if (r.state === 'held') {
      const [later] = await s.tx
        .select({ runId: payrollRuns.id, paidOn: payrollRuns.paidOn })
        .from(payrollRunPeople)
        .innerJoin(payrollRuns, eq(payrollRuns.id, payrollRunPeople.runId))
        .where(
          and(
            eq(payrollRunPeople.releasesRowId, r.id),
            paidReleaseWhere(payrollRunPeople),
            inArray(payrollRuns.status, ['locked', 'paid']),
          ),
        )
        .limit(1);
      if (later) releasedIn = { runId: later.runId, paidOn: later.paidOn ?? null };
    }
    const computed = result && result.status === 'ok' ? result.totals.net : 0n;
    const own = r.state === 'included' ? computed : 0n;
    out.push({
      personId: r.personId,
      employmentId: r.employmentId,
      state: r.state as 'included' | 'held',
      mode: r.mode as LockedPerson['mode'],
      paidHere: r.state === 'included' || released > 0n,
      payNet: T(own + released),
      lines: (result?.lines ?? []).map((l) => ({
        code: l.code,
        section: l.section,
        effect: l.effect,
        labelKey: l.labelKey,
        labelParams: { ...(l.labelParams ?? {}) },
        amount: T(l.amount),
        forPeriod: l.forPeriod ?? null,
        taxable: l.taxable ?? null,
      })),
      totals: result
        ? {
            gross: T(result.totals.gross),
            deductions: T(result.totals.deductions),
            net: T(result.totals.net),
            employerContributions: T(result.totals.employerContributions),
            employerCost: T(result.totals.employerCost),
          }
        : { gross: '0', deductions: '0', net: '0', employerContributions: '0', employerCost: '0' },
      carryForwards: (result?.carryForwards ?? []).map((c) => ({
        code: c.code,
        type: c.type,
        amount: T(c.amount),
        reason: c.reason,
      })),
      taxSheet: result?.taxSheet
        ? JSON.parse(
            JSON.stringify(result.taxSheet, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)),
          )
        : null,
      versionIds: result ? [...result.pin.versionIds] : [],
      releasesRowId: paysRelease(r) ? r.releasesRowId : null,
      earlierPayElsewhere: r.extrasEnc
        ? fromJson<RowExtras>(await unsealText(s, SEAL.extras, r.extrasEnc)).broughtIn === true
        : false,
      afterExit: r.afterExit,
      exitDate: result?.facts.afterExit?.exitDate ?? null,
      paidOn: run.paidOn ?? null,
      ownNet: T(computed),
      heldNet: T(r.state === 'held' ? computed : 0n),
      releasedNet: T(released),
      releasedFrom,
      releasedIn,
    });
  }
  return out;
}

export type { EmployeeInput };

// ---------------------------------------------------------------------------------------------
// Statutory facts for the filings (WP-36)

/**
 * What the engine stored about one person's statutory wages and days in a locked run: the wage bases
 * the contributions were worked out on, the days, and the state whose professional tax and welfare
 * fund rules applied. Amounts are paise as text; a fact the run did not compute is null.
 */
export interface StatutoryFacts {
  personId: string;
  state: 'included' | 'held';
  /** The state of the rule scope the engine used (professional tax, labour welfare fund), or null. */
  workState: string | null;
  /** Wage bases of the whole period (`pf_wage`, `esi_wage`). */
  pfWage: string | null;
  esiWage: string | null;
  /** The wage provident fund contributions were paid on (after the ceiling rule). */
  contributionWage: string | null;
  /** The pensionable wage (EPS), from the stored working of the EPS line; null when none was paid. */
  epsWage: string | null;
  /** Days paid and days of loss of pay, as the engine stored them. */
  payableDays: string | null;
  lopDays: string | null;
  employedFrom: string | null;
  employedTo: string | null;
}

const moneyOf = (v: bigint | undefined): string | null => (v === undefined ? null : T(v));

/**
 * The statutory facts of every person of a locked or paid run, read from the stored results without
 * opening anyone's calculation sheet. Needs `payroll.run.read` and `payroll.result.read`, applies the
 * run's scope, and writes one audit entry per call with the run and the number of people: never a value.
 */
export async function runStatutoryFacts(
  s: ScopedSession,
  input: { runId: string },
): Promise<StatutoryFacts[]> {
  const run = await lockedRun(s, input.runId);
  const rows = await s.tx
    .select()
    .from(payrollRunPeople)
    .where(and(eq(payrollRunPeople.orgId, s.actor.orgId), eq(payrollRunPeople.runId, run.id)))
    .orderBy(asc(payrollRunPeople.personId));
  await s.audit({
    action: 'payroll.result.statutory_facts_read',
    entityType: AUDIT.run,
    entityId: run.id,
    metadata: { people: rows.filter((r) => r.state !== 'excluded').length },
  });
  const out: StatutoryFacts[] = [];
  for (const r of rows) {
    if (r.state === 'excluded' || !r.resultEnc) continue;
    const result = fromJson<EmployeeResult>(await unsealText(s, SEAL.result, r.resultEnc));
    const employee = r.inputEnc
      ? fromJson<EmployeeInput>(await unsealText(s, SEAL.input, r.inputEnc))
      : null;
    // The pensionable wage is a working value of the EPS line, kept in its explanation.
    let eps: bigint | undefined;
    for (const line of result.lines.filter(
      (l) => l.code === 'pf.eps' || l.code === 'pf.employer_epf',
    ))
      for (const block of line.explain)
        for (const step of block.steps)
          if (eps === undefined && step.text === 'eps_wage' && step.raw.t === 'money')
            eps = step.raw.v;
    const hasEps = result.lines.some((l) => l.code === 'pf.eps' && l.amount !== 0n);
    out.push({
      personId: r.personId,
      state: r.state as 'included' | 'held',
      workState: employee?.scope.state ?? null,
      pfWage: moneyOf(result.facts.wageBases?.['pf_wage']),
      esiWage: moneyOf(result.facts.wageBases?.['esi_wage']),
      contributionWage: moneyOf(result.facts.pf?.contributionWage),
      epsWage: hasEps ? moneyOf(eps) : '0',
      payableDays: result.facts.time?.payableDays ?? null,
      lopDays: result.facts.time?.lopDays ?? null,
      employedFrom: result.facts.time?.employedFrom ?? null,
      employedTo: result.facts.time?.employedTo ?? null,
    });
  }
  return out;
}
