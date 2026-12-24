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

const cache = new WeakMap<ScopedSession, Promise<Calendar>>();
/** From six months back to three ahead. */
function calendar(s: ScopedSession, today: string) {
  let pending = cache.get(s);
  if (!pending)
    cache.set(
      s,
      (pending = getCalendar(s, { fromMonth: addMonths(monthStart(today), -6), months: 9 })),
    );
  return pending;
}

registerReport({
  id: 'statutory.dues',
  title: 'Statutory due dates',
  note: 'Filings and payments of the months from six back to three ahead, with the due date the rule packs give. "Overdue" is past its date with no confirmed record.',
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
    return data.rows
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
  },
});
