import { and, asc, desc, eq, isNull, lte, or, sql } from '@solarhr/db/orm';
import { statutoryLayouts } from '@solarhr/db';
import { ConflictError, NotFoundError, ValidationError, type ScopedSession } from '@solarhr/core';
import { AUDIT } from './constants';
import { require_ } from './context';
import {
  FILING_OF_LAYOUT,
  addDaysIso,
  layoutSchema,
  validateLayout,
  type FilingKind,
  type LayoutDefinition,
  type LayoutKind,
} from './pure';

/*
 * File layouts are data. A layout version is never edited: a change is a new version, and the old one
 * is closed the day before. A filing keeps the layout it was made with.
 */

export interface LayoutRow {
  id: string;
  key: string;
  kind: LayoutKind;
  name: string;
  stateCode: string | null;
  version: number;
  effectiveFrom: string;
  effectiveTo: string | null;
  verified: boolean;
  active: boolean;
  definition: LayoutDefinition;
}

const toLayout = (r: typeof statutoryLayouts.$inferSelect): LayoutRow => ({
  id: r.id,
  key: r.key,
  kind: r.kind as LayoutKind,
  name: r.name,
  stateCode: r.stateCode,
  version: r.version,
  effectiveFrom: r.effectiveFrom,
  effectiveTo: r.effectiveTo,
  verified: r.verified,
  active: r.active,
  definition: layoutSchema.parse(r.definition),
});

/** Every layout version, newest first within a key. Needs `statutory.filing.read`. */
export async function listLayouts(s: ScopedSession): Promise<LayoutRow[]> {
  require_(s, 'statutory.filing.read');
  const rows = await s.tx
    .select()
    .from(statutoryLayouts)
    .where(eq(statutoryLayouts.orgId, s.actor.orgId))
    .orderBy(asc(statutoryLayouts.kind), asc(statutoryLayouts.key), desc(statutoryLayouts.version));
  return rows.map(toLayout);
}

/** The layout in force for a kind of filing, a state and a month: the newest active version effective on the month's last day. */
export async function layoutFor(
  s: ScopedSession,
  input: {
    filing: FilingKind;
    stateCode: string | null;
    periodTo: string;
    layoutId?: string | undefined;
  },
): Promise<LayoutRow> {
  const kinds = (Object.keys(FILING_OF_LAYOUT) as LayoutKind[]).filter(
    (k) => FILING_OF_LAYOUT[k] === input.filing,
  );
  const rows = await s.tx
    .select()
    .from(statutoryLayouts)
    .where(
      and(
        eq(statutoryLayouts.orgId, s.actor.orgId),
        eq(statutoryLayouts.active, true),
        sql`${statutoryLayouts.kind} in (${sql.join(
          kinds.map((k) => sql`${k}`),
          sql`, `,
        )})`,
        lte(statutoryLayouts.effectiveFrom, input.periodTo),
        or(
          isNull(statutoryLayouts.effectiveTo),
          sql`${statutoryLayouts.effectiveTo} >= ${input.periodTo}`,
        ),
        input.layoutId ? eq(statutoryLayouts.id, input.layoutId) : undefined,
      ),
    )
    .orderBy(desc(statutoryLayouts.version));
  // A layout of the filing's state wins over a general one.
  const hit =
    rows.find((r) => input.stateCode && r.stateCode === input.stateCode) ??
    rows.find((r) => r.stateCode === null);
  if (!hit) throw new NotFoundError();
  return toLayout(hit);
}

/** Adds a layout or a new version of one. Needs `statutory.settings.manage`. */
export async function saveLayout(
  s: ScopedSession,
  input: {
    key: string;
    name: string;
    stateCode: string | null;
    effectiveFrom: string;
    definition: unknown;
    /** A consultant has confirmed this version against the portal's current specification. */
    verified?: boolean | undefined;
  },
): Promise<LayoutRow> {
  require_(s, 'statutory.settings.manage');
  if (!/^[a-z][a-z0-9_]{1,40}$/.test(input.key))
    throw new ValidationError('errors.statutory.layoutKey');
  const name = input.name.trim();
  if (name.length < 2 || name.length > 80) throw new ValidationError('errors.statutory.layoutName');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.effectiveFrom))
    throw new ValidationError('errors.core.badDate');
  if (input.stateCode !== null && !/^[A-Z]{2}$/.test(input.stateCode))
    throw new ValidationError('errors.statutory.state');
  const parsed = layoutSchema.safeParse(input.definition);
  if (!parsed.success || validateLayout(parsed.data).length > 0)
    throw new ValidationError('errors.statutory.layoutInvalid');
  const [latest] = await s.tx
    .select()
    .from(statutoryLayouts)
    .where(and(eq(statutoryLayouts.orgId, s.actor.orgId), eq(statutoryLayouts.key, input.key)))
    .orderBy(desc(statutoryLayouts.version))
    .limit(1);
  if (latest && latest.kind !== parsed.data.kind)
    throw new ConflictError('errors.statutory.layoutKind');
  if (latest && input.effectiveFrom <= latest.effectiveFrom)
    throw new ConflictError('errors.statutory.layoutDate');
  if (latest && latest.effectiveTo === null)
    await s.tx
      .update(statutoryLayouts)
      .set({ effectiveTo: addDaysIso(input.effectiveFrom, -1), updatedBy: s.actor.userId })
      .where(eq(statutoryLayouts.id, latest.id));
  const [row] = await s.tx
    .insert(statutoryLayouts)
    .values({
      orgId: s.actor.orgId,
      key: input.key,
      kind: parsed.data.kind,
      name,
      stateCode: input.stateCode,
      version: (latest?.version ?? 0) + 1,
      definition: parsed.data as unknown as Record<string, unknown>,
      effectiveFrom: input.effectiveFrom,
      verified: input.verified === true,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .returning();
  await s.audit({
    action: latest ? 'statutory.layout.changed' : 'statutory.layout.added',
    entityType: AUDIT.layout,
    entityId: row!.id,
    metadata: { key: row!.key, version: row!.version, verified: row!.verified },
  });
  return toLayout(row!);
}
