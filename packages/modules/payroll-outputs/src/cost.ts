import { and, asc, eq, gte, inArray, lte } from '@solarhr/db/orm';
import {
  payrollOutputSettings,
  payrollRegisterRows,
  payrollRuns,
  RELEASE_ACCESS_DAYS_DEFAULT,
} from '@solarhr/db';
import { NotFoundError, ValidationError, type ScopedSession } from '@solarhr/core';
import { exportToBuffer, type ColumnDef, type ImportSpec } from '@solarhr/core/excel';
import { runsResource } from '@solarhr/module-payroll-run';
import { AUDIT, SEAL } from './constants';
import { delegated, require_, T, unsealJson } from './context';
import { unitNames } from './names';
import {
  NONE_KEY,
  changeFrom,
  costTotals,
  rollUp,
  suppressSmall,
  type CostGroup,
  type RegisterPerson,
} from './pure';

/*
 * Cost reports: cost to company, gross, the employer's contributions and headcount by department,
 * grade, legal entity and location, for one run or across runs in a range, with the change from the
 * previous period. Aggregates only: a group smaller than the organisation's minimum is merged into
 * "other", so no report shows one person's pay. Needs `payroll.cost.read`.
 */

export const DIMENSIONS = ['department', 'grade', 'entity', 'location'] as const;
export type Dimension = (typeof DIMENSIONS)[number];

export interface CostReportInput {
  dimension: Dimension;
  /** One run, or a range of months (first day of each, inclusive). */
  runId?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  /** Narrow to one legal entity. */
  legalEntityId?: string | undefined;
}

export interface CostReport {
  dimension: Dimension;
  scope:
    | { kind: 'run'; runId: string; periodFrom: string }
    | { kind: 'range'; from: string; to: string };
  previous: { from: string; to: string } | null;
  minGroup: number;
  groups: {
    key: string;
    label: string;
    headcount: number;
    gross: string;
    employerContributions: string;
    cost: string;
    change: string | null;
    percent: number | null;
  }[];
  totals: { headcount: number; gross: string; employerContributions: string; cost: string };
}

export interface OutputSettings {
  costMinGroup: number;
  /** Days a leaver's sign-in opens again, from the pay date, to read released held pay's slip. */
  releaseAccessDays: number;
}

export async function getOutputSettings(s: ScopedSession): Promise<OutputSettings> {
  const [row] = await s.tx
    .select()
    .from(payrollOutputSettings)
    .where(eq(payrollOutputSettings.orgId, s.actor.orgId));
  return {
    costMinGroup: row?.costMinGroup ?? 1,
    releaseAccessDays: row?.releaseAccessDays ?? RELEASE_ACCESS_DAYS_DEFAULT,
  };
}

/** Saves the settings given; the others stay as they are. Needs `payroll.mapping.manage`. */
export async function saveOutputSettings(
  s: ScopedSession,
  input: { costMinGroup?: number | undefined; releaseAccessDays?: number | undefined },
): Promise<OutputSettings> {
  require_(s, 'payroll.mapping.manage');
  const within = (n: number, max: number) => Number.isInteger(n) && n >= 1 && n <= max;
  const before = await getOutputSettings(s);
  const after: OutputSettings = {
    costMinGroup: input.costMinGroup ?? before.costMinGroup,
    releaseAccessDays: input.releaseAccessDays ?? before.releaseAccessDays,
  };
  if (!within(after.costMinGroup, 50)) throw new ValidationError('errors.payrollOutputs.minGroup');
  if (!within(after.releaseAccessDays, 90))
    throw new ValidationError('errors.payrollOutputs.releaseAccessDays');
  // Only what was given is written, so two people saving different settings keep both.
  const given = {
    ...(input.costMinGroup === undefined ? {} : { costMinGroup: after.costMinGroup }),
    ...(input.releaseAccessDays === undefined
      ? {}
      : { releaseAccessDays: after.releaseAccessDays }),
  };
  await s.tx
    .insert(payrollOutputSettings)
    .values({ orgId: s.actor.orgId, ...after, createdBy: s.actor.userId })
    .onConflictDoUpdate({
      target: payrollOutputSettings.orgId,
      set: { ...given, updatedBy: s.actor.userId },
    });
  await s.audit({
    action: 'payroll.settings.saved',
    entityType: AUDIT.settings,
    entityId: s.actor.orgId,
    before: { ...before },
    after: { ...after },
  });
  return after;
}

