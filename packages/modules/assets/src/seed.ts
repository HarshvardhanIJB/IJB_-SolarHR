import { createHash } from 'node:crypto';
import { and, eq } from '@solarhr/db/orm';
import {
  assetKitItems,
  assetKits,
  assets,
  assetTypes,
  designations,
  ruleVersions,
  type Database,
} from '@solarhr/db';
import { createReferenceContext, systemActor, withScope } from '@solarhr/core';
import { ruleRepository } from '@solarhr/module-rules';
import { POLICY_PACK } from './constants';
import { DEMO_TYPES, demoPolicyVersion } from './demo-policy';
import { applyAssetsReference } from './reference';
import { registerAssetsModule } from './register-module';

/*
 * Demo data of the assets module for the invented organisation: assets' reference data
 * (./reference.ts, with the demo's ids), then the asset policy pack's invented demo version, asset
 * types, two standard kits and some invented equipment in stock. Idempotent.
 */

export const demoAssetId = (name: string) => {
  const hex = createHash('sha1').update(`solarhr-demo:assets:${name}`).digest('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}`,
    hex.slice(20, 32),
  ].join('-');
};

const STOCK = [
  {
    type: 'LAPTOP',
    tag: 'DHE-LT-001',
    serial: 'DEMO-LT-5001',
    name: 'Demo Notebook 14',
    value: 60000,
    bought: '2026-01-12',
    warranty: '2029-01-11',
  },
  {
    type: 'LAPTOP',
    tag: 'DHE-LT-002',
    serial: 'DEMO-LT-5002',
    name: 'Demo Notebook 14',
    value: 60000,
    bought: '2026-01-12',
    warranty: '2029-01-11',
  },
  {
    type: 'PHONE',
    tag: 'DHE-PH-001',
    serial: 'DEMO-PH-7001',
    name: 'Demo Phone A5',
    value: 20000,
    bought: '2026-03-02',
    warranty: '2027-03-01',
  },
  {
    type: 'SIM',
    tag: 'DHE-SIM-001',
    serial: null,
    name: 'Demo mobile connection',
    value: null,
    bought: null,
    warranty: null,
  },
  {
    type: 'TOOLKIT',
    tag: 'DHE-TK-001',
    serial: null,
    name: 'Demo electrician tool kit',
    value: 8000,
    bought: '2026-02-10',
    warranty: null,
  },
] as const;

const KITS = [
  {
    name: 'Office joiner',
    designation: null,
    items: [
      { type: 'LAPTOP', quantity: 1 },
      { type: 'EMAIL', quantity: 1, accessLevel: 'User' },
    ],
  },
  {
    name: 'Engineer on site',
    designation: 'ENG',
    items: [
      { type: 'LAPTOP', quantity: 1 },
      { type: 'PHONE', quantity: 1 },
      { type: 'HELMET', quantity: 1 },
      { type: 'EMAIL', quantity: 1, accessLevel: 'User' },
    ],
  },
] as const;

export async function seedAssets(
  db: Database,
  orgId: string,
  options: { demoData?: boolean } = {},
): Promise<{ permissions: number; types: number; assets: number }> {
  registerAssetsModule();
  const demoData = options.demoData ?? true;
  const summary = { permissions: 0, types: 0, assets: 0 };

  const { ctx } = await createReferenceContext(db, orgId, 'assets', { mode: 'demo' });
  summary.permissions = await applyAssetsReference(ctx);

  if (!demoData) return summary;

  await withScope(db, systemActor(orgId), async (s) => {
    const versions = await s.tx
      .select({ id: ruleVersions.id })
      .from(ruleVersions)
      .where(and(eq(ruleVersions.orgId, orgId), eq(ruleVersions.packKey, POLICY_PACK)));
    if (versions.length === 0) {
      await ruleRepository(s).saveVersionRow(demoPolicyVersion(), { origin: 'seed' });
    }
  });

  for (const type of DEMO_TYPES) {
    const inserted = await db
      .insert(assetTypes)
      .values({
        id: demoAssetId(`type:${type.code}`),
        orgId,
        code: type.code,
        name: type.name,
        family: type.family,
        requiresSerial: type.requiresSerial ?? false,
        sizes: type.sizes ?? [],
        replacementDays: type.replacementDays ?? null,
        systemName: type.systemName ?? null,
      })
      .onConflictDoNothing()
      .returning({ id: assetTypes.id });
    summary.types += inserted.length;
  }
  const types = await db.select().from(assetTypes).where(eq(assetTypes.orgId, orgId));
  const typeId = (code: string) => types.find((t) => t.code === code)!.id;

  const entities = await db.query.legalEntities.findMany({
    where: (le, { eq: is }) => is(le.orgId, orgId),
  });
  const entity = entities.find((le) => le.code === 'DHE');
  for (const item of STOCK) {
    const inserted = await db
      .insert(assets)
      .values({
        id: demoAssetId(`asset:${item.tag}`),
        orgId,
        typeId: typeId(item.type),
        tag: item.tag,
        serialNo: item.serial,
        name: item.name,
        purchaseDate: item.bought,
        purchaseValuePaise: item.value === null ? null : BigInt(item.value) * 100n,
        warrantyEnd: item.warranty,
        legalEntityId: entity?.id ?? null,
      })
      .onConflictDoNothing()
      .returning({ id: assets.id });
    summary.assets += inserted.length;
  }

  for (const kit of KITS) {
    const id = demoAssetId(`kit:${kit.name}`);
    const [designation] = kit.designation
      ? await db
          .select({ id: designations.id })
          .from(designations)
          .where(and(eq(designations.orgId, orgId), eq(designations.code, kit.designation)))
      : [];
    const inserted = await db
      .insert(assetKits)
      .values({ id, orgId, name: kit.name, designationId: designation?.id ?? null })
      .onConflictDoNothing()
      .returning({ id: assetKits.id });
    if (inserted.length === 0) continue;
    await db.insert(assetKitItems).values(
      kit.items.map((line, index) => ({
        orgId,
        kitId: id,
        typeId: typeId(line.type),
        quantity: line.quantity,
        accessLevel: 'accessLevel' in line ? line.accessLevel : null,
        sortOrder: index,
      })),
    );
  }
  return summary;
}
