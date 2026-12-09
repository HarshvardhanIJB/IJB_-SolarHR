import { createHash } from 'node:crypto';
import { and, eq } from '@solarhr/db/orm';
import {
  approvalWorkflows,
  assetKitItems,
  assetKits,
  assets,
  assetTypes,
  designations,
  rolePermissions,
  roles,
  rulePacks,
  ruleVersions,
  type Database,
} from '@solarhr/db';
import { insertWorkflowVersion, systemActor, withScope } from '@solarhr/core';
import { upsertDocumentType } from '@solarhr/core/documents';
import { ruleRepository } from '@solarhr/module-rules';
import { DOCUMENT_TYPES, POLICY_PACK, RECOVERY_ENTITY, WRITE_OFF_ENTITY } from './constants';
import { DEMO_TYPES, demoPolicyVersion } from './demo-policy';
import { assetPolicyPack } from './packs';
import { ROLE_GRANTS } from './permissions';
import { registerAssetsModule } from './register-module';

/*
 * Demo data of the assets module for the invented organisation: permissions on the starter roles,
 * the approval workflows (as data), document types, the asset policy pack with invented values,
 * asset types, two standard kits and some invented equipment in stock. Idempotent.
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

  for (const [roleKey, list] of Object.entries(ROLE_GRANTS)) {
    const [role] = await db
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.orgId, orgId), eq(roles.key, roleKey)));
    if (!role) continue;
    for (const entry of list) {
      const [permission, limit] = typeof entry === 'string' ? [entry, null] : entry;
      const inserted = await db
        .insert(rolePermissions)
        .values({
          id: demoAssetId(`role-permission:${roleKey}:${permission}`),
          orgId,
          roleId: role.id,
          permission,
          scopeLimit: limit,
        })
        .onConflictDoNothing()
        .returning({ id: rolePermissions.id });
      summary.permissions += inserted.length;
    }
  }

  for (const workflow of [
    { entityType: RECOVERY_ENTITY, name: 'Asset recovery at exit', step: 'HR review' },
    { entityType: WRITE_OFF_ENTITY, name: 'Asset write-off', step: 'HR review' },
  ]) {
    const id = demoAssetId(`workflow:${workflow.entityType}:v1`);
    const [existing] = await db
      .select({ id: approvalWorkflows.id })
      .from(approvalWorkflows)
      .where(and(eq(approvalWorkflows.orgId, orgId), eq(approvalWorkflows.id, id)));
    if (existing) continue;
    await insertWorkflowVersion(
      db,
      orgId,
      {
        entityType: workflow.entityType,
        name: workflow.name,
        effectiveFrom: new Date('2024-04-01T00:00:00+05:30'),
        fallbackRoleKey: 'admin',
        steps: [{ name: workflow.step, approver: { kind: 'role', ref: 'hr_admin' }, slaHours: 72 }],
      },
      { id },
    );
  }

  await withScope(db, systemActor(orgId), async (s) => {
    const files = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];
    for (const [key, name, media] of [
      [DOCUMENT_TYPES.photo, 'Asset photo', files.slice(1)],
      [DOCUMENT_TYPES.purchase, 'Asset purchase record', files],
      [DOCUMENT_TYPES.handover, 'Asset handover', ['application/pdf']],
    ] as const) {
      await upsertDocumentType(s, {
        key,
        name,
        allowedMediaTypes: [...media],
        maxSizeBytes: 8 * 1024 * 1024,
        sensitive: false,
      });
    }

    const repo = ruleRepository(s);
    const [pack] = await s.tx
      .select({ key: rulePacks.key })
      .from(rulePacks)
      .where(and(eq(rulePacks.orgId, orgId), eq(rulePacks.key, POLICY_PACK)));
    if (!pack) await repo.savePack(assetPolicyPack);
    const versions = await s.tx
      .select({ id: ruleVersions.id })
      .from(ruleVersions)
      .where(and(eq(ruleVersions.orgId, orgId), eq(ruleVersions.packKey, POLICY_PACK)));
    if (demoData && versions.length === 0)
      await repo.saveVersionRow(demoPolicyVersion(), { origin: 'seed' });
  });

  if (!demoData) return summary;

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
