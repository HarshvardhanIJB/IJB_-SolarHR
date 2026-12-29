import { roles, savedReports, savedReportShares, users } from '@solarhr/db';
import { and, desc, eq, inArray, or, sql, type SQL } from '@solarhr/db/orm';
import {
  AccessDeniedError,
  businessDate,
  ConflictError,
  hasPermission,
  NotFoundError,
  ValidationError,
  type ScopedSession,
} from '@solarhr/core';
import { z } from 'zod';
import { AUDIT_SAVED } from '../constants';
import { COUNT_KEY, emptyQuery, queryDefSchema, type QueryDef } from '../pure/query';
import { visibleColleagues } from './colleagues';
import { findDataset, mayUse, visibleFields, type Dataset } from './datasets';
import { roleIdsOf, staffHolding } from './people';
import {
  openDataset,
  orgZone,
  periodOf,
  planFor,
  runDataset,
  type BuiltResult,
  type BuildOptions,
} from './run';

/*
 * Saved reports: a definition with a name. It holds no rows. Its owner changes and shares it;
 * whoever it is shared with runs it under their own rights, sees only the parts of it they may
 * see, and may copy it.
 */

export const nameSchema = z.string().trim().min(1).max(120);

export function need(s: ScopedSession, permission: string): void {
  if (!hasPermission(s.actor, permission)) throw new AccessDeniedError();
}

export function userOf(s: ScopedSession): string {
  if (!s.actor.userId) throw new AccessDeniedError();
  return s.actor.userId;
}

export async function todayOf(s: ScopedSession, now: Date = new Date()): Promise<string> {
  return businessDate(await orgZone(s), now);
}

export type SavedRow = typeof savedReports.$inferSelect;

export function queryOf(row: SavedRow): QueryDef {
  const read = queryDefSchema.safeParse(row.query);
  if (!read.success) throw new ValidationError('errors.reports.definition');
  return read.data;
}

/** My own, and those shared with me or with a role I hold today. */
async function mineOrShared(s: ScopedSession, now: Date): Promise<SQL> {
  const me = userOf(s);
  const myRoles = await roleIdsOf(s.tx, s.actor.orgId, me, await todayOf(s, now));
  const shared = s.tx
    .select({ id: savedReportShares.reportId })
    .from(savedReportShares)
    .where(
      and(
        eq(savedReportShares.orgId, s.actor.orgId),
        or(
          eq(savedReportShares.userId, me),
          myRoles.length > 0 ? inArray(savedReportShares.roleId, myRoles) : sql`false`,
        ),
      ),
    );
  return and(
    eq(savedReports.orgId, s.actor.orgId),
    or(eq(savedReports.ownerId, me), inArray(savedReports.id, shared)),
  )!;
}

export interface VisibleReport {
  row: SavedRow;
  dataset: Dataset;
  mine: boolean;
}

/** A report this person owns or was given, whose dataset they may use. */
export async function visibleReport(
  s: ScopedSession,
  id: string,
  now: Date = new Date(),
): Promise<VisibleReport> {
  need(s, 'reports.report.read');
  const [row] = await s.tx
    .select()
    .from(savedReports)
    .where(and(await mineOrShared(s, now), eq(savedReports.id, id)));
  if (!row) throw new NotFoundError();
  return { row, dataset: openDataset(s, row.datasetId), mine: row.ownerId === userOf(s) };
}

export interface SavedSummary {
  id: string;
  name: string;
  datasetId: string;
  datasetTitle: string;
  ownerName: string;
  mine: boolean;
  updatedAt: string;
}

/** Reports to open. One whose records the viewer may not read is not listed at all. */
export async function listSaved(
  s: ScopedSession,
  options: { now?: Date } = {},
): Promise<SavedSummary[]> {
  need(s, 'reports.report.read');
  const rows = await s.tx
    .select({ report: savedReports, owner: users.name })
    .from(savedReports)
    .innerJoin(users, eq(users.id, savedReports.ownerId))
    .where(await mineOrShared(s, options.now ?? new Date()))
    .orderBy(desc(savedReports.updatedAt))
    .limit(500);
  return rows.flatMap(({ report, owner }) => {
    const dataset = findDataset(report.datasetId);
    if (!dataset || !mayUse(s.actor, dataset)) return [];
    return [
      {
        id: report.id,
        name: report.name,
        datasetId: dataset.id,
        datasetTitle: dataset.title,
        ownerName: owner,
        mine: report.ownerId === s.actor.userId,
        updatedAt: report.updatedAt.toISOString(),
      },
    ];
  });
}

