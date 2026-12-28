import { reportDashboards, reportDashboardShares, users } from '@solarhr/db';
import { and, desc, eq, inArray, or, sql, type SQL } from '@solarhr/db/orm';
import {
  AccessDeniedError,
  NotFoundError,
  ValidationError,
  type ScopedSession,
} from '@solarhr/core';
import { z } from 'zod';
import { AUDIT_BOARD } from '../constants';
import type { Cell } from '../pure/format';
import { COUNT_KEY, HIDDEN_WORDS, type OutColumn } from '../pure/query';
import { roleIdsOf } from './people';
import { ReportTimeoutError, type BuiltResult, type BuildOptions } from './run';
import {
  checkedShares,
  nameSchema,
  need,
  runSaved,
  shareRows,
  todayOf,
  userOf,
  visibleReport,
  type Shares,
} from './saved';

/*
 * A person's own dashboards (WP-61a): tiles made from saved reports. A dashboard holds no figure
 * and shares no report: each tile is run as the person looking, and one whose report they cannot
 * open says only that.
 */

export const TILE_KINDS = ['number', 'table', 'bar', 'line', 'donut'] as const;
export type TileKind = (typeof TILE_KINDS)[number];
export const MAX_TILES = 12;
/** A tile shows this much of its report; "open" shows the rest. */
export const TILE_ROWS = 8;
export const CHART_POINTS = 12;

export const tileSchema = z.object({
  key: z.string().regex(/^[a-z0-9-]{1,40}$/),
  reportId: z.uuid(),
  kind: z.enum(TILE_KINDS),
  title: z.string().trim().min(1).max(80),
  /** The column a number or a chart shows: the count of rows unless a total is chosen. */
  measure: z.string().max(70).optional(),
});
export type Tile = z.infer<typeof tileSchema>;

const tilesSchema = z
  .array(tileSchema)
  .max(MAX_TILES)
  .refine((tiles) => new Set(tiles.map((t) => t.key)).size === tiles.length);

type BoardRow = typeof reportDashboards.$inferSelect;
const tilesOf = (row: BoardRow): Tile[] => tilesSchema.parse(row.tiles);

async function mineOrShared(s: ScopedSession, now: Date): Promise<SQL> {
  const me = userOf(s);
  const myRoles = await roleIdsOf(s.tx, s.actor.orgId, me, await todayOf(s, now));
  const shared = s.tx
    .select({ id: reportDashboardShares.dashboardId })
    .from(reportDashboardShares)
    .where(
      and(
        eq(reportDashboardShares.orgId, s.actor.orgId),
        or(
          eq(reportDashboardShares.userId, me),
          myRoles.length > 0 ? inArray(reportDashboardShares.roleId, myRoles) : sql`false`,
        ),
      ),
    );
  return and(
    eq(reportDashboards.orgId, s.actor.orgId),
    or(eq(reportDashboards.ownerId, me), inArray(reportDashboards.id, shared)),
  )!;
}

async function visibleBoard(s: ScopedSession, id: string, now = new Date()): Promise<BoardRow> {
  need(s, 'reports.report.read');
  const [row] = await s.tx
    .select()
    .from(reportDashboards)
    .where(and(await mineOrShared(s, now), eq(reportDashboards.id, id)));
  if (!row) throw new NotFoundError();
  return row;
}

export interface BoardSummary {
  id: string;
  name: string;
  ownerName: string;
  mine: boolean;
  tiles: number;
}

export async function listBoards(s: ScopedSession): Promise<BoardSummary[]> {
  need(s, 'reports.report.read');
  const rows = await s.tx
    .select({ board: reportDashboards, owner: users.name })
    .from(reportDashboards)
    .innerJoin(users, eq(users.id, reportDashboards.ownerId))
    .where(await mineOrShared(s, new Date()))
    .orderBy(desc(reportDashboards.updatedAt))
    .limit(200);
  return rows.map(({ board, owner }) => ({
    id: board.id,
    name: board.name,
    ownerName: owner,
    mine: board.ownerId === s.actor.userId,
    tiles: board.tiles.length,
  }));
}

