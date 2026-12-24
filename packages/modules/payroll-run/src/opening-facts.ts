import { and, eq, gte, inArray, lte, ne, sql } from '@solarhr/db/orm';
import { payrollRunPeople, payrollRuns } from '@solarhr/db';
import { ConflictError, type ScopedSession } from '@solarhr/core';
import { openingPaySource, type ApprovedCover } from './opening';
import {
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
  const [coverage, spans, paid] = [
    await source.coverage(s, {
      personIds: query.personIds,
      taxYear: { start: query.taxYear.start, label },
    }),
    await entitySpans(s, query.personIds),
    await firstPaidMonths(s, query.personIds, query.taxYear),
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
      }),
    });
  }
  return out;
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
  if (figures.length === 0) return [];
  const months = await source.months(s, { versionIds: figures.map((c) => c.id) });
  const out: EntityOpeningMonth[] = [];
  for (const cover of figures) {
    const rows = months.get(cover.id);
    if (!rows) throw new ConflictError('errors.payrollRun.openingWithheld');
    for (const row of rows) out.push({ ...row, legalEntityId: cover.legalEntityId });
  }
  return out;
}