/**
 * What of a definition this person cannot keep: every part that reads a column they may not see or
 * that is gone, named. `blocked` when it cannot be run or saved as it stands: it filters or groups
 * on such a column, or names one that no longer exists.
 */
function lostFrom(s: ScopedSession, dataset: Dataset, query: QueryDef) {
  const visible = new Set(visibleFields(s.actor, dataset).map((f) => f.key));
  const exists = new Set(dataset.fields.map((f) => f.key));
  const source = (key: string) => (key.startsWith('sum_') ? key.slice(4) : key);
  const label = (key: string) =>
    dataset.fields.find((f) => f.key === key)?.label ?? `${key} (no longer in these records)`;
  const has = (key: string) => visible.has(key);
  const sorts = (entry: { field: string }) => entry.field === COUNT_KEY || has(source(entry.field));

  const removed = [
    ...query.filters.filter((f) => !has(f.field)).map((f) => `Filter on ${label(f.field)}`),
    ...query.groups.filter((g) => !has(g.field)).map((g) => `Grouping by ${label(g.field)}`),
    ...query.columns.filter((c) => !has(c)).map((c) => `Column ${label(c)}`),
    ...query.sums.filter((c) => !has(c)).map((c) => `Total of ${label(c)}`),
    ...query.sort.filter((x) => !sorts(x)).map((x) => `Sorting by ${label(source(x.field))}`),
  ];
  const named = [
    ...query.columns,
    ...query.sums,
    ...query.sort.filter((x) => x.field !== COUNT_KEY).map((x) => source(x.field)),
  ];
  const kept: QueryDef = {
    columns: query.columns.filter(has),
    filters: query.filters.filter((f) => has(f.field)),
    groups: query.groups.filter((g) => has(g.field)),
    sums: query.sums.filter(has),
    sort: query.sort.filter(sorts),
    ...(query.period ? { period: query.period } : {}),
  };
  const blocked =
    query.filters.some((f) => !has(f.field)) ||
    query.groups.some((g) => !has(g.field)) ||
    named.some((key) => !exists.has(key));
  return { kept, removed: [...new Set(removed)], blocked };
}

/** The definition as this person may hold it, and what was taken out of it for them. */
function definitionFor(
  s: ScopedSession,
  dataset: Dataset,
  query: QueryDef,
): { query: QueryDef; blocked: boolean; removed: string[] } {
  const lost = lostFrom(s, dataset, query);
  if (lost.blocked) return { query: lost.kept, blocked: true, removed: lost.removed };
  try {
    return { query: planFor(s, dataset, query).query, blocked: false, removed: lost.removed };
  } catch (error) {
    // A condition that no longer fits its column.
    if (!(error instanceof ValidationError)) throw error;
    return { query: lost.kept, blocked: true, removed: lost.removed };
  }
}

export interface Shares {
  roleIds: string[];
  userIds: string[];
}

export interface SavedView {
  id: string;
  name: string;
  datasetId: string;
  datasetTitle: string;
  ownerName: string;
  mine: boolean;
  /** The owner holds the right to share. */
  canShare: boolean;
  query: QueryDef;
  blocked: boolean;
  /** What saving or copying would leave out. Told to the owner only. */
  removed: string[];
  /** Told to the owner only. */
  shares: Shares | null;
  sharedWith: { id: string; name: string }[];
}

export async function getSaved(
  s: ScopedSession,
  id: string,
  options: { now?: Date } = {},
): Promise<SavedView> {
  const { row, dataset, mine } = await visibleReport(s, id, options.now);
  const [owner] = await s.tx
    .select({ name: users.name })
    .from(users)
    .where(eq(users.id, row.ownerId));
  const shares = mine
    ? await s.tx
        .select({ roleId: savedReportShares.roleId, userId: savedReportShares.userId })
        .from(savedReportShares)
        .where(
          and(eq(savedReportShares.orgId, s.actor.orgId), eq(savedReportShares.reportId, row.id)),
        )
    : null;
  return {
    id: row.id,
    name: row.name,
    datasetId: dataset.id,
    datasetTitle: dataset.title,
    ownerName: owner?.name ?? '',
    mine,
    canShare: mine && hasPermission(s.actor, 'reports.saved.share'),
    ...heldBy(s, dataset, row, mine),
    shares: shares && sharesOf(shares),
    sharedWith: shares ? await sharedNames(s, sharesOf(shares)) : [],
  };
}

