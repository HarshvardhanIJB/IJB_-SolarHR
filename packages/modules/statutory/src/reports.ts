import { sql } from '@solarhr/db/orm';
import { type ScopedSession } from '@solarhr/core';
import { registerReport, type Row } from '@solarhr/module-reports/registry';
import { addMonths, monthStart } from '@solarhr/module-reports/pure';
import { getCalendar, type Calendar, type CalendarRow } from './calendar';
import { statutoryPermissions as p } from './permissions';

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

type Dues = Pick<Calendar, 'entities' | 'rows' | 'gaps'>;
const cache = new WeakMap<ScopedSession, Promise<Dues>>();

const monthsFrom = (from: string, to: string) =>
  (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 +
  (Number(to.slice(5, 7)) - Number(from.slice(5, 7)));

/**
 * From the first month the system has a locked pay run or a filing record for (at least six months
 * back), to three months ahead. Overdue is overdue however old; months before the company used the
 * system are not made up.
 */
async function readCalendar(s: ScopedSession, today: string) {
  const { rows } = await s.tx.execute<{ first: string | null }>(sql`
    select least(
      (select min(period_from) from statutory_obligations where org_id = ${s.actor.orgId}::uuid),
      (select min(period_from) from payroll_runs
        where org_id = ${s.actor.orgId}::uuid and status in ('locked', 'paid'))
    )::text as first`);
  const recent = addMonths(monthStart(today), -6);
  const first = rows[0]?.first ? monthStart(rows[0].first) : recent;
  const end = addMonths(monthStart(today), 3);
  const found: Dues = { entities: [], rows: [], gaps: [] };
  // The calendar gives two years at a time.
  for (let from = first < recent ? first : recent; from < end; from = addMonths(from, 24)) {
    const part = await getCalendar(s, {
      fromMonth: from,
      months: Math.min(24, monthsFrom(from, end)),
    });
    found.entities = part.entities;
    found.rows.push(...part.rows);
    found.gaps.push(...part.gaps);
  }
  found.rows.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.key.localeCompare(b.key));
  return found;
}

function calendar(s: ScopedSession, today: string) {
  let pending = cache.get(s);
  if (!pending) cache.set(s, (pending = readCalendar(s, today)));
  return pending;
}

registerReport({
  id: 'statutory.dues',
  title: 'Statutory due dates',
  note: 'Filings and payments up to three months ahead, from the first month with a locked pay run or a filing record, with the due date the rule packs give. "Overdue" is past its date with no confirmed record.',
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
    return {
      rows,
      notice:
        data.gaps.length > 0
          ? 'The rule packs give no due date for some older filings: the compliance calendar names them, and they are not listed here.'
          : null,
    };
  },
});
