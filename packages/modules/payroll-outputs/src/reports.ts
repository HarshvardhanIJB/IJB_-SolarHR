import { and, desc, eq, inArray } from '@solarhr/db/orm';
import { legalEntities, payrollRuns } from '@solarhr/db';
import { AccessDeniedError, grantsFor, ValidationError, type ScopedSession } from '@solarhr/core';
import { registerReport, type Option, type Row } from '@solarhr/module-reports/registry';
import { costReport, DIMENSIONS, type Dimension } from './cost';

/*
 * The payroll outputs module's report (WP-60): its cost report, as it is, with its own suppression
 * of small groups. A grant limited to legal entities reports on one of those at a time.
 */

/*
 * TEMPORARY. `costReport` does not limit a range of months to the legal entities of the viewer's
 * grant (`lockedRunsIn` in cost.ts has no scope check), so this registration narrows it here: to one
 * allowed entity at a time. Drop `allowedEntities` and its two uses once the service is fixed on
 * main.
 */

/** Null: every entity. Otherwise the ones the viewer's cost grants name. */
function allowedEntities(s: ScopedSession): string[] | null {
  const grants = grantsFor(s.actor, 'payroll.cost.read');
  if (grants.some((g) => g.scopeType === 'all')) return null;
  return grants.flatMap((g) => (g.scopeType === 'entity' && g.scopeRef ? [g.scopeRef] : []));
}

async function entityOptions(s: ScopedSession): Promise<Option[]> {
  const allowed = allowedEntities(s);
  const rows = await s.tx
    .select({ id: legalEntities.id, code: legalEntities.code })
    .from(legalEntities)
    .where(eq(legalEntities.orgId, s.actor.orgId))
    .orderBy(legalEntities.code);
  return rows
    .filter((r) => !allowed || allowed.includes(r.id))
    .map((r) => ({ value: r.id, label: r.code }));
}

/** The newest month with a locked run, as YYYY-MM. */
async function latestMonth(s: ScopedSession, entity: string | undefined): Promise<string | null> {
  const [row] = await s.tx
    .select({ from: payrollRuns.periodFrom })
    .from(payrollRuns)
    .where(
      and(
        eq(payrollRuns.orgId, s.actor.orgId),
        inArray(payrollRuns.status, ['locked', 'paid']),
        ...(entity ? [eq(payrollRuns.legalEntityId, entity)] : []),
      ),
    )
    .orderBy(desc(payrollRuns.periodFrom))
    .limit(1);
  return row ? row.from.slice(0, 7) : null;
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
      // Someone limited to companies sees one at a time: the first is chosen, so the page opens.
      initial: (_today, { s, options }) => (allowedEntities(s) ? (options[0]?.value ?? '') : ''),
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
    const allowed = allowedEntities(s);
    let entity = filters.entity;
    if (allowed) {
      if (allowed.length === 0) throw new AccessDeniedError();
      entity ??= allowed.length === 1 ? allowed[0] : undefined;
      if (!entity) throw new ValidationError('errors.reports.pickEntity');
    }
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
