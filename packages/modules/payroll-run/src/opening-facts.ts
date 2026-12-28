import { and, eq, gte, inArray, lte, ne, sql } from '@solarhr/db/orm';
import { payrollPayGroups, payrollRunPeople, payrollRuns } from '@solarhr/db';
import { ConflictError, type ScopedSession } from '@solarhr/core';
import { COUNTRY } from './constants';
import { trustedSession } from './context';
import { loadMembers, taxMonthFactsOf } from './gather';
import { openingPaySource, type ApprovedCover } from './opening';
import { policyBook } from './policy';
import {
  addMonths,
  monthOf,
  openingStanding,
  type EntitySpan,
  type OpeningMonth,
  type OpeningStanding,
  type PayMonth,
} from './pure';

/*
 * What the pay run, its checks and the preview read about opening figures. The rules themselves are
 * in `pure/opening.ts`; this file loads the facts they work on.
 */

export interface TaxYearRef {
  start: string;
  end: string;
  label: string | null;
}

/** Each person's employments as dated spans per legal entity (a seat moved between entities splits). */
export async function entitySpans(
  s: ScopedSession,
  personIds: readonly string[],
): Promise<Map<string, EntitySpan[]>> {
  const out = new Map<string, EntitySpan[]>();
  if (personIds.length === 0) return out;
  const rows = await s.tx.execute<{
    person_id: string;
    legal_entity_id: string;
    from: string;
    to: string | null;
  }>(sql`
    select e.person_id, v.legal_entity_id,
           greatest(e.start_date, v.effective_from)::text as "from",
           least(e.end_date, v.effective_to)::text as "to"
      from employments e
      join position_versions v
        on v.org_id = e.org_id and v.position_id = e.position_id
       and (e.end_date is null or v.effective_from <= e.end_date)
       and (v.effective_to is null or v.effective_to >= e.start_date)
     where e.org_id = ${s.actor.orgId}::uuid and v.legal_entity_id is not null
       and e.person_id in (${sql.join(
         personIds.map((id) => sql`${id}::uuid`),
         sql`, `,
       )})`);
  for (const r of rows.rows) {
    const list = out.get(r.person_id) ?? [];
    list.push({ legalEntityId: r.legal_entity_id, from: r.from, to: r.to });
    out.set(r.person_id, list);
  }
  return out;
}

/** First month of the tax year this product paid each person in full, per legal entity (locked runs). */
export async function firstPaidMonths(
  s: ScopedSession,
  personIds: readonly string[],
  taxYear: { start: string; end: string },
): Promise<Map<string, Map<string, PayMonth>>> {
  const out = new Map<string, Map<string, PayMonth>>();
  if (personIds.length === 0) return out;
  const rows = await s.tx
    .select({
      personId: payrollRunPeople.personId,
      legalEntityId: payrollRuns.legalEntityId,
      periodFrom: payrollRuns.periodFrom,
    })
    .from(payrollRunPeople)
    .innerJoin(payrollRuns, eq(payrollRuns.id, payrollRunPeople.runId))
    .where(
      and(
        eq(payrollRunPeople.orgId, s.actor.orgId),
        inArray(payrollRunPeople.personId, [...personIds]),
        inArray(payrollRuns.status, ['locked', 'paid']),
        eq(payrollRunPeople.mode, 'full'),
        eq(payrollRunPeople.resultStatus, 'ok'),
        ne(payrollRunPeople.state, 'excluded'),
        gte(payrollRuns.periodFrom, taxYear.start),
        lte(payrollRuns.periodFrom, taxYear.end),
      ),
    );
  for (const r of rows) {
    const mine = out.get(r.personId) ?? new Map<string, PayMonth>();
    const month = monthOf(r.periodFrom);
    const had = mine.get(r.legalEntityId);
    if (had === undefined || month < had) mine.set(r.legalEntityId, month);
    out.set(r.personId, mine);
  }
  return out;
}

/**
 * The open regular and supplementary runs of the tax year that would pay a month's salary, by
 * person and month (`personId:YYYY-MM`), each with its pay group's name. A draft regular run not yet
 * computed counts its group's members.
 */
