import { eq, sql } from '@solarhr/db/orm';
import { people } from '@solarhr/db';
import { ConflictError, hasPermission, type ScopedSession } from '@solarhr/core';
import {
  policyBook,
  type ApprovedCover,
  type OpeningMonth,
  type OpeningPaySource,
} from '@solarhr/module-payroll-run';
import { taxYearOn } from './context';
import { unsealMonths } from './data';

/*
 * What a pay run, a preview and a bonus read. The rows are reached through two database functions
 * that check the signed-in user themselves (migration guards): which months are accounted for, and
 * the sealed month rows. A refusal is never "nothing recorded".
 */

/** Who works out money from the wages of past months. */
const PREPARES = [
  'payroll.run.prepare',
  'settlements.settlement.prepare',
  'settlements.bonus.prepare',
];

const idList = (ids: readonly string[]) =>
  sql`array[${sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  )}]::uuid[]`;

type Mark = {
  person_id: string;
  id: string | null;
  legal_entity_id: string | null;
  kind: ApprovedCover['kind'] | null;
  version_no: number;
  months: string[] | null;
} & Record<string, unknown>;

export async function coverage(
  s: ScopedSession,
  query: { personIds: readonly string[]; taxYear: { label: string } },
): Promise<Map<string, ApprovedCover[]>> {
  const out = new Map<string, ApprovedCover[]>();
  if (query.personIds.length === 0) return out;
  const { rows } = await s.tx.execute<Mark>(
    sql`select * from opening_pay_marks(${s.actor.orgId}::uuid, ${query.taxYear.label}, ${idList(query.personIds)})`,
  );
  for (const row of rows) if (row.id === null) out.set(row.person_id, []);
  for (const row of rows)
    if (row.id !== null)
      out.get(row.person_id)?.push({
        id: row.id,
        legalEntityId: row.legal_entity_id!,
        kind: row.kind!,
        months: row.months ?? [],
      });
  return out;
}

export async function monthsOfVersions(
  s: ScopedSession,
  query: { versionIds: readonly string[] },
): Promise<Map<string, OpeningMonth[]>> {
  const out = new Map<string, OpeningMonth[]>();
  if (query.versionIds.length === 0) return out;
  const { rows } = await s.tx.execute<{ id: string; sealed: string }>(
    sql`select * from opening_pay_data(${s.actor.orgId}::uuid, ${idList(query.versionIds)})`,
  );
  for (const row of rows) out.set(row.id, await unsealMonths(s, row.sealed));
  return out;
}

async function monthsBetween(
  s: ScopedSession,
  query: { from: string; to: string; legalEntityId?: string; personIds?: readonly string[] },
): Promise<{ personId: string; month: OpeningMonth }[]> {
  let personIds = query.personIds;
  if (!personIds) {
    const rows = query.legalEntityId
      ? (
          await s.tx.execute<{ id: string }>(
            sql`select distinct e.person_id as id from employments e
                join position_versions v on v.org_id = e.org_id and v.position_id = e.position_id
                where e.org_id = ${s.actor.orgId}::uuid and v.legal_entity_id = ${query.legalEntityId}::uuid`,
          )
        ).rows
      : await s.tx.select({ id: people.id }).from(people).where(eq(people.orgId, s.actor.orgId));
    personIds = rows.map((r) => r.id);
  }
  // The range is a bonus accounting year, which need not be a tax year: both ends are asked.
  const book = await policyBook(s);
  const labels = new Set(
    [query.from, query.to].map((d) => taxYearOn(book, d)?.label).filter((l): l is string => !!l),
  );
  const covers = new Map<string, { personId: string; cover: ApprovedCover }>();
  for (const label of labels)
    for (const [personId, list] of await coverage(s, { personIds, taxYear: { label } }))
      for (const cover of list)
        if (
          cover.kind === 'figures' &&
          (!query.legalEntityId || cover.legalEntityId === query.legalEntityId)
        )
          covers.set(cover.id, { personId, cover });
  const months = await monthsOfVersions(s, { versionIds: [...covers.keys()] });
  const out: { personId: string; month: OpeningMonth }[] = [];
  for (const [id, { personId }] of covers) {
    const rows = months.get(id);
    if (!rows) {
      // A figure left out of a calculation would be a wrong one; a screen that only shows what
      // is on record (gratuity, read by HR or a director) goes without these months.
      if (PREPARES.some((permission) => hasPermission(s.actor, permission)))
        throw new ConflictError('errors.openingPay.withheld');
      continue;
    }
    for (const month of rows)
      if (month.month >= query.from.slice(0, 7) && month.month <= query.to.slice(0, 7))
        out.push({ personId, month });
  }
  return out;
}

async function broughtIn(
  s: ScopedSession,
  query: { personIds: readonly string[]; taxYearStart: string },
): Promise<Set<string>> {
  if (query.personIds.length === 0) return new Set();
  const { rows } = await s.tx.execute<{ person_id: string }>(
    sql`select * from opening_pay_brought_in(${s.actor.orgId}::uuid, ${query.taxYearStart}::date, ${idList(query.personIds)})`,
  );
  return new Set(rows.map((r) => r.person_id));
}

export const openingPaySource: OpeningPaySource = {
  coverage,
  months: monthsOfVersions,
  monthsBetween,
  broughtIn,
};
