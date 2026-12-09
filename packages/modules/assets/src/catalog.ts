import { z } from 'zod';
import { and, asc, eq, inArray } from '@solarhr/db/orm';
import { assetKitItems, assetKits, assetTypes, designations, grades } from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  hasPermission,
  NotFoundError,
  ValidationError,
  type ScopedSession,
} from '@solarhr/core';
import { AUDIT } from './constants';
import { requireOrgWide } from './context';
import { assetsPermissions as p } from './permissions';
import { ASSET_FAMILIES } from './pure/constants';

/* Asset types and standard kits: the catalogue, held as data. */

export type AssetTypeRow = typeof assetTypes.$inferSelect;

export const assetTypeInput = z.object({
  id: z.uuid().optional(),
  code: z
    .string()
    .trim()
    .regex(/^[A-Z0-9_]{2,24}$/),
  name: z.string().trim().min(2).max(80),
  family: z.enum(ASSET_FAMILIES),
  requiresSerial: z.boolean().default(false),
  sizes: z.array(z.string().trim().min(1).max(12)).max(30).default([]),
  replacementDays: z.number().int().min(1).max(3650).nullish(),
  systemName: z.string().trim().max(80).nullish(),
  active: z.boolean().default(true),
});

export async function listAssetTypes(s: ScopedSession): Promise<AssetTypeRow[]> {
  if (!hasPermission(s.actor, p['assets.register.read'])) throw new AccessDeniedError();
  return s.tx
    .select()
    .from(assetTypes)
    .where(eq(assetTypes.orgId, s.actor.orgId))
    .orderBy(asc(assetTypes.family), asc(assetTypes.name));
}

export async function saveAssetType(
  s: ScopedSession,
  raw: z.input<typeof assetTypeInput>,
): Promise<{ id: string }> {
  requireOrgWide(s, p['assets.catalog.manage']);
  const parsed = assetTypeInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.assets.invalid');
  const { id, ...input } = parsed.data;
  if (input.family === 'access' && !input.systemName)
    throw new ValidationError('errors.assets.systemRequired');
  const values = {
    ...input,
    replacementDays: input.replacementDays ?? null,
    systemName: input.systemName ?? null,
    updatedBy: s.actor.userId,
  };
  const [clash] = await s.tx
    .select({ id: assetTypes.id })
    .from(assetTypes)
    .where(and(eq(assetTypes.orgId, s.actor.orgId), eq(assetTypes.code, input.code)));
  if (clash && clash.id !== id) throw new ConflictError('errors.assets.typeExists');
  let rowId = id;
  if (id) {
    const [before] = await s.tx
      .select()
      .from(assetTypes)
      .where(and(eq(assetTypes.orgId, s.actor.orgId), eq(assetTypes.id, id)));
    if (!before) throw new NotFoundError();
    // The family says how holdings of the type were recorded, so it stays.
    if (before.family !== input.family) throw new ValidationError('errors.assets.familyFixed');
    await s.tx.update(assetTypes).set(values).where(eq(assetTypes.id, id));
  } else {
    const [row] = await s.tx
      .insert(assetTypes)
      .values({ ...values, orgId: s.actor.orgId, createdBy: s.actor.userId })
      .returning({ id: assetTypes.id });
    rowId = row!.id;
  }
  await s.audit({
    action: id ? 'assets.type.update' : 'assets.type.create',
    entityType: AUDIT.type,
    entityId: rowId!,
    after: { code: input.code, family: input.family, active: input.active },
  });
  return { id: rowId! };
}

export const assetKitInput = z.object({
  id: z.uuid().optional(),
  name: z.string().trim().min(2).max(80),
  designationId: z.uuid().nullish(),
  gradeId: z.uuid().nullish(),
  active: z.boolean().default(true),
  items: z
    .array(
      z.object({
        typeId: z.uuid(),
        quantity: z.number().int().min(1).max(50).default(1),
        accessLevel: z.string().trim().max(40).nullish(),
      }),
    )
    .min(1)
    .max(30),
});

