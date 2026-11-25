import { and, asc, eq, isNull, sql } from '@solarhr/db/orm';
import { expenseDimensions, expenseLedgerMappings } from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  ValidationError,
  hasPermission,
  type ScopedSession,
} from '@solarhr/core';
import { DIMENSION_KINDS, SEPARATE_MODES, type DimensionKind } from './constants';
import { expensePermissions as p } from './permissions';
import { addDaysTo } from './dates';
import { isDate } from './pure';
import { orgToday } from './person';

/*
 * Categories, projects and cost centres are data with effective dates; so is the mapping of each
 * category (and of the way a claim is paid) to a ledger of the accounts. A mapping is closed and
 * replaced, never edited.
 */

export type DimensionRow = typeof expenseDimensions.$inferSelect;
export type MappingRow = typeof expenseLedgerMappings.$inferSelect;

const CODE = /^[A-Z][A-Z0-9_-]{1,31}$/;

function requireRead(s: ScopedSession): void {
  if (
    !hasPermission(s.actor, p['expenses.settings.read']) &&
    !hasPermission(s.actor, p['expenses.claim.create'])
  ) {
    throw new AccessDeniedError();
  }
}

export interface DimensionView {
  id: string;
  kind: DimensionKind;
  code: string;
  name: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  sortOrder: number;
  /** True on the date asked for. */
  active: boolean;
}

/** Categories, projects and cost centres, with whether each is in force on `on` (default today). */
export async function listDimensions(
  s: ScopedSession,
  input: {
    kind?: DimensionKind | undefined;
    on?: string | undefined;
    activeOnly?: boolean | undefined;
  } = {},
): Promise<DimensionView[]> {
  requireRead(s);
  const on = input.on ?? (await orgToday(s));
  const rows = await s.tx
    .select()
    .from(expenseDimensions)
    .where(
      and(
        eq(expenseDimensions.orgId, s.actor.orgId),
        input.kind ? eq(expenseDimensions.kind, input.kind) : undefined,
      ),
    )
    .orderBy(
      asc(expenseDimensions.kind),
      asc(expenseDimensions.sortOrder),
      asc(expenseDimensions.code),
    );
  const views = rows.map((r) => ({
    id: r.id,
    kind: r.kind as DimensionKind,
    code: r.code,
    name: r.name,
    effectiveFrom: r.effectiveFrom,
    effectiveTo: r.effectiveTo,
    sortOrder: r.sortOrder,
    active: r.effectiveFrom <= on && (r.effectiveTo === null || r.effectiveTo >= on),
  }));
  return input.activeOnly ? views.filter((v) => v.active) : views;
}

/** The in-force dimension rows of a kind on a date, by code (for checking a bill). */
export async function dimensionsOn(
  s: ScopedSession,
  kind: DimensionKind,
  date: string,
): Promise<Map<string, DimensionRow>> {
  const rows = await s.tx
    .select()
    .from(expenseDimensions)
    .where(
      and(
        eq(expenseDimensions.orgId, s.actor.orgId),
        eq(expenseDimensions.kind, kind),
        sql`${expenseDimensions.effectiveFrom} <= ${date}`,
        sql`(${expenseDimensions.effectiveTo} is null or ${expenseDimensions.effectiveTo} >= ${date})`,
      ),
    );
  return new Map(rows.map((r) => [r.code, r]));
}

/** Names of codes of a kind regardless of dates (a closed category still has a name on old claims). */
export async function dimensionNames(
  s: ScopedSession,
  kind: DimensionKind,
): Promise<Map<string, string>> {
  const rows = await s.tx
    .select({ code: expenseDimensions.code, name: expenseDimensions.name })
    .from(expenseDimensions)
    .where(and(eq(expenseDimensions.orgId, s.actor.orgId), eq(expenseDimensions.kind, kind)));
  return new Map(rows.map((r) => [r.code, r.name]));
}

export interface SaveDimensionInput {
  id?: string | undefined;
  kind: DimensionKind;
  code: string;
  name: string;
  effectiveFrom: string;
  effectiveTo?: string | null | undefined;
  sortOrder?: number | undefined;
}

