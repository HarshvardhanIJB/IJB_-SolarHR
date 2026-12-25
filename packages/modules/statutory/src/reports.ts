import { and, eq, sql } from '@solarhr/db/orm';
import { legalEntityRegistrations } from '@solarhr/db';
import { type ScopedSession } from '@solarhr/core';
import { registerReport, type Row } from '@solarhr/module-reports/registry';
import { addMonths, monthStart } from '@solarhr/module-reports/pure';
import { calendarEntities, getCalendar, type Calendar, type CalendarRow } from './calendar';
import { statutoryPermissions as p } from './permissions';
import { obligationsFor, type DueLookup } from './pure';
import { dueLookup, ruleBook, type Gap } from './rules';

/*
 * The statutory module's report (WP-60): what its compliance calendar holds, as a list.
 */

const KIND_WORDS: Record<string, string> = {
  pf: 'Provident fund',
  esi: 'ESI',
  pt: 'Professional tax',
  lwf: 'Labour welfare fund',
  tds_deposit: 'TDS deposit',
  tds_quarterly: 'Quarterly TDS return',
};
const STATUS_WORDS: Record<CalendarRow['status'], string> = {
  upcoming: 'Due later',
  due_soon: 'Due soon',
  overdue: 'Overdue',
  filed: 'Filed',
  paid: 'Paid',
};
const done = (row: CalendarRow) => row.status === 'filed' || row.status === 'paid';

/** A filing of a month the calendar has no rule for: it cannot be dated, so it cannot be listed. */
interface Undated {
  entityId: string;
  kind: string;
  stateCode: string | null;
  periodFrom: string;
}
type Dues = Pick<Calendar, 'entities' | 'rows'> & { undated: Undated[] };
const cache = new WeakMap<ScopedSession, Promise<Dues>>();

const monthsFrom = (from: string, to: string) =>
  (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 +
  (Number(to.slice(5, 7)) - Number(from.slice(5, 7)));

/** Marks an obligation the registrations call for that no rule dates. */
const NO_RULE = '';

/**
 * The months read back for filings still to fall due. In the demo packs the longest wait is the
 * March quarter's TDS statement, keyed two months before its due date of 31 May.
 */
const LOOK_BACK_MONTHS = 6;

/**
 * Each company from the earlier of last month and the first month the system has a locked pay run
 * or a filing record of its own, to three months ahead; and from further back, whatever has still
 * to fall due. Overdue is overdue however old; months before a company used the system are not made
 * up.
 */
async function readCalendar(s: ScopedSession, today: string): Promise<Dues> {
  const org = s.actor.orgId;
  const { rows: firsts } = await s.tx.execute<{ id: string; first: string }>(sql`
    select legal_entity_id as id, min(period_from)::text as first from (
      select legal_entity_id, period_from from statutory_obligations where org_id = ${org}::uuid
      union all
      select legal_entity_id, period_from from payroll_runs
       where org_id = ${org}::uuid and status in ('locked', 'paid')
    ) used group by legal_entity_id`);
  const firstOf = new Map(firsts.map((r) => [r.id, monthStart(r.first)]));
  const lastMonth = addMonths(monthStart(today), -1);
  const lookBack = addMonths(monthStart(today), -LOOK_BACK_MONTHS);
  const end = addMonths(monthStart(today), 3);
  const book = await ruleBook(s);
  // The calendar's own lookup: null without a gap is a month the entry does not apply to; null with
  // one is a month there is no rule for.
  const due: DueLookup = (query) => {
    const gaps: Gap[] = [];
    const answer = dueLookup(book, gaps)(query);
    return answer ?? (gaps.length > 0 ? { date: NO_RULE, versionId: '' } : null);
  };
  const found: Dues = { entities: await calendarEntities(s), rows: [], undated: [] };
  for (const entity of found.entities) {
    const first = firstOf.get(entity.id);
    // A record made this month does not move the start past last month.
    const since = first && first < lastMonth ? first : lastMonth;
    // The calendar gives two years at a time.
    for (let from = since < lookBack ? since : lookBack; from < end; from = addMonths(from, 24)) {
      const part = await getCalendar(s, {
        legalEntityId: entity.id,
        fromMonth: from,
        months: Math.min(24, monthsFrom(from, end)),
      });
      found.rows.push(...part.rows.filter((r) => r.periodFrom >= since || r.dueDate >= today));
    }
    const registrations = await s.tx
      .select()
      .from(legalEntityRegistrations)
      .where(
        and(
          eq(legalEntityRegistrations.orgId, org),
          eq(legalEntityRegistrations.legalEntityId, entity.id),
        ),
      );
    const called = obligationsFor({
      registrations,
      due,
      fromMonth: since,
      months: monthsFrom(since, end),
    });
    for (const item of called) {
      if (item.dueDate !== NO_RULE) continue;
      const { kind, stateCode, periodFrom } = item;
      found.undated.push({ entityId: entity.id, kind, stateCode, periodFrom });
    }
  }
  found.rows.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.key.localeCompare(b.key));
  return found;
}