export interface KitView {
  id: string;
  name: string;
  designationId: string | null;
  designation: string | null;
  gradeId: string | null;
  grade: string | null;
  active: boolean;
  items: {
    typeId: string;
    typeName: string;
    family: AssetTypeRow['family'];
    quantity: number;
    accessLevel: string | null;
  }[];
}

export async function listKits(s: ScopedSession): Promise<KitView[]> {
  if (!hasPermission(s.actor, p['assets.register.read'])) throw new AccessDeniedError();
  const orgId = s.actor.orgId;
  const kits = await s.tx
    .select({ kit: assetKits, designation: designations.name, grade: grades.code })
    .from(assetKits)
    .leftJoin(designations, eq(designations.id, assetKits.designationId))
    .leftJoin(grades, eq(grades.id, assetKits.gradeId))
    .where(eq(assetKits.orgId, orgId))
    .orderBy(asc(assetKits.name));
  if (kits.length === 0) return [];
  const items = await s.tx
    .select({ item: assetKitItems, typeName: assetTypes.name, family: assetTypes.family })
    .from(assetKitItems)
    .innerJoin(assetTypes, eq(assetTypes.id, assetKitItems.typeId))
    .where(
      and(
        eq(assetKitItems.orgId, orgId),
        inArray(
          assetKitItems.kitId,
          kits.map((k) => k.kit.id),
        ),
      ),
    )
    .orderBy(asc(assetKitItems.sortOrder));
  return kits.map(({ kit, designation, grade }) => ({
    id: kit.id,
    name: kit.name,
    designationId: kit.designationId,
    designation,
    gradeId: kit.gradeId,
    grade,
    active: kit.active,
    items: items
      .filter((i) => i.item.kitId === kit.id)
      .map((i) => ({
        typeId: i.item.typeId,
        typeName: i.typeName,
        family: i.family,
        quantity: i.item.quantity,
        accessLevel: i.item.accessLevel,
      })),
  }));
}

export async function saveKit(
  s: ScopedSession,
  raw: z.input<typeof assetKitInput>,
): Promise<{ id: string }> {
  requireOrgWide(s, p['assets.catalog.manage']);
  const parsed = assetKitInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.assets.invalid');
  const { id, items, ...input } = parsed.data;
  const orgId = s.actor.orgId;
  const known = await s.tx
    .select({ id: assetTypes.id })
    .from(assetTypes)
    .where(
      and(
        eq(assetTypes.orgId, orgId),
        inArray(
          assetTypes.id,
          items.map((i) => i.typeId),
        ),
      ),
    );
  if (items.some((i) => !known.some((k) => k.id === i.typeId)))
    throw new ValidationError('errors.assets.unknownType');
  const [clash] = await s.tx
    .select({ id: assetKits.id })
    .from(assetKits)
    .where(and(eq(assetKits.orgId, orgId), eq(assetKits.name, input.name)));
  if (clash && clash.id !== id) throw new ConflictError('errors.assets.kitExists');
  const values = {
    name: input.name,
    designationId: input.designationId ?? null,
    gradeId: input.gradeId ?? null,
    active: input.active,
    updatedBy: s.actor.userId,
  };
  let kitId = id;
  if (id) {
    const updated = await s.tx
      .update(assetKits)
      .set(values)
      .where(and(eq(assetKits.orgId, orgId), eq(assetKits.id, id)))
      .returning({ id: assetKits.id });
    if (updated.length === 0) throw new NotFoundError();
    await s.tx.delete(assetKitItems).where(eq(assetKitItems.kitId, id));
  } else {
    const [row] = await s.tx
      .insert(assetKits)
      .values({ ...values, orgId, createdBy: s.actor.userId })
      .returning({ id: assetKits.id });
    kitId = row!.id;
  }
  await s.tx.insert(assetKitItems).values(
    items.map((item, index) => ({
      orgId,
      kitId: kitId!,
      typeId: item.typeId,
      quantity: item.quantity,
      accessLevel: item.accessLevel ?? null,
      sortOrder: index,
    })),
  );
  await s.audit({
    action: id ? 'assets.kit.update' : 'assets.kit.create',
    entityType: AUDIT.kit,
    entityId: kitId!,
    after: { name: input.name, items: items.length, active: input.active },
  });
  return { id: kitId! };
}