/** A stored definition that cannot even be read is shown as blocked, so it can be removed. */
function heldBy(s: ScopedSession, dataset: Dataset, row: SavedRow, mine: boolean) {
  const read = queryDefSchema.safeParse(row.query);
  const held = read.success
    ? definitionFor(s, dataset, read.data)
    : { query: emptyQuery(), blocked: true, removed: ['The whole definition'] };
  if (mine) return held;
  // Which columns are hidden is not said to someone the report was shared with.
  if (!held.blocked) return { ...held, removed: [] };
  // One that cannot run for them tells nothing of what it looks for, on any column: a filter's
  // value is the owner's, and here it would be read without the report it belongs to.
  const { columns, period } = held.query;
  return {
    blocked: true,
    removed: [],
    query: { ...emptyQuery(), columns, ...(period ? { period } : {}) },
  };
}

export interface SaveInput {
  name: string;
  datasetId: string;
  query: QueryDef;
}

export async function createSaved(s: ScopedSession, input: SaveInput): Promise<{ id: string }> {
  need(s, 'reports.saved.manage');
  const dataset = openDataset(s, input.datasetId);
  // Stored as the maker may run it: a column they cannot see never gets into it.
  const { query } = planFor(s, dataset, input.query);
  periodOf(dataset, query, await todayOf(s));
  const [row] = await s.tx
    .insert(savedReports)
    .values({
      orgId: s.actor.orgId,
      ownerId: userOf(s),
      name: nameSchema.parse(input.name),
      datasetId: dataset.id,
      query,
    })
    .returning({ id: savedReports.id });
  await s.audit({
    action: 'reports.saved.created',
    entityType: AUDIT_SAVED,
    entityId: row!.id,
    metadata: { dataset: dataset.id },
  });
  return { id: row!.id };
}

/** Only the owner changes a report; for anyone else it is not there to change. */
async function ownReport(s: ScopedSession, id: string): Promise<SavedRow> {
  const [row] = await s.tx
    .select()
    .from(savedReports)
    .where(
      and(
        eq(savedReports.orgId, s.actor.orgId),
        eq(savedReports.id, id),
        eq(savedReports.ownerId, userOf(s)),
      ),
    )
    .for('update');
  if (!row) throw new NotFoundError();
  return row;
}

export async function updateSaved(
  s: ScopedSession,
  input: { id: string; name: string; query: QueryDef; confirmRemoved?: string[] | undefined },
): Promise<void> {
  need(s, 'reports.saved.manage');
  const row = await ownReport(s, input.id);
  const dataset = openDataset(s, row.datasetId);
  // Saving over it would quietly widen it for everyone it is shared with, and for its schedules.
  const stored = heldBy(s, dataset, row, true);
  if (stored.blocked) throw new ConflictError('errors.reports.blocked');
  const agreed = new Set(input.confirmRemoved ?? []);
  if (stored.removed.some((part) => !agreed.has(part)))
    throw new ConflictError('errors.reports.confirmRemoved');
  const { query } = planFor(s, dataset, input.query);
  periodOf(dataset, query, await todayOf(s));
  await s.tx
    .update(savedReports)
    .set({ name: nameSchema.parse(input.name), query })
    .where(eq(savedReports.id, row.id));
  await s.audit({
    action: 'reports.saved.changed',
    entityType: AUDIT_SAVED,
    entityId: row.id,
    metadata: { dataset: row.datasetId },
  });
}

export async function removeSaved(s: ScopedSession, id: string): Promise<void> {
  need(s, 'reports.saved.manage');
  const row = await ownReport(s, id);
  // Its shares go with it; a schedule on it stays and tells its owner at its next run.
  await s.tx.delete(savedReports).where(eq(savedReports.id, row.id));
  await s.audit({
    action: 'reports.saved.removed',
    entityType: AUDIT_SAVED,
    entityId: row.id,
    metadata: { dataset: row.datasetId, name: row.name },
  });
}

export async function duplicateSaved(
  s: ScopedSession,
  input: { id: string; name: string },
): Promise<{ id: string }> {
  need(s, 'reports.saved.manage');
  const { row, dataset } = await visibleReport(s, input.id);
  // Copying a report that filters on a hidden column would quietly answer a wider question, and an
  // owner is shown what would go before a copy leaves it out (the builder does that).
  const { query } = planFor(s, dataset, queryOf(row));
  if (row.ownerId === userOf(s) && lostFrom(s, dataset, queryOf(row)).removed.length > 0)
    throw new ConflictError('errors.reports.confirmRemoved');
  return createSaved(s, { name: input.name, datasetId: dataset.id, query });
}