export interface BoardView {
  id: string;
  name: string;
  ownerName: string;
  mine: boolean;
  /** The owner gets each tile whole, to arrange; others only its place and shape. */
  tiles: (Pick<Tile, 'key' | 'kind'> & Partial<Tile>)[];
  shares: Shares | null;
}

export async function getBoard(s: ScopedSession, id: string): Promise<BoardView> {
  const row = await visibleBoard(s, id);
  const mine = row.ownerId === userOf(s);
  const [owner] = await s.tx
    .select({ name: users.name })
    .from(users)
    .where(eq(users.id, row.ownerId));
  const shares = mine
    ? await s.tx
        .select({ roleId: reportDashboardShares.roleId, userId: reportDashboardShares.userId })
        .from(reportDashboardShares)
        .where(eq(reportDashboardShares.dashboardId, row.id))
    : null;
  return {
    id: row.id,
    name: row.name,
    ownerName: owner?.name ?? '',
    mine,
    tiles: tilesOf(row).map((t) => (mine ? t : { key: t.key, kind: t.kind })),
    shares: shares && {
      roleIds: shares.flatMap((x) => (x.roleId ? [x.roleId] : [])),
      userIds: shares.flatMap((x) => (x.userId ? [x.userId] : [])),
    },
  };
}

/** Every tile must be a report its maker may open. */
async function checkedTiles(s: ScopedSession, tiles: Tile[]): Promise<Tile[]> {
  const parsed = tilesSchema.parse(tiles);
  for (const tile of parsed) await visibleReport(s, tile.reportId);
  return parsed;
}

export async function createBoard(
  s: ScopedSession,
  input: { name: string; tiles: Tile[] },
): Promise<{ id: string }> {
  need(s, 'reports.saved.manage');
  const tiles = await checkedTiles(s, input.tiles);
  const [row] = await s.tx
    .insert(reportDashboards)
    .values({
      orgId: s.actor.orgId,
      ownerId: userOf(s),
      name: nameSchema.parse(input.name),
      tiles,
    })
    .returning({ id: reportDashboards.id });
  await s.audit({
    action: 'reports.dashboard.created',
    entityType: AUDIT_BOARD,
    entityId: row!.id,
    metadata: { tiles: tiles.length },
  });
  return { id: row!.id };
}

async function ownBoard(s: ScopedSession, id: string): Promise<BoardRow> {
  const [row] = await s.tx
    .select()
    .from(reportDashboards)
    .where(
      and(
        eq(reportDashboards.orgId, s.actor.orgId),
        eq(reportDashboards.ownerId, userOf(s)),
        eq(reportDashboards.id, id),
      ),
    )
    .for('update');
  if (!row) throw new NotFoundError();
  return row;
}

export async function updateBoard(
  s: ScopedSession,
  input: { id: string; name: string; tiles: Tile[] },
): Promise<void> {
  need(s, 'reports.saved.manage');
  const row = await ownBoard(s, input.id);
  // A tile already there stays even if its report has since been taken back: it says so.
  const kept = new Set(tilesOf(row).map((t) => t.reportId));
  const tiles = tilesSchema.parse(input.tiles);
  for (const tile of tiles) if (!kept.has(tile.reportId)) await visibleReport(s, tile.reportId);
  await s.tx
    .update(reportDashboards)
    .set({ name: nameSchema.parse(input.name), tiles })
    .where(eq(reportDashboards.id, row.id));
  await s.audit({
    action: 'reports.dashboard.changed',
    entityType: AUDIT_BOARD,
    entityId: row.id,
    metadata: { tiles: tiles.length },
  });
}

export async function removeBoard(s: ScopedSession, id: string): Promise<void> {
  need(s, 'reports.saved.manage');
  const row = await ownBoard(s, id);
  await s.tx.delete(reportDashboards).where(eq(reportDashboards.id, row.id));
  await s.audit({
    action: 'reports.dashboard.removed',
    entityType: AUDIT_BOARD,
    entityId: row.id,
    metadata: { name: row.name },
  });
}

