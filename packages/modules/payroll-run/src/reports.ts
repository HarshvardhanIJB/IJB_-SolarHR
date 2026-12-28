import { payrollRuns } from '@solarhr/db';
import { type ScopedSession } from '@solarhr/core';
import { registerReport, type Row } from '@solarhr/module-reports/registry';
import { payrollRunPermissions as p } from './permissions';
import { runsResource } from './resources';
import { listRuns, type RunView } from './runs';

/*
 * The payroll run module's report (WP-60): the runs with their stored totals and the change in net
 * pay from the pay group's earlier month. Money columns need `payroll.result.read`.
 */

const money = [p['payroll.result.read']] as const;
const frozen = (run: RunView) => run.status === 'locked' || run.status === 'paid';

const KIND_WORDS: Record<string, string> = {
  regular: 'Regular',
  supplementary: 'Supplementary',
  off_cycle: 'Off-cycle',
};
const word = (value: string) => {
  const words = value.replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/** What `listRuns` returns at most. */
const RUN_LIMIT = 200;

/** The runs the viewer may see, one pay group at a time, so the cap is per group and not overall. */
export async function allRuns(s: ScopedSession): Promise<{ runs: RunView[]; capped: boolean }> {
  const groups = await s.tx
    .selectDistinct({ id: payrollRuns.payGroupId })
    .from(payrollRuns)
    .where(await s.where(runsResource, p['payroll.run.read']));
  const runs: RunView[] = [];
  let capped = false;
  for (const group of groups) {
    const found = await listRuns(s, { payGroupId: group.id });
    capped ||= found.length >= RUN_LIMIT;
    runs.push(...found);
  }
  runs.sort(
    (a, b) => b.periodFrom.localeCompare(a.periodFrom) || a.groupName.localeCompare(b.groupName),
  );
  return { runs, capped };
}

/** Net pay against the same pay group's earlier locked regular month, in paise. */
function changeFrom(run: RunView, runs: readonly RunView[]): string | null {
  if (run.kind !== 'regular' || !run.totals) return null;
  let before: RunView | undefined;
  for (const other of runs) {
    if (other.payGroupId !== run.payGroupId || other.kind !== 'regular' || !frozen(other)) continue;
    if (other.periodFrom >= run.periodFrom) continue;
    if (!before || other.periodFrom > before.periodFrom) before = other;
  }
  return before?.totals ? (BigInt(run.totals.net) - BigInt(before.totals.net)).toString() : null;
}

registerReport({
  id: 'payroll.runs',
  title: 'Payroll runs',
  note: 'Each pay run with its status and totals. The change compares net pay with the same pay group’s earlier regular month that is locked. "Latest month" is each pay group’s own newest month with a locked regular run.',
  group: 'pay',
  anyOf: [p['payroll.run.read']],
  wide: true,
  filters: [
    {
      key: 'show',
      label: 'Show',
      type: 'select',
      options: () => [
        { value: 'open', label: 'Not locked yet' },
        { value: 'latest', label: 'Latest month' },
        { value: 'locked', label: 'Locked and paid' },
      ],
    },
  ],
  columns: [
    { key: 'periodFrom', header: 'Month from', type: 'date' },
    { key: 'entity', header: 'Legal entity', type: 'text' },
    { key: 'group', header: 'Pay group', type: 'text' },
    { key: 'kind', header: 'Kind', type: 'text' },
    { key: 'status', header: 'Status', type: 'text' },
    { key: 'payDate', header: 'Pay date', type: 'date' },
    { key: 'people', header: 'People', type: 'integer' },
    { key: 'gross', header: 'Gross pay', type: 'money', anyOf: money },
    { key: 'net', header: 'Net pay', type: 'money', anyOf: money },
    { key: 'netChange', header: 'Change in net pay', type: 'money', anyOf: money },
  ],
  rows: async ({ s, filters }) => {
    const { runs, capped } = await allRuns(s);
    // Each pay group has its own latest month: one that is behind is not left out.
    const latest = new Map<string, string>();
    for (const r of runs) {
      if (r.kind === 'regular' && frozen(r) && r.periodFrom > (latest.get(r.payGroupId) ?? ''))
        latest.set(r.payGroupId, r.periodFrom);
    }
    const rows = runs
      .filter((r) =>
        filters.show === 'open'
          ? !frozen(r)
          : filters.show === 'locked'
            ? frozen(r)
            : filters.show === 'latest'
              ? r.kind === 'regular' && frozen(r) && r.periodFrom === latest.get(r.payGroupId)
              : true,
      )
      .map((r): Row => ({
        periodFrom: r.periodFrom,
        entity: r.entityName,
        group: r.groupName,
        kind: KIND_WORDS[r.kind] ?? word(r.kind),
        status: word(r.status),
        payDate: r.payDate,
        people: r.people,
        gross: r.totals?.gross ?? null,
        net: r.totals?.net ?? null,
        netChange: changeFrom(r, runs),
      }));
    return {
      rows,
      notice: capped ? `Only the newest ${RUN_LIMIT} runs of each pay group are listed.` : null,
    };
  },
});