export async function saveDimension(
  s: ScopedSession,
  input: SaveDimensionInput,
): Promise<DimensionRow> {
  if (!hasPermission(s.actor, p['expenses.settings.manage'])) throw new AccessDeniedError();
  if (!DIMENSION_KINDS.includes(input.kind)) throw new ValidationError('errors.expenses.badKind');
  const name = input.name.trim();
  if (name.length < 2 || name.length > 80) throw new ValidationError('errors.expenses.nameLength');
  if (!isDate(input.effectiveFrom) || (input.effectiveTo && !isDate(input.effectiveTo))) {
    throw new ValidationError('errors.expenses.badDate');
  }
  if (input.effectiveTo && input.effectiveTo < input.effectiveFrom) {
    throw new ValidationError('errors.expenses.badDate');
  }
  if (input.id) {
    const [row] = await s.tx
      .select()
      .from(expenseDimensions)
      .where(and(eq(expenseDimensions.orgId, s.actor.orgId), eq(expenseDimensions.id, input.id)))
      .for('update');
    if (!row) throw new ValidationError('errors.expenses.notFound');
    const [updated] = await s.tx
      .update(expenseDimensions)
      .set({
        name,
        effectiveFrom: input.effectiveFrom,
        effectiveTo: input.effectiveTo ?? null,
        sortOrder: input.sortOrder ?? row.sortOrder,
        updatedBy: s.actor.userId,
      })
      .where(eq(expenseDimensions.id, row.id))
      .returning();
    await s.audit({
      action: 'expenses.dimension.update',
      entityType: 'expenses.dimension',
      entityId: row.id,
      before: { name: row.name, effectiveFrom: row.effectiveFrom, effectiveTo: row.effectiveTo },
      after: { name, effectiveFrom: input.effectiveFrom, effectiveTo: input.effectiveTo ?? null },
    });
    return updated!;
  }
  const code = input.code.trim().toUpperCase();
  if (!CODE.test(code)) throw new ValidationError('errors.expenses.badCode');
  const [existing] = await s.tx
    .select({ id: expenseDimensions.id })
    .from(expenseDimensions)
    .where(
      and(
        eq(expenseDimensions.orgId, s.actor.orgId),
        eq(expenseDimensions.kind, input.kind),
        eq(expenseDimensions.code, code),
      ),
    );
  if (existing) throw new ConflictError('errors.expenses.codeTaken');
  const [created] = await s.tx
    .insert(expenseDimensions)
    .values({
      orgId: s.actor.orgId,
      kind: input.kind,
      code,
      name,
      effectiveFrom: input.effectiveFrom,
      effectiveTo: input.effectiveTo ?? null,
      sortOrder: input.sortOrder ?? 100,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .returning();
  await s.audit({
    action: 'expenses.dimension.create',
    entityType: 'expenses.dimension',
    entityId: created!.id,
    after: { kind: input.kind, code, name },
  });
  return created!;
}

// ---------------------------------------------------------------------------------------------
// Ledger mapping

/** The keys a mapping may have: a category code, or the credit side of a way of paying. */
export const creditKeys = (): string[] => [
  'credit:salary',
  ...SEPARATE_MODES.map((m) => `credit:${m}`),
];

export async function listMappings(s: ScopedSession): Promise<MappingRow[]> {
  requireRead(s);
  return s.tx
    .select()
    .from(expenseLedgerMappings)
    .where(eq(expenseLedgerMappings.orgId, s.actor.orgId))
    .orderBy(asc(expenseLedgerMappings.mappingKey), asc(expenseLedgerMappings.effectiveFrom));
}

export function mappingOn(rows: readonly MappingRow[], key: string, date: string): string | null {
  const hit = rows.find(
    (r) =>
      r.mappingKey === key &&
      r.effectiveFrom <= date &&
      (r.effectiveTo === null || r.effectiveTo >= date),
  );
  return hit ? hit.ledger : null;
}

/** Maps a category (or a credit key) to a ledger from a date: the open mapping is closed the day before. */
export async function saveMapping(
  s: ScopedSession,
  input: { mappingKey: string; ledger: string; effectiveFrom: string },
): Promise<MappingRow> {
  if (!hasPermission(s.actor, p['expenses.settings.manage'])) throw new AccessDeniedError();
  const ledger = input.ledger.trim();
  if (ledger.length < 2 || ledger.length > 120)
    throw new ValidationError('errors.expenses.ledgerLength');
  if (!isDate(input.effectiveFrom)) throw new ValidationError('errors.expenses.badDate');
  const key = input.mappingKey.trim();
  const isCredit = key.startsWith('credit:');
  if (isCredit ? !creditKeys().includes(key) : !CODE.test(key)) {
    throw new ValidationError('errors.expenses.badMappingKey');
  }
  const [open] = await s.tx
    .select()
    .from(expenseLedgerMappings)
    .where(
      and(
        eq(expenseLedgerMappings.orgId, s.actor.orgId),
        eq(expenseLedgerMappings.mappingKey, key),
        isNull(expenseLedgerMappings.effectiveTo),
      ),
    )
    .for('update');
  if (open) {
    if (open.effectiveFrom >= input.effectiveFrom)
      throw new ValidationError('errors.expenses.mappingOrder');
    await s.tx
      .update(expenseLedgerMappings)
      .set({ effectiveTo: addDaysTo(input.effectiveFrom, -1), updatedBy: s.actor.userId })
      .where(eq(expenseLedgerMappings.id, open.id));
  }
  const [created] = await s.tx
    .insert(expenseLedgerMappings)
    .values({
      orgId: s.actor.orgId,
      mappingKey: key,
      ledger,
      effectiveFrom: input.effectiveFrom,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .returning();
  await s.audit({
    action: 'expenses.mapping.save',
    entityType: 'expenses.ledger_mapping',
    entityId: created!.id,
    after: { mappingKey: key, ledger, effectiveFrom: input.effectiveFrom },
  });
  return created!;
}
