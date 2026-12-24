import { ValidationError, type ScopedSession } from '@solarhr/core';
import { addMonths } from '@solarhr/module-reports/pure';
import { registerReport, type Row } from '@solarhr/module-reports/registry';
import { balancesOverview, type BalanceOverview } from './ledger';
import { leavePermissions as p } from './permissions';
import { listLeaveRequests } from './requests';

/*
 * The leave module's reports (WP-60): its balances overview and its request list, as they are.
 */

const cache = new WeakMap<ScopedSession, Promise<BalanceOverview>>();
function balances(s: ScopedSession, today: string) {
  let pending = cache.get(s);
  if (!pending) cache.set(s, (pending = balancesOverview(s, { asOf: today })));
  return pending;
}

const days = (milli: number) => milli / 1000;
/** What `listLeaveRequests` returns at most. */
const LIST_LIMIT = 1000;

registerReport({
  id: 'leave.balances',
  title: 'Leave balances',
  note: 'The balance of each leave type today, in days: the sum of the person’s leave ledger. People with no entries are not listed.',
  group: 'time',
  anyOf: [p['leave.balance.read']],
  wide: true,
  filters: [
    {
      key: 'type',
      label: 'Leave type',
      type: 'select',
      options: async ({ s, today }) =>
        (await balances(s, today)).types.map((t) => ({ value: t.id, label: t.name })),
    },
  ],
  columns: [
    { key: 'name', header: 'Name', type: 'text' },
    { key: 'code', header: 'Leave code', type: 'text' },
    { key: 'type', header: 'Leave type', type: 'text' },
    { key: 'balance', header: 'Days left', type: 'decimal' },
  ],
  rows: async ({ s, today, filters }) => {
    const data = await balances(s, today);
    return data.rows.flatMap((row) =>
      data.types
        .filter((t) => !filters.type || t.id === filters.type)
        .filter((t) => row.balances[t.id] !== undefined)
        .map((t): Row => ({
          name: row.personName,
          code: t.code,
          type: t.name,
          balance: days(row.balances[t.id]!),
        })),
    );
  },
});

const STATUS_WORDS: Record<string, string> = {
  pending: 'Waiting',
  sent_back: 'Sent back',
  approved: 'Approved',
  rejected: 'Refused',
  withdrawn: 'Withdrawn',
  cancelled: 'Cancelled',
};

registerReport({
  id: 'leave.requests',
  title: 'Leave taken and asked for',
  note: 'Leave requests that touch the dates chosen, from the last twelve months unless you say otherwise. Leave cut short ends on the day it was cut to.',
  group: 'time',
  anyOf: [p['leave.request.read']],
  wide: true,
  filters: [
    {
      key: 'from',
      label: 'From',
      type: 'date',
      initial: (today) => addMonths(`${today.slice(0, 7)}-01`, -11),
    },
    { key: 'to', label: 'To', type: 'date' },
    {
      key: 'status',
      label: 'Status',
      type: 'select',
      options: () => Object.entries(STATUS_WORDS).map(([value, label]) => ({ value, label })),
    },
  ],
  columns: [
    { key: 'name', header: 'Name', type: 'text' },
    { key: 'type', header: 'Leave type', type: 'text' },
    { key: 'from', header: 'First day', type: 'date' },
    { key: 'to', header: 'Last day', type: 'date' },
    { key: 'days', header: 'Days', type: 'decimal' },
    { key: 'status', header: 'Status', type: 'text' },
  ],
  rows: async ({ s, filters }) => {
    const found = await listLeaveRequests(s, {
      ...(filters.status ? { status: [filters.status as never] } : {}),
      ...(filters.from ? { from: filters.from } : {}),
      ...(filters.to ? { to: filters.to } : {}),
    });
    // The module's list stops at this many: a file that left some out would not say so.
    if (found.length >= LIST_LIMIT) throw new ValidationError('errors.reports.tooMany');
    return found
      .filter((r) => !filters.from || (r.effectiveTo ?? r.toDate) >= filters.from)
      .map((r): Row => ({
        name: r.personName,
        type: r.typeName,
        from: r.fromDate,
        to: r.effectiveTo ?? r.toDate,
        days: days(r.milliDays),
        status: STATUS_WORDS[r.status] ?? r.status,
      }));
  },
});