const monthStart = (iso: string) => `${iso.slice(0, 7)}-01`;
function addMonths(iso: string, n: number): string {
  const [y, m] = iso.split('-').map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 10);
}
function monthsBetween(from: string, to: string): number {
  const [fy, fm] = from.split('-').map(Number) as [number, number];
  const [ty, tm] = to.split('-').map(Number) as [number, number];
  return (ty - fy) * 12 + (tm - fm) + 1;
}

interface Row {
  personId: string;
  dimensionKey: string;
  gross: bigint;
  employerContributions: bigint;
  cost: bigint;
}

async function rowsFor(s: ScopedSession, runIds: string[], dimension: Dimension): Promise<Row[]> {
  if (runIds.length === 0) return [];
  const rows = await s.tx
    .select()
    .from(payrollRegisterRows)
    .where(
      and(eq(payrollRegisterRows.orgId, s.actor.orgId), inArray(payrollRegisterRows.runId, runIds)),
    );
  const out: Row[] = [];
  for (const r of rows) {
    const body = await unsealJson<Pick<RegisterPerson, 'totals'>>(s, SEAL.row, r.rowEnc);
    const key =
      (dimension === 'department'
        ? r.departmentId
        : dimension === 'grade'
          ? r.gradeId
          : dimension === 'entity'
            ? r.legalEntityId
            : r.locationId) ?? NONE_KEY;
    out.push({
      personId: r.personId,
      dimensionKey: key,
      gross: body.totals.gross,
      employerContributions: body.totals.employerContributions,
      cost: body.totals.employerCost,
    });
  }
  return out;
}

async function lockedRunsIn(
  s: ScopedSession,
  from: string,
  to: string,
  legalEntityId: string | undefined,
): Promise<string[]> {
  const runs = await s.tx
    .select({ id: payrollRuns.id })
    .from(payrollRuns)
    .where(
      and(
        eq(payrollRuns.orgId, s.actor.orgId),
        inArray(payrollRuns.status, ['locked', 'paid']),
        gte(payrollRuns.periodFrom, from),
        lte(payrollRuns.periodFrom, to),
        ...(legalEntityId ? [eq(payrollRuns.legalEntityId, legalEntityId)] : []),
      ),
    )
    .orderBy(asc(payrollRuns.periodFrom));
  return runs.map((r) => r.id);
}