export async function openRunMonths(
  s: ScopedSession,
  personIds: readonly string[],
  taxYear: { start: string; end: string },
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (personIds.length === 0) return out;
  const runs = await s.tx
    .select({ run: payrollRuns, group: payrollPayGroups.name })
    .from(payrollRuns)
    .innerJoin(payrollPayGroups, eq(payrollPayGroups.id, payrollRuns.payGroupId))
    .where(
      and(
        eq(payrollRuns.orgId, s.actor.orgId),
        inArray(payrollRuns.status, ['draft', 'verifying', 'approving', 'approved']),
        inArray(payrollRuns.kind, ['regular', 'supplementary']),
        gte(payrollRuns.periodFrom, taxYear.start),
        lte(payrollRuns.periodFrom, taxYear.end),
      ),
    );
  if (runs.length === 0) return out;
  const wanted = new Set(personIds);
  const rows = await s.tx
    .select({
      runId: payrollRunPeople.runId,
      personId: payrollRunPeople.personId,
      state: payrollRunPeople.state,
      mode: payrollRunPeople.mode,
    })
    .from(payrollRunPeople)
    .where(
      and(
        eq(payrollRunPeople.orgId, s.actor.orgId),
        inArray(
          payrollRunPeople.runId,
          runs.map((r) => r.run.id),
        ),
        inArray(payrollRunPeople.personId, [...wanted]),
      ),
    );
  for (const { run, group } of runs) {
    const listed = rows.filter((r) => r.runId === run.id);
    const paid = new Set(
      listed.filter((r) => r.state !== 'excluded' && r.mode === 'full').map((r) => r.personId),
    );
    if (run.kind === 'regular' && run.status === 'draft') {
      const seen = new Set(listed.map((r) => r.personId));
      for (const m of await loadMembers(s, run))
        if (wanted.has(m.personId) && !seen.has(m.personId)) paid.add(m.personId);
    }
    for (const personId of paid) out.set(`${personId}:${monthOf(run.periodFrom)}`, group);
  }
  return out;
}

export interface PersonOpening {
  /** The signed-in user may not read this person's opening figures. */
  withheld: boolean;
  covers: readonly ApprovedCover[];
  standing: OpeningStanding;
}

/**
 * Where each person stands for a run of `runMonth`: what is approved and what is missing. No amount
 * is read. With no source registered, or no tax year, everyone is complete and nothing is held.
 * `ownEntity` (a payment after exit) asks only about the months that entity employed them.
 */
export async function openingStandings(
  s: ScopedSession,
  query: {
    personIds: readonly string[];
    taxYear: TaxYearRef;
    runMonth: PayMonth;
    ownEntity?: string;
  },
): Promise<Map<string, PersonOpening>> {
  const out = new Map<string, PersonOpening>();
  const source = openingPaySource();
  const { label } = query.taxYear;
  if (!source || label === null || query.personIds.length === 0) return out;
  const [coverage, spans, paid, nil] = [
    await source.coverage(s, {
      personIds: query.personIds,
      taxYear: { start: query.taxYear.start, label },
    }),
    await entitySpans(s, query.personIds),
    await firstPaidMonths(s, query.personIds, query.taxYear),
    await knownNilMonths(s, query),
  ];
  for (const personId of query.personIds) {
    const covers = coverage.get(personId);
    const own = query.ownEntity;
    const mine = (spans.get(personId) ?? []).filter((x) => !own || x.legalEntityId === own);
    const firstPaid = new Map(
      [...(paid.get(personId) ?? [])].filter(([entity]) => !own || entity === own),
    );
    out.set(personId, {
      withheld: covers === undefined,
      covers: covers ?? [],
      standing: openingStanding({
        spans: mine,
        taxYearStart: query.taxYear.start,
        runMonth: query.runMonth,
        covers: covers ?? [],
        firstPaid,
        knownNil: nil.get(personId),
      }),
    });
  }
  return out;
}