/** Roles and people a report or dashboard can be shared with. */
export async function sharingChoices(s: ScopedSession): Promise<{
  roles: { id: string; name: string }[];
  people: { id: string; name: string }[];
}> {
  need(s, 'reports.saved.share');
  const holders = await staffHolding(s.tx, s.actor.orgId, 'reports.report.read', await todayOf(s));
  const roleIds = [...new Set(holders.map((h) => h.roleId))];
  const found =
    roleIds.length === 0
      ? []
      : await s.tx
          .select({ id: roles.id, name: roles.name })
          .from(roles)
          .where(and(eq(roles.orgId, s.actor.orgId), inArray(roles.id, roleIds)));
  // Only people this person may already see; a role names nobody.
  const seen = await visibleColleagues(s);
  const people = new Map(holders.filter((h) => seen.has(h.id)).map((h) => [h.id, h.name]));
  people.delete(userOf(s));
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
  return {
    roles: found.sort(byName),
    people: [...people].map(([id, name]) => ({ id, name })).sort(byName),
  };
}

export const sharesSchema = z.object({
  roleIds: z.array(z.uuid()).max(50),
  userIds: z.array(z.uuid()).max(200),
});

/**
 * The ids kept are those the picker offers, and those already shared with: someone who has since
 * moved out of the sharer's view is not dropped without a word. Anything else is refused.
 */
export async function checkedShares(
  s: ScopedSession,
  input: Shares,
  already: Shares,
): Promise<Shares> {
  const offered = await sharingChoices(s);
  const roleIds = [...new Set(input.roleIds)];
  const userIds = [...new Set(input.userIds)].filter((id) => id !== s.actor.userId);
  if (
    roleIds.some(
      (id) => !already.roleIds.includes(id) && !offered.roles.some((r) => r.id === id),
    ) ||
    userIds.some((id) => !already.userIds.includes(id) && !offered.people.some((p) => p.id === id))
  ) {
    throw new ValidationError('errors.reports.share');
  }
  return { roleIds, userIds };
}

export const sharesOf = (
  rows: readonly { roleId: string | null; userId: string | null }[],
): Shares => ({
  roleIds: rows.flatMap((x) => (x.roleId ? [x.roleId] : [])),
  userIds: rows.flatMap((x) => (x.userId ? [x.userId] : [])),
});

/** The names behind a list of shares: the owner chose them, so the owner is told who they are. */
export async function sharedNames(
  s: ScopedSession,
  shares: Shares,
): Promise<{ id: string; name: string }[]> {
  const people =
    shares.userIds.length === 0
      ? []
      : await s.tx
          .select({ id: users.id, name: users.name })
          .from(users)
          .where(and(eq(users.orgId, s.actor.orgId), inArray(users.id, shares.userIds)));
  const held =
    shares.roleIds.length === 0
      ? []
      : await s.tx
          .select({ id: roles.id, name: roles.name })
          .from(roles)
          .where(and(eq(roles.orgId, s.actor.orgId), inArray(roles.id, shares.roleIds)));
  return [...held, ...people];
}

export const shareRows = (orgId: string, shares: Shares) => [
  ...shares.roleIds.map((roleId) => ({ orgId, roleId })),
  ...shares.userIds.map((userId) => ({ orgId, userId })),
];

export async function shareSaved(s: ScopedSession, input: { id: string } & Shares): Promise<void> {
  need(s, 'reports.saved.share');
  const row = await ownReport(s, input.id);
  const already = await s.tx
    .select({ roleId: savedReportShares.roleId, userId: savedReportShares.userId })
    .from(savedReportShares)
    .where(eq(savedReportShares.reportId, row.id));
  const shares = await checkedShares(s, input, sharesOf(already));
  await s.tx.delete(savedReportShares).where(eq(savedReportShares.reportId, row.id));
  const rows = shareRows(s.actor.orgId, shares).map((x) => ({ ...x, reportId: row.id }));
  if (rows.length > 0) await s.tx.insert(savedReportShares).values(rows);
  await s.audit({
    action: 'reports.saved.shared',
    entityType: AUDIT_SAVED,
    entityId: row.id,
    metadata: { roleIds: shares.roleIds, userIds: shares.userIds },
  });
}

export interface SavedResult extends BuiltResult {
  name: string;
  mine: boolean;
}

/**
 * A saved report run as the person opening it. To anyone but the owner the answer never says what,
 * if anything, was left out for them: it reads the same whether the definition holds a hidden
 * column or not.
 */
export async function runSaved(
  s: ScopedSession,
  input: { id: string },
  options: BuildOptions = {},
): Promise<SavedResult> {
  const { row, dataset, mine } = await visibleReport(s, input.id, options.now);
  const result = await runDataset(
    s,
    { datasetId: dataset.id, query: queryOf(row) },
    { ...options, reportId: row.id },
  );
  return { ...result, dropped: mine && result.dropped, name: row.name, mine };
}