export async function costReport(s: ScopedSession, input: CostReportInput): Promise<CostReport> {
  require_(s, 'payroll.cost.read');
  require_(s, 'payroll.run.read');
  const { costMinGroup } = await getOutputSettings(s);
  const names = await unitNames(s);
  const labelOf = (key: string): string => {
    if (key === NONE_KEY) return '';
    const map =
      input.dimension === 'department'
        ? names.departments
        : input.dimension === 'grade'
          ? names.grades
          : input.dimension === 'entity'
            ? names.entities
            : names.locations;
    return map.get(key) ?? '';
  };
  let current: string[];
  let previous: string[] | null = null;
  let scope: CostReport['scope'];
  let prevSpan: { from: string; to: string } | null = null;
  if (input.runId) {
    const run = await s.get(runsResource, input.runId);
    if (run.status !== 'locked' && run.status !== 'paid') throw new NotFoundError();
    current = [run.id];
    scope = { kind: 'run', runId: run.id, periodFrom: run.periodFrom };
    // The earlier regular run of the same pay group.
    const [before] = (
      await s.tx
        .select({
          id: payrollRuns.id,
          periodFrom: payrollRuns.periodFrom,
          periodTo: payrollRuns.periodTo,
        })
        .from(payrollRuns)
        .where(
          and(
            eq(payrollRuns.orgId, s.actor.orgId),
            eq(payrollRuns.payGroupId, run.payGroupId),
            eq(payrollRuns.kind, 'regular'),
            inArray(payrollRuns.status, ['locked', 'paid']),
            lte(payrollRuns.periodFrom, addMonths(run.periodFrom, -1)),
          ),
        )
        .orderBy(asc(payrollRuns.periodFrom))
    ).slice(-1);
    if (before) {
      previous = [before.id];
      prevSpan = { from: before.periodFrom, to: before.periodTo };
    }
  } else {
    if (!input.from || !input.to) throw new ValidationError('errors.payrollOutputs.range');
    const from = monthStart(input.from);
    const to = monthStart(input.to);
    if (to < from || monthsBetween(from, to) > 36)
      throw new ValidationError('errors.payrollOutputs.range');
    current = await lockedRunsIn(s, from, to, input.legalEntityId);
    const span = monthsBetween(from, to);
    const prevFrom = addMonths(from, -span);
    const prevTo = addMonths(from, -1);
    previous = await lockedRunsIn(s, prevFrom, prevTo, input.legalEntityId);
    prevSpan = previous.length ? { from: prevFrom, to: prevTo } : null;
    if (previous.length === 0) previous = null;
    scope = { kind: 'range', from, to };
  }
  const groups = suppressSmall(
    rollUp(await rowsFor(s, current, input.dimension), labelOf),
    costMinGroup,
    'Other',
  );
  const before = previous
    ? suppressSmall(
        rollUp(await rowsFor(s, previous, input.dimension), labelOf),
        costMinGroup,
        'Other',
      )
    : null;
  const change = changeFrom(groups, before);
  const totals = costTotals(groups);
  await s.audit({
    action: 'payroll.cost.viewed',
    entityType: AUDIT.cost,
    entityId: input.runId ?? s.actor.orgId,
    metadata: { dimension: input.dimension },
  });
  return {
    dimension: input.dimension,
    scope,
    previous: prevSpan,
    minGroup: costMinGroup,
    groups: groups.map((g: CostGroup) => ({
      key: g.key,
      label: g.label || 'Not set',
      headcount: g.headcount,
      gross: T(g.gross),
      employerContributions: T(g.employerContributions),
      cost: T(g.cost),
      change: change.get(g.key)?.change == null ? null : T(change.get(g.key)!.change!),
      percent: change.get(g.key)?.percent ?? null,
    })),
    totals: {
      headcount: totals.headcount,
      gross: T(totals.gross),
      employerContributions: T(totals.employerContributions),
      cost: T(totals.cost),
    },
  };
}

/** The report as an Excel workbook (aggregates only), through core's kit. */
export async function costReportWorkbook(
  s: ScopedSession,
  input: CostReportInput,
): Promise<Buffer> {
  const report = await costReport(s, input);
  const columns: ColumnDef[] = [
    { key: 'group', header: 'Group', type: 'text', example: '', allowFormulaChars: true },
    { key: 'headcount', header: 'Headcount', type: 'integer', example: 0 },
    { key: 'gross', header: 'Gross pay', type: 'money', example: 0 },
    { key: 'employer', header: 'Employer contributions', type: 'money', example: 0 },
    { key: 'cost', header: 'Cost to company', type: 'money', example: 0 },
    { key: 'change', header: 'Change from previous period', type: 'money', example: 0 },
  ];
  const rows = report.groups.map((g) => ({
    group: g.label,
    headcount: g.headcount,
    gross: BigInt(g.gross),
    employer: BigInt(g.employerContributions),
    cost: BigInt(g.cost),
    ...(g.change === null ? {} : { change: BigInt(g.change) }),
  }));
  rows.push({
    group: 'Total',
    headcount: report.totals.headcount,
    gross: BigInt(report.totals.gross),
    employer: BigInt(report.totals.employerContributions),
    cost: BigInt(report.totals.cost),
  });
  const spec: ImportSpec = {
    key: 'payroll.cost',
    version: 1,
    title: 'Payroll cost',
    sheetName: 'Cost',
    columns,
    permissions: { import: 'payroll.cost.read', export: 'payroll.cost.read' },
    commit: async () => undefined,
    exportRows: async () => rows,
  };
  return (await exportToBuffer(spec, { s: delegated(s, []), now: new Date() }, { reveal: true }))
    .bytes;
}