function calendar(s: ScopedSession, today: string) {
  let pending = cache.get(s);
  if (!pending) cache.set(s, (pending = readCalendar(s, today)));
  return pending;
}

const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
const monthWords = (date: string) => `${MONTHS[Number(date.slice(5, 7)) - 1]} ${date.slice(0, 4)}`;

/** The undated filings that belong in what is shown, in words; null when none do. */
function missingWords(
  undated: readonly Undated[],
  filters: Readonly<Record<string, string>>,
  today: string,
): string | null {
  const month = monthStart(today);
  const shown = undated.filter(
    (u) =>
      (!filters.entity || u.entityId === filters.entity) &&
      // Due soon can only be last month's or later; overdue only a month gone by.
      (filters.window !== '30' || u.periodFrom >= addMonths(month, -1)) &&
      (filters.window !== 'overdue' || u.periodFrom < month),
  );
  if (shown.length === 0) return null;
  const nameOf = (u: Undated) =>
    `${KIND_WORDS[u.kind] ?? u.kind}${u.stateCode ? ` (${u.stateCode})` : ''}`;
  const kinds = [...new Set(shown.map(nameOf))].sort().map((name) => {
    const months = shown
      .filter((u) => nameOf(u) === name)
      .map((u) => u.periodFrom)
      .sort();
    const span =
      months[0] === months.at(-1)
        ? monthWords(months[0]!)
        : `${monthWords(months[0]!)} to ${monthWords(months.at(-1)!)}`;
    return `${name} ${span} (${months.length})`;
  });
  return `Not listed, because the rule packs give no due date: ${kinds.join(', ')}.`;
}

registerReport({
  id: 'statutory.dues',
  title: 'Statutory due dates',
  note: 'Filings and payments up to three months ahead: for each company from its first month with a locked pay run or a filing record (at least last month), and anything older still to fall due, with the due date the rule packs give. "Overdue" is past its date with no confirmed record.',
  group: 'compliance',
  anyOf: [p['statutory.calendar.read']],
  wide: true,
  filters: [
    {
      key: 'window',
      label: 'Show',
      type: 'select',
      options: () => [
        { value: '30', label: 'Due in 30 days' },
        { value: 'overdue', label: 'Overdue' },
        { value: 'open', label: 'Not yet done' },
      ],
    },
    {
      key: 'entity',
      label: 'Legal entity',
      type: 'select',
      options: async ({ s, today }) =>
        (await calendar(s, today)).entities.map((e) => ({ value: e.id, label: e.name })),
    },
  ],
  columns: [
    { key: 'kind', header: 'Filing', type: 'text' },
    { key: 'entity', header: 'Legal entity', type: 'text' },
    { key: 'state', header: 'State', type: 'text' },
    { key: 'periodFrom', header: 'Period from', type: 'date' },
    { key: 'periodTo', header: 'Period to', type: 'date' },
    { key: 'dueDate', header: 'Due date', type: 'date' },
    { key: 'daysToDue', header: 'Days to go', type: 'integer' },
    { key: 'status', header: 'Status', type: 'text' },
    { key: 'owner', header: 'Owner', type: 'text' },
  ],
  rows: async ({ s, today, filters }) => {
    const data = await calendar(s, today);
    const rows = data.rows
      .filter((r) => !filters.entity || r.legalEntityId === filters.entity)
      .filter((r) =>
        filters.window === '30'
          ? !done(r) && r.daysToDue >= 0 && r.daysToDue <= 30
          : filters.window === 'overdue'
            ? r.status === 'overdue'
            : filters.window === 'open'
              ? !done(r)
              : true,
      )
      .map((r): Row => ({
        kind: KIND_WORDS[r.kind] ?? r.kind,
        entity: r.entityName,
        state: r.stateCode,
        periodFrom: r.periodFrom,
        periodTo: r.periodTo,
        dueDate: r.dueDate,
        daysToDue: r.daysToDue,
        status: STATUS_WORDS[r.status],
        owner: r.owner.label,
      }));
    return { rows, notice: missingWords(data.undated, filters, today) };
  },
});
