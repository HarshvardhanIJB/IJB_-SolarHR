import { and, desc, eq, inArray } from '@solarhr/db/orm';
import { legalEntities, payrollRuns } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import { runsResource } from '@solarhr/module-payroll-run';
import { registerReport, type Option, type Row } from '@solarhr/module-reports/registry';
import { costReport, DIMENSIONS, type Dimension } from './cost';

/*
 * The payroll outputs module's report (WP-60): its cost report, as it is, with its own suppression
 * of small groups and its own limit to the runs the viewer's grants cover.
 */

/** The locked and paid runs whose cost the viewer may see, newest month first. */
async function costRuns(s: ScopedSession) {
  return s.list(runsResource, {
    where: and(
      await s.where(runsResource, 'payroll.cost.read'),
      inArray(payrollRuns.status, ['locked', 'paid']),
    ),
    orderBy: [desc(payrollRuns.periodFrom)],
  });
}

/** Only the companies with a run the viewer may see, so the filter offers nothing empty. */
async function entityOptions(s: ScopedSession): Promise<Option[]> {
  const used = new Set((await costRuns(s)).map((run) => run.legalEntityId));
  const rows = await s.tx
    .select({ id: legalEntities.id, code: legalEntities.code })
    .from(legalEntities)
    .where(eq(legalEntities.orgId, s.actor.orgId))
    .orderBy(legalEntities.code);
  return rows.filter((r) => used.has(r.id)).map((r) => ({ value: r.id, label: r.code }));
}

/** The newest month with such a run, as YYYY-MM. */
async function latestMonth(s: ScopedSession, entity: string | undefined): Promise<string | null> {
  const newest = (await costRuns(s)).find((run) => !entity || run.legalEntityId === entity);
  return newest ? newest.periodFrom.slice(0, 7) : null;
}

const LABELS: Record<Dimension, string> = {
  department: 'Department',
  grade: 'Grade',
  entity: 'Legal entity',
  location: 'Location',
};

registerReport({
  id: 'payroll.cost',
  title: 'Payroll cost',
  note: 'Cost to company from locked and paid runs of the months chosen (without months, the latest locked month), against the same number of months before. Small groups are merged into "Other" so that no row shows one person’s pay.',
  group: 'pay',
  anyOf: ['payroll.cost.read'],
  allOf: ['payroll.run.read'],
  wide: true,
  filters: [
    { key: 'from', label: 'From month', type: 'month' },
    { key: 'to', label: 'To month', type: 'month' },
    {
      key: 'dimension',
      label: 'Broken down by',
      type: 'select',
      initial: () => 'department',
      options: () => DIMENSIONS.map((value) => ({ value, label: LABELS[value] })),
    },
    {
      key: 'entity',
      label: 'Legal entity',
      type: 'select',
      options: ({ s }) => entityOptions(s),
    },
  ],
  columns: [
    { key: 'group', header: 'Group', type: 'text' },
    { key: 'headcount', header: 'People', type: 'integer' },
    { key: 'gross', header: 'Gross pay', type: 'money' },
    { key: 'employer', header: 'Employer contributions', type: 'money' },
    { key: 'cost', header: 'Cost to company', type: 'money' },
    { key: 'change', header: 'Change in cost', type: 'money' },
  ],
  rows: async ({ s, filters }) => {
    const entity = filters.entity;
    const fallback = filters.from || filters.to ? null : await latestMonth(s, entity);
    const from = filters.from ?? filters.to ?? fallback;
    const to = filters.to ?? filters.from ?? fallback;
    if (!from || !to) return [];
    const report = await costReport(s, {
      dimension: filters.dimension as Dimension,
      from: `${from}-01`,
      to: `${to}-01`,
      legalEntityId: entity,
    });
    if (report.groups.length === 0) return [];
    return [
      ...report.groups.map((g): Row => ({
        group: g.label,
        headcount: g.headcount,
        gross: g.gross,
        employer: g.employerContributions,
        cost: g.cost,
        change: g.change,
      })),
      {
        group: 'Total',
        headcount: report.totals.headcount,
        gross: report.totals.gross,
        employer: report.totals.employerContributions,
        cost: report.totals.cost,
        change: null,
      },
    ];
  },
});
