import { ValidationError } from '@solarhr/core';
import { registerDataset, type DataRow } from '@solarhr/module-reports/datasets';
import { pageByDates } from '@solarhr/module-reports/pure';
import { balancesOverview } from './ledger';
import { leavePermissions as p } from './permissions';
import { listLeaveRequests } from './requests';

/*
 * Leave as report builder datasets (WP-61a): the module's own request list and balance overview.
 */

const days = (milli: number) => milli / 1000;
/** What `listLeaveRequests` returns at most. */
const LIST_LIMIT = 1000;
const STATUS_WORDS: Record<string, string> = {
  pending: 'Waiting',
  sent_back: 'Sent back',
  approved: 'Approved',
  rejected: 'Refused',
  withdrawn: 'Withdrawn',
  cancelled: 'Cancelled',
};

registerDataset({
  id: 'leave_requests',
  title: 'Leave requests',
  note: 'One row for each request for leave. Leave cut short ends on the day it was cut to.',
  group: 'time',
  anyOf: [p['leave.request.read']],
  fields: [
    { key: 'name', label: 'Name', type: 'text' },
    { key: 'type', label: 'Leave type', type: 'choice' },
    { key: 'from', label: 'First day', type: 'date' },
    { key: 'to', label: 'Last day', type: 'date' },
    { key: 'days', label: 'Days', type: 'decimal' },
    { key: 'status', label: 'Status', type: 'choice' },
  ],
  load: async ({ s, check }) => {
    // The module's list stops at a cap, so it is read a window of dates at a time until whole.
    const found = await pageByDates(
      (from, to) => {
        check();
        return listLeaveRequests(s, { from, to });
      },
      { from: '1900-01-01', to: '2999-12-31' },
      LIST_LIMIT,
    );
    if (!found) throw new ValidationError('errors.reports.tooMany');
    const rows: DataRow[] = found
      .sort(
        (a, b) => b.fromDate.localeCompare(a.fromDate) || a.personName.localeCompare(b.personName),
      )
      .map((r) => ({
        name: r.personName,
        type: r.typeName,
        from: r.fromDate,
        to: r.effectiveTo ?? r.toDate,
        days: days(r.milliDays),
        status: STATUS_WORDS[r.status] ?? r.status,
      }));
    return { rows };
  },
});

registerDataset({
  id: 'leave_balances',
  title: 'Leave balances',
  note: 'One row for each person for each leave type they have a balance of today, in days.',
  group: 'time',
  anyOf: [p['leave.balance.read']],
  fields: [
    { key: 'name', label: 'Name', type: 'text' },
    { key: 'code', label: 'Leave code', type: 'choice', initial: false },
    { key: 'type', label: 'Leave type', type: 'choice' },
    { key: 'balance', label: 'Days left', type: 'decimal' },
  ],
  load: async ({ s, today }) => {
    const data = await balancesOverview(s, { asOf: today });
    const rows: DataRow[] = data.rows.flatMap((row) =>
      data.types
        .filter((t) => row.balances[t.id] !== undefined)
        .map((t) => ({
          name: row.personName,
          code: t.code,
          type: t.name,
          balance: days(row.balances[t.id]!),
        })),
    );
    rows.sort((a, b) => String(a.name).localeCompare(String(b.name)));
    return { rows };
  },
});