export async function shareBoard(s: ScopedSession, input: { id: string } & Shares): Promise<void> {
  need(s, 'reports.saved.share');
  const row = await ownBoard(s, input.id);
  const shares = await checkedShares(s, input);
  await s.tx.delete(reportDashboardShares).where(eq(reportDashboardShares.dashboardId, row.id));
  const rows = shareRows(s.actor.orgId, shares).map((x) => ({ ...x, dashboardId: row.id }));
  if (rows.length > 0) await s.tx.insert(reportDashboardShares).values(rows);
  await s.audit({
    action: 'reports.dashboard.shared',
    entityType: AUDIT_BOARD,
    entityId: row.id,
    metadata: { roleIds: shares.roleIds, userIds: shares.userIds },
  });
}

export type TileData =
  | { status: 'not_shared' | 'no_access' | 'hidden' | 'timeout' }
  | ({
      status: 'ok';
      title: string;
      reportId: string;
      reportName: string;
      truncated: boolean;
    } & (
      | { kind: 'number'; type: OutColumn['type']; value: Cell }
      | { kind: 'table'; columns: OutColumn[]; rows: Record<string, Cell>[]; total: number }
      | {
          kind: 'bar' | 'line' | 'donut';
          type: OutColumn['type'];
          measure: string;
          points: { label: string; value: string }[];
        }
    ));

function totalOf(result: BuiltResult, column: OutColumn): Cell {
  const cells = result.rows.map((r) => r[column.key]);
  if (cells.includes(HIDDEN_WORDS)) return HIDDEN_WORDS;
  const values = cells.filter((v): v is string | number => v !== null && v !== undefined);
  if (column.type === 'money')
    return values.reduce<bigint>((sum, v) => sum + BigInt(v), 0n).toString();
  return Math.round(values.reduce<number>((n, v) => n + Number(v), 0) * 10_000) / 10_000;
}

/**
 * One tile, run as the person looking. Each is its own request: one that fails or is slow does not
 * take the others with it.
 */
export async function tileData(
  s: ScopedSession,
  input: { boardId: string; key: string },
  options: BuildOptions = {},
): Promise<TileData> {
  const board = await visibleBoard(s, input.boardId, options.now);
  const tile = tilesOf(board).find((t) => t.key === input.key);
  if (!tile) throw new NotFoundError();
  let result;
  try {
    result = await runSaved(s, { id: tile.reportId }, options);
  } catch (error) {
    if (error instanceof NotFoundError) return { status: 'not_shared' };
    if (error instanceof AccessDeniedError) {
      return { status: error.code === 'errors.reports.hiddenColumn' ? 'hidden' : 'no_access' };
    }
    if (error instanceof ReportTimeoutError) return { status: 'timeout' };
    // The report no longer fits its dataset.
    if (error instanceof ValidationError) return { status: 'no_access' };
    throw error;
  }
  const head = {
    status: 'ok' as const,
    title: tile.title,
    reportId: tile.reportId,
    reportName: result.name,
    truncated: result.truncated !== null,
  };
  if (tile.kind === 'table') {
    return {
      ...head,
      kind: 'table',
      columns: result.columns.slice(0, 4),
      rows: result.rows.slice(0, TILE_ROWS),
      total: result.total,
    };
  }
  const grouped = result.query.groups.length > 0;
  const measure = result.columns.find((c) => c.key === (tile.measure ?? COUNT_KEY));
  if (tile.kind === 'number') {
    if (!grouped) return { ...head, kind: 'number', type: 'integer', value: result.total };
    // A total this viewer does not get is not replaced by another figure.
    if (!measure) return { status: 'hidden' };
    return { ...head, kind: 'number', type: measure.type, value: totalOf(result, measure) };
  }
  if (!grouped || !measure) return { status: 'hidden' };
  const first = result.columns[0]!;
  return {
    ...head,
    kind: tile.kind,
    type: measure.type,
    measure: measure.label,
    points: result.rows
      .filter((r) => r[measure.key] !== HIDDEN_WORDS)
      .slice(0, CHART_POINTS)
      .map((r) => ({
        label: r[first.key] === null || r[first.key] === undefined ? '—' : String(r[first.key]),
        value: String(r[measure.key] ?? 0),
      })),
  };
}