/** Per person, the earlier months their own pay group locked a regular run for (as the run reads). */
export async function knownNilMonths(
  s: ScopedSession,
  query: {
    personIds: readonly string[];
    taxYear: { start: string; end: string };
    runMonth: PayMonth;
    ownEntity?: string;
  },
): Promise<Map<string, ReadonlySet<PayMonth>>> {
  const facts = await taxMonthFactsOf(
    s,
    { periodFrom: `${query.runMonth}-01` },
    query.taxYear,
    query.personIds,
    query.ownEntity ? { legalEntityId: query.ownEntity } : {},
  );
  return new Map(
    [...facts].map(([id, f]) => [id, new Set(f.groupLockedPeriods.map((p) => monthOf(p)))]),
  );
}

export type EntityOpeningMonth = OpeningMonth & { legalEntityId: string };

/**
 * The approved month rows of one person's versions. Refuses when the signed-in user may not read
 * them: a run computed without them would deduct the wrong tax.
 */
export async function openingMonthsOf(
  s: ScopedSession,
  person: PersonOpening,
): Promise<EntityOpeningMonth[]> {
  const source = openingPaySource();
  if (!source) return [];
  if (person.withheld) throw new ConflictError('errors.payrollRun.openingWithheld');
  const figures = person.covers.filter((c) => c.kind === 'figures');
  const months = figures.length
    ? await source.months(s, { versionIds: figures.map((c) => c.id) })
    : new Map<string, readonly OpeningMonth[]>();
  const out: EntityOpeningMonth[] = [];
  for (const cover of person.covers) {
    // "No earlier pay" is a month with nothing paid for each month it names: the engine asks for
    // every month with this employer (house rent is tested against the months on record).
    const rows = cover.kind === 'figures' ? months.get(cover.id) : cover.months.map(nothingPaid);
    if (!rows) throw new ConflictError('errors.payrollRun.openingWithheld');
    for (const row of rows) out.push({ ...row, legalEntityId: cover.legalEntityId });
  }
  return out.sort((a, b) => (a.month < b.month ? -1 : a.month > b.month ? 1 : 0));
}

const nothingPaid = (month: string): OpeningMonth => ({
  month,
  taxableSalary: 0n,
  tds: 0n,
  professionalTax: 0n,
  basicSalary: 0n,
  hraReceived: 0n,
  gross: 0n,
  bonusWage: 0n,
  paidDays: '0',
  regime: null,
  esiCovered: false,
});

/** The regime applied in the latest month that was paid, if any. */
export const appliedRegime = (months: readonly OpeningMonth[]): 'new' | 'old' | undefined =>
  [...months].reverse().find((m) => m.regime !== null)?.regime ?? undefined;

/**
 * The months approved opening figures say were paid before this product, as
 * `personId|legalEntityId|first day of the month`. Read as the system does: it takes no amount.
 */
export async function monthsPaidBefore(
  s: ScopedSession,
  query: { personIds: readonly string[]; from: string; to: string },
): Promise<Set<string>> {
  const out = new Set<string>();
  const source = openingPaySource();
  if (!source || query.personIds.length === 0) return out;
  const t = trustedSession(s);
  const book = await policyBook(t);
  // The tax years the months lie in, by the income-tax pack in force in each.
  const years = new Map<string, { start: string; label: string }>();
  for (let month = `${monthOf(query.from)}-01`; month <= query.to;) {
    try {
      const r = book.resolve('income_tax', { date: month, scope: { country: COUNTRY } });
      years.set(r.text('tax_year'), { start: r.date('tax_year_start'), label: r.text('tax_year') });
    } catch {
      // No pack for that month: no figures can have been brought in under it.
    }
    month = `${addMonths(monthOf(month), 1)}-01`;
  }
  for (const taxYear of years.values()) {
    const coverage = await source.coverage(t, { personIds: query.personIds, taxYear });
    for (const [personId, covers] of coverage)
      for (const cover of covers)
        if (cover.kind === 'figures')
          for (const month of cover.months)
            out.add(`${personId}|${cover.legalEntityId}|${month}-01`);
  }
  return out;
}
