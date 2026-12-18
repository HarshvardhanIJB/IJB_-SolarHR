import ExcelJS from 'exceljs';
import { z } from 'zod';
import { and, asc, desc, eq, ilike, or, sql } from '@solarhr/db/orm';
import {
  approvalRequests,
  assetEvents as assetHistory,
  assetHoldings,
  assets,
  assetTypes,
  assetWriteOffs,
  departments,
  legalEntities,
  locations,
  people,
  users,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  defineApprovalEntity,
  hasPermission,
  NotFoundError,
  submitForApproval,
  ValidationError,
  type ApprovalOutcomeContext,
  type ScopedSession,
} from '@solarhr/core';
import { accessTo, refuseOwnDecision } from '@solarhr/module-people';
import { neutralizeCell } from '@solarhr/core/excel';
import { AUDIT, WRITE_OFF_ENTITY } from './constants';
import { assetsResource, myPersonId, orgToday, requireUser, trustedSession } from './context';
import { assetsPermissions as p } from './permissions';
import { ASSET_STATUSES, type AssetStatus } from './pure/constants';
import { recoveryFacts, recoveryProblem } from './pure/recovery';
import { openClearanceOf, proposeRecovery, recordWriteOffRecovery } from './recovery-figure';

/*
 * The equipment register. Status moves by the work itself (issue, return, repair); retiring or
 * writing a thing off is a request a second person approves.
 */

export type AssetRow = typeof assets.$inferSelect;

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const assetInput = z.object({
  typeId: z.uuid(),
  tag: z.string().trim().min(2).max(40),
  serialNo: z.string().trim().max(60).nullish(),
  name: z.string().trim().min(2).max(120),
  purchaseDate: date.nullish(),
  /** Digits of paise. */
  purchaseValuePaise: z
    .string()
    .regex(/^\d{1,14}$/)
    .nullish(),
  warrantyEnd: date.nullish(),
  locationId: z.uuid().nullish(),
  legalEntityId: z.uuid().nullish(),
  departmentId: z.uuid().nullish(),
  note: z.string().trim().max(500).nullish(),
});
export type AssetInput = z.input<typeof assetInput>;

export async function recordAssetEvent(
  s: ScopedSession,
  input: {
    assetId: string;
    kind: string;
    onDate: string;
    personId?: string | null;
    detail?: Record<string, unknown>;
  },
): Promise<void> {
  await s.tx.insert(assetHistory).values({
    orgId: s.actor.orgId,
    assetId: input.assetId,
    kind: input.kind,
    onDate: input.onDate,
    personId: input.personId ?? null,
    actorId: s.actor.userId,
    detail: input.detail ?? {},
  });
}

/**
 * Where a thing sat before it was last issued: it goes back there when it leaves a person, so
 * company stock does not stay with the last holder's department.
 */
export async function stockScope(
  s: ScopedSession,
  assetId: string,
): Promise<{ departmentId: string | null; legalEntityId: string | null }> {
  const [issue] = await s.tx
    .select({ detail: assetHistory.detail })
    .from(assetHistory)
    .where(and(eq(assetHistory.assetId, assetId), eq(assetHistory.kind, 'issued')))
    .orderBy(desc(assetHistory.createdAt))
    .limit(1);
  return {
    departmentId: (issue?.detail.fromDepartmentId as string | null | undefined) ?? null,
    legalEntityId: (issue?.detail.fromLegalEntityId as string | null | undefined) ?? null,
  };
}

const values = (input: z.output<typeof assetInput>) => ({
  typeId: input.typeId,
  tag: input.tag,
  serialNo: input.serialNo || null,
  name: input.name,
  purchaseDate: input.purchaseDate ?? null,
  purchaseValuePaise: input.purchaseValuePaise ? BigInt(input.purchaseValuePaise) : null,
  warrantyEnd: input.warrantyEnd ?? null,
  locationId: input.locationId ?? null,
  legalEntityId: input.legalEntityId ?? null,
  departmentId: input.departmentId ?? null,
  note: input.note ?? null,
});

async function checkUnique(s: ScopedSession, tag: string, serialNo: string | null, self?: string) {
  const rows = await s.tx
    .select({ id: assets.id, tag: assets.tag, serialNo: assets.serialNo })
    .from(assets)
    .where(
      and(
        eq(assets.orgId, s.actor.orgId),
        serialNo
          ? or(
              sql`lower(${assets.tag}) = lower(${tag})`,
              sql`lower(${assets.serialNo}) = lower(${serialNo})`,
            )
          : sql`lower(${assets.tag}) = lower(${tag})`,
      ),
    );
  for (const row of rows) {
    if (row.id === self) continue;
    if (row.tag.toLowerCase() === tag.toLowerCase())
      throw new ConflictError('errors.assets.tagTaken');
    throw new ConflictError('errors.assets.serialTaken');
  }
}

/** Two people saving at once pass the check above; the index then decides, in the same words. */
function taken(error: unknown): never {
  const cause = ((error as { cause?: unknown }).cause ?? error) as {
    code?: string;
    constraint?: string;
  };
  if (cause.code === '23505' && cause.constraint === 'assets_tag_uq')
    throw new ConflictError('errors.assets.tagTaken');
  if (cause.code === '23505' && cause.constraint === 'assets_serial_uq')
    throw new ConflictError('errors.assets.serialTaken');
  throw error;
}

async function equipmentType(s: ScopedSession, typeId: string) {
  const [type] = await s.tx
    .select()
    .from(assetTypes)
    .where(and(eq(assetTypes.orgId, s.actor.orgId), eq(assetTypes.id, typeId)));
  if (!type || type.family !== 'equipment') throw new ValidationError('errors.assets.unknownType');
  return type;
}

export async function createAsset(s: ScopedSession, raw: AssetInput): Promise<{ id: string }> {
  const parsed = assetInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.assets.invalid');
  const row = { ...values(parsed.data), orgId: s.actor.orgId, custodianPersonId: null };
  if (!(await s.allows(assetsResource, p['assets.register.manage'], row)))
    throw new AccessDeniedError();
  const type = await equipmentType(s, row.typeId);
  if (type.requiresSerial && !row.serialNo)
    throw new ValidationError('errors.assets.serialRequired');
  await checkUnique(s, row.tag, row.serialNo);
  const [created] = await s.tx
    .insert(assets)
    .values({ ...row, createdBy: s.actor.userId, updatedBy: s.actor.userId })
    .returning({ id: assets.id })
    .catch(taken);
  const today = await orgToday(s.tx, s.actor.orgId);
  await recordAssetEvent(s, { assetId: created!.id, kind: 'added', onDate: today });
  await s.audit({
    action: 'assets.asset.create',
    entityType: AUDIT.asset,
    entityId: created!.id,
    after: { tag: row.tag, typeId: row.typeId, status: 'in_stock' },
  });
  return { id: created!.id };
}

/** The asset, when it is in the actor's scope for `permission`. */
export async function requireAsset(
  s: ScopedSession,
  assetId: string,
  permission: string,
): Promise<AssetRow> {
  const scope = await s.where(assetsResource, permission);
  const [row] = await s.tx
    .select()
    .from(assets)
    .where(and(scope, eq(assets.id, assetId)))
    .for('update');
  if (!row) throw new NotFoundError();
  return row;
}

export async function updateAsset(
  s: ScopedSession,
  assetId: string,
  raw: AssetInput,
): Promise<void> {
  const parsed = assetInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.assets.invalid');
  const before = await requireAsset(s, assetId, p['assets.register.manage']);
  const next = values(parsed.data);
  if (next.typeId !== before.typeId) throw new ValidationError('errors.assets.typeFixed');
  // While issued, the holder's seat decides who sees the thing.
  if (before.status === 'issued') {
    next.departmentId = before.departmentId;
    next.legalEntityId = before.legalEntityId;
  }
  if (
    !(await s.allows(assetsResource, p['assets.register.manage'], {
      ...next,
      orgId: s.actor.orgId,
      custodianPersonId: before.custodianPersonId,
    }))
  )
    throw new AccessDeniedError();
  const type = await equipmentType(s, next.typeId);
  if (type.requiresSerial && !next.serialNo)
    throw new ValidationError('errors.assets.serialRequired');
  await checkUnique(s, next.tag, next.serialNo, assetId);
  await s.tx
    .update(assets)
    .set({ ...next, updatedBy: s.actor.userId })
    .where(eq(assets.id, assetId))
    .catch(taken);
  const changed = (Object.keys(next) as (keyof typeof next)[]).filter(
    (key) => String(next[key] ?? '') !== String(before[key] ?? ''),
  );
  if (changed.length === 0) return;
  const today = await orgToday(s.tx, s.actor.orgId);
  await recordAssetEvent(s, { assetId, kind: 'edited', onDate: today, detail: { changed } });
  await s.audit({
    action: 'assets.asset.update',
    entityType: AUDIT.asset,
    entityId: assetId,
    metadata: { fields: changed },
  });
}

/** Into repair from stock, or back from repair. */
export async function setRepair(
  s: ScopedSession,
  assetId: string,
  input: { underRepair: boolean; note?: string | null },
): Promise<void> {
  const row = await requireAsset(s, assetId, p['assets.register.manage']);
  const from: AssetStatus = input.underRepair ? 'in_stock' : 'under_repair';
  const to: AssetStatus = input.underRepair ? 'under_repair' : 'in_stock';
  if (row.status !== from) throw new ConflictError('errors.assets.wrongStatus');
  await s.tx
    .update(assets)
    .set({ status: to, updatedBy: s.actor.userId })
    .where(eq(assets.id, assetId));
  const today = await orgToday(s.tx, s.actor.orgId);
  await recordAssetEvent(s, {
    assetId,
    kind: input.underRepair ? 'sent_for_repair' : 'repaired',
    onDate: today,
    detail: input.note ? { note: input.note.slice(0, 200) } : {},
  });
  await s.audit({
    action: 'assets.asset.status',
    entityType: AUDIT.asset,
    entityId: assetId,
    before: { status: from },
    after: { status: to },
  });
}

/**
 * Writing off a thing somebody holds takes it from their account, so what is recovered is decided
 * with it: the policy's figure unless another is given with a reason.
 */
async function recoveryFor(
  s: ScopedSession,
  assetId: string,
  input: { recoveryPaise?: string | null | undefined; recoveryReason?: string | null | undefined },
) {
  const t = trustedSession(s);
  const [holding] = await t.tx
    .select()
    .from(assetHoldings)
    .where(and(eq(assetHoldings.assetId, assetId), eq(assetHoldings.outcome, 'held')));
  if (!holding) throw new ConflictError('errors.assets.wrongStatus');
  if ((await myPersonId(s)) === holding.personId) throw new ConflictError('errors.assets.ownItems');
  if (await openClearanceOf(t, holding.personId))
    throw new ConflictError('errors.assets.clearanceOpen');
  const figure = await proposeRecovery(t, {
    holdingId: holding.id,
    asOf: await orgToday(t.tx, s.actor.orgId),
    outcome: 'not_returned',
  });
  const final = input.recoveryPaise == null ? figure.computed : BigInt(input.recoveryPaise);
  const reason = input.recoveryReason?.trim() ?? '';
  const problem = recoveryProblem({
    finalPaise: final,
    computedPaise: figure.computed,
    valuePaise: figure.valuePaise,
    reason,
    mayExceed: hasPermission(s.actor, p['assets.recovery.approve']),
  });
  if (problem) throw new ValidationError(`errors.assets.${problem}`);
  return {
    personId: holding.personId,
    values: {
      holdingId: holding.id,
      computedPaise: figure.computed,
      recoveryPaise: final,
      recoveryReason: final === figure.computed ? null : reason,
      recoveryBasis: figure.basis,
    },
  };
}

/** The figure a write-off of this held thing would start from; null when nobody holds it. */
export async function writeOffPreview(
  s: ScopedSession,
  assetId: string,
): Promise<{ recoveryPaise: string } | null> {
  const row = await requireAsset(s, assetId, p['assets.register.manage']);
  if (row.status !== 'issued') return null;
  const found = await recoveryFor(s, assetId, {});
  return { recoveryPaise: found.values.recoveryPaise.toString() };
}

export const writeOffInput = z.object({
  toStatus: z.enum(['lost', 'retired']),
  reason: z.string().trim().min(5).max(300),
  /** Digits of paise; absent = the policy's figure. Only for a thing somebody holds. */
  recoveryPaise: z
    .string()
    .regex(/^\d{1,14}$/)
    .nullish(),
  recoveryReason: z.string().trim().max(300).nullish(),
});

/** What the register holds a thing at (what was paid for it), for the trail; null if unrecorded. */
const valueOf = (asset: { purchaseValuePaise: bigint | null }) =>
  asset.purchaseValuePaise?.toString() ?? null;

export async function requestWriteOff(
  s: ScopedSession,
  assetId: string,
  input: z.input<typeof writeOffInput>,
): Promise<{ id: string; approvalRequestId: string }> {
  const userId = requireUser(s);
  const reason = input.reason.trim();
  if (reason.length < 5 || reason.length > 300)
    throw new ValidationError('errors.assets.reasonRequired');
  const row = await requireAsset(s, assetId, p['assets.register.manage']);
  if (row.status === input.toStatus || row.status === 'retired')
    throw new ConflictError('errors.assets.wrongStatus');
  // A thing somebody holds can be written off as lost; it cannot be retired from under them.
  if (row.status === 'issued' && input.toStatus === 'retired')
    throw new ConflictError('errors.assets.returnFirst');
  const [open] = await s.tx
    .select({ id: assetWriteOffs.id })
    .from(assetWriteOffs)
    .where(and(eq(assetWriteOffs.assetId, assetId), eq(assetWriteOffs.status, 'pending')));
  if (open) throw new ConflictError('errors.assets.requestOpen');
  const held = row.status === 'issued' ? await recoveryFor(s, assetId, input) : null;
  const [request] = await s.tx
    .insert(assetWriteOffs)
    .values({
      ...held?.values,
      orgId: s.actor.orgId,
      assetId,
      toStatus: input.toStatus,
      reason,
      legalEntityId: row.legalEntityId,
      departmentId: row.departmentId,
      createdBy: userId,
      updatedBy: userId,
    })
    .returning({ id: assetWriteOffs.id });
  await s.audit({
    action: 'assets.write_off.request',
    entityType: AUDIT.writeOff,
    entityId: request!.id,
    metadata: {
      assetId,
      toStatus: input.toStatus,
      assetValuePaise: valueOf(row),
      ...(held
        ? {
            holderPersonId: held.personId,
            holdingId: held.values.holdingId,
            ...recoveryFacts({
              computedPaise: held.values.computedPaise,
              finalPaise: held.values.recoveryPaise,
            }),
          }
        : {}),
    },
  });
  const approval = await submitForApproval(s, {
    entityType: WRITE_OFF_ENTITY,
    entityId: request!.id,
    makerId: userId,
    title: `${input.toStatus === 'lost' ? 'Write off' : 'Retire'} ${row.tag}`,
    facts: {
      ...(row.departmentId ? { departmentId: row.departmentId } : {}),
      ...(row.legalEntityId ? { legalEntityId: row.legalEntityId } : {}),
      ...(held ? { subjectId: held.personId } : {}),
    },
  });
  return { id: request!.id, approvalRequestId: approval.id };
}

async function applyWriteOff(context: ApprovalOutcomeContext) {
  const { session, trusted } = context;
  const requestId = context.request.entityId;
  const by = session.actor.userId;
  if (!hasPermission(session.actor, p['assets.write_off.approve'])) throw new AccessDeniedError();
  const [request] = await trusted.tx
    .select()
    .from(assetWriteOffs)
    .where(eq(assetWriteOffs.id, requestId))
    .for('update');
  if (!request || request.status !== 'pending') throw new ConflictError('errors.assets.notPending');
  if (request.createdBy === by) throw new AccessDeniedError('errors.assets.ownDecision');
  const [asset] = await trusted.tx
    .select()
    .from(assets)
    .where(eq(assets.id, request.assetId))
    .for('update');
  if (!asset) throw new NotFoundError();
  const today = await orgToday(trusted.tx, trusted.actor.orgId);
  const [holding] = await trusted.tx
    .select()
    .from(assetHoldings)
    .where(and(eq(assetHoldings.assetId, asset.id), eq(assetHoldings.outcome, 'held')))
    .for('update');
  // Issued, returned or issued to someone else since it was asked: the figure no longer stands.
  if ((holding?.id ?? null) !== request.holdingId)
    throw new ConflictError('errors.assets.changedSince');
  if (holding) {
    await refuseOwnDecision(context, holding.personId, 'errors.assets.ownDecision');
    if (!hasPermission(session.actor, p['assets.recovery.approve'])) throw new AccessDeniedError();
    if (await openClearanceOf(trusted, holding.personId))
      throw new ConflictError('errors.assets.clearanceOpen');
    const clearanceId = await recordWriteOffRecovery(trusted, {
      personId: holding.personId,
      holdingId: holding.id,
      description: `${asset.name} (${asset.tag})`,
      onDate: today,
      computedPaise: request.computedPaise ?? 0n,
      finalPaise: request.recoveryPaise ?? 0n,
      adjustReason: request.recoveryReason,
      basis: request.recoveryBasis ?? {},
      note: 'Written off while held',
      scope: { legalEntityId: holding.legalEntityId, departmentId: holding.departmentId },
      preparedBy: request.createdBy,
      approvedBy: by,
    });
    await trusted.tx
      .update(assetHoldings)
      .set({
        outcome: 'not_returned',
        returnedOn: today,
        returnNote: 'Written off',
        clearanceId,
        updatedBy: by,
      })
      .where(eq(assetHoldings.id, holding.id));
    // The money that reaches the final settlement, and both records it changes, on the trail.
    const trail = {
      writeOffId: requestId,
      holderPersonId: holding.personId,
      assetValuePaise: valueOf(asset),
      proposedBy: request.createdBy,
      approvedBy: by,
    };
    const facts = recoveryFacts({
      computedPaise: request.computedPaise ?? 0n,
      finalPaise: request.recoveryPaise ?? 0n,
    });
    await trusted.audit({
      action: 'assets.holding.write_off',
      entityType: AUDIT.holding,
      entityId: holding.id,
      before: { outcome: 'held' },
      after: { outcome: 'not_returned', returnedOn: today },
      metadata: { ...trail, clearanceId },
    });
    await trusted.audit({
      action: 'assets.clearance.approve',
      entityType: AUDIT.clearance,
      entityId: clearanceId,
      after: { status: 'approved', totalPaise: facts.recoveryPaise },
      metadata: { ...trail, holdingId: holding.id, ...facts },
    });
  }
  const home = asset.status === 'issued' ? await stockScope(trusted, asset.id) : {};
  await trusted.tx
    .update(assets)
    .set({ status: request.toStatus, custodianPersonId: null, ...home, updatedBy: by })
    .where(eq(assets.id, asset.id));
  await trusted.tx
    .update(assetWriteOffs)
    .set({ status: 'approved', decidedAt: new Date() })
    .where(eq(assetWriteOffs.id, requestId));
  await recordAssetEvent(trusted, {
    assetId: asset.id,
    kind: request.toStatus,
    onDate: today,
    personId: asset.custodianPersonId,
    detail: { approvedBy: by },
  });
  await trusted.audit({
    action: 'assets.asset.status',
    entityType: AUDIT.asset,
    entityId: asset.id,
    before: { status: asset.status },
    after: { status: request.toStatus },
    metadata: {
      writeOffId: requestId,
      proposedBy: request.createdBy,
      approvedBy: by,
      assetValuePaise: valueOf(asset),
    },
  });
}

async function closeWriteOff(
  trusted: ScopedSession,
  requestId: string,
  status: 'rejected' | 'withdrawn',
) {
  const [closed] = await trusted.tx
    .update(assetWriteOffs)
    .set({ status, decidedAt: new Date() })
    .where(and(eq(assetWriteOffs.id, requestId), eq(assetWriteOffs.status, 'pending')))
    .returning({ assetId: assetWriteOffs.assetId });
  if (!closed) return;
  const [asset] = await trusted.tx
    .select({ purchaseValuePaise: assets.purchaseValuePaise })
    .from(assets)
    .where(and(eq(assets.orgId, trusted.actor.orgId), eq(assets.id, closed.assetId)));
  await trusted.audit({
    action: `assets.write_off.${status}`,
    entityType: AUDIT.writeOff,
    entityId: requestId,
    before: { status: 'pending' },
    after: { status },
    metadata: { assetId: closed.assetId, assetValuePaise: valueOf(asset!) },
  });
}

export function registerWriteOffApproval(): void {
  defineApprovalEntity({
    entityType: WRITE_OFF_ENTITY,
    // About the holder when the thing is issued to someone; about nobody otherwise.
    subject: 'optional',
    readPermission: p['assets.register.read'],
    onApproved: applyWriteOff,
    onRejected: async (context) => {
      const [row] = await context.trusted.tx
        .select({ holderId: assetHoldings.personId })
        .from(assetWriteOffs)
        .innerJoin(assetHoldings, eq(assetHoldings.id, assetWriteOffs.holdingId))
        .where(eq(assetWriteOffs.id, context.request.entityId));
      if (row) await refuseOwnDecision(context, row.holderId, 'errors.assets.ownDecision');
      await closeWriteOff(context.trusted, context.request.entityId, 'rejected');
    },
    onWithdrawn: ({ trusted, request }) => closeWriteOff(trusted, request.entityId, 'withdrawn'),
  });
}

export const assetFilters = z.object({
  q: z.string().trim().max(60).optional(),
  status: z.enum(ASSET_STATUSES).optional(),
  typeId: z.uuid().optional(),
  departmentId: z.uuid().optional(),
  locationId: z.uuid().optional(),
  legalEntityId: z.uuid().optional(),
});
export type AssetFilters = z.input<typeof assetFilters>;

export interface AssetListRow {
  id: string;
  tag: string;
  serialNo: string | null;
  name: string;
  typeId: string;
  typeName: string;
  status: AssetStatus;
  holderId: string | null;
  holderName: string | null;
  department: string | null;
  location: string | null;
  entity: string | null;
  purchaseDate: string | null;
  purchaseValuePaise: string | null;
  warrantyEnd: string | null;
}

export async function listAssets(
  s: ScopedSession,
  raw: AssetFilters = {},
): Promise<AssetListRow[]> {
  const filters = assetFilters.parse(raw);
  const scope = await s.where(assetsResource, p['assets.register.read']);
  const like = filters.q ? `%${filters.q.replace(/[\\%_]/g, '\\$&')}%` : null;
  const rows = await s.tx
    .select({
      asset: assets,
      typeName: assetTypes.name,
      holderName: people.fullName,
      department: departments.name,
      location: locations.name,
      entity: legalEntities.code,
    })
    .from(assets)
    .innerJoin(assetTypes, eq(assetTypes.id, assets.typeId))
    .leftJoin(people, eq(people.id, assets.custodianPersonId))
    .leftJoin(departments, eq(departments.id, assets.departmentId))
    .leftJoin(locations, eq(locations.id, assets.locationId))
    .leftJoin(legalEntities, eq(legalEntities.id, assets.legalEntityId))
    .where(
      and(
        scope,
        filters.status ? eq(assets.status, filters.status) : undefined,
        filters.typeId ? eq(assets.typeId, filters.typeId) : undefined,
        filters.departmentId ? eq(assets.departmentId, filters.departmentId) : undefined,
        filters.locationId ? eq(assets.locationId, filters.locationId) : undefined,
        filters.legalEntityId ? eq(assets.legalEntityId, filters.legalEntityId) : undefined,
        like
          ? or(
              ilike(assets.tag, like),
              ilike(assets.serialNo, like),
              ilike(assets.name, like),
              ilike(people.fullName, like),
            )
          : undefined,
      ),
    )
    .orderBy(asc(assets.tag));
  return rows.map(({ asset, ...rest }) => ({
    id: asset.id,
    tag: asset.tag,
    serialNo: asset.serialNo,
    name: asset.name,
    typeId: asset.typeId,
    status: asset.status,
    holderId: asset.custodianPersonId,
    purchaseDate: asset.purchaseDate,
    purchaseValuePaise: asset.purchaseValuePaise?.toString() ?? null,
    warrantyEnd: asset.warrantyEnd,
    ...rest,
  }));
}

export async function getAsset(s: ScopedSession, assetId: string) {
  const [row] = await listAssetsById(s, assetId);
  if (!row) throw new NotFoundError();
  const [asset] = await s.tx.select().from(assets).where(eq(assets.id, assetId));
  const history = await s.tx
    .select({
      id: assetHistory.id,
      kind: assetHistory.kind,
      onDate: assetHistory.onDate,
      detail: assetHistory.detail,
      personName: people.fullName,
      actorName: users.name,
    })
    .from(assetHistory)
    .leftJoin(people, eq(people.id, assetHistory.personId))
    .leftJoin(users, eq(users.id, assetHistory.actorId))
    .where(and(eq(assetHistory.orgId, s.actor.orgId), eq(assetHistory.assetId, assetId)))
    .orderBy(desc(assetHistory.createdAt));
  const [writeOff] = await s.tx
    .select({
      id: assetWriteOffs.id,
      toStatus: assetWriteOffs.toStatus,
      reason: assetWriteOffs.reason,
      recoveryPaise: assetWriteOffs.recoveryPaise,
    })
    .from(assetWriteOffs)
    .where(and(eq(assetWriteOffs.assetId, assetId), eq(assetWriteOffs.status, 'pending')));
  const [approval] = writeOff
    ? await s.tx
        .select({ id: approvalRequests.id })
        .from(approvalRequests)
        .where(
          and(
            eq(approvalRequests.orgId, s.actor.orgId),
            eq(approvalRequests.entityType, WRITE_OFF_ENTITY),
            eq(approvalRequests.entityId, writeOff.id),
          ),
        )
        .orderBy(desc(approvalRequests.createdAt))
        .limit(1)
    : [];
  const [holding] = await s.tx
    .select({ id: assetHoldings.id, issuedOn: assetHoldings.issuedOn })
    .from(assetHoldings)
    .where(and(eq(assetHoldings.assetId, assetId), eq(assetHoldings.outcome, 'held')));
  return {
    ...row,
    locationId: asset!.locationId,
    legalEntityId: asset!.legalEntityId,
    departmentId: asset!.departmentId,
    note: asset!.note,
    holding: holding ?? null,
    // Whether the viewer may open the holder's record: the people module's own decision for that person
    // (a person outside the viewer's access reads as plain text, and says nothing more than the name).
    holderOpens: asset!.custodianPersonId
      ? (await accessTo(s, asset!.custodianPersonId)).level !== null
      : false,
    writeOff: writeOff
      ? {
          ...writeOff,
          recoveryPaise: writeOff.recoveryPaise?.toString() ?? null,
          approvalRequestId: approval?.id ?? null,
        }
      : null,
    history,
    can: {
      manage: await s.allows(assetsResource, p['assets.register.manage'], asset!),
    },
  };
}

async function listAssetsById(s: ScopedSession, assetId: string) {
  const [asset] = await s.tx
    .select({ tag: assets.tag })
    .from(assets)
    .where(and(await s.where(assetsResource, p['assets.register.read']), eq(assets.id, assetId)));
  if (!asset) return [];
  return (await listAssets(s, { q: asset.tag })).filter((r) => r.id === assetId);
}

/** The register as a workbook, with the same filters and scope as the screen. */
export async function exportRegister(
  s: ScopedSession,
  filters: AssetFilters = {},
): Promise<{ fileName: string; base64: string; rows: number }> {
  const rows = await listAssets(s, filters);
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('Assets');
  sheet.columns = [
    { header: 'Asset tag', key: 'tag', width: 16 },
    { header: 'Type', key: 'typeName', width: 18 },
    { header: 'Name', key: 'name', width: 28 },
    { header: 'Serial number', key: 'serialNo', width: 20 },
    { header: 'Status', key: 'status', width: 14 },
    { header: 'Held by', key: 'holderName', width: 24 },
    { header: 'Department', key: 'department', width: 20 },
    { header: 'Location', key: 'location', width: 20 },
    { header: 'Legal entity', key: 'entity', width: 12 },
    { header: 'Purchased', key: 'purchaseDate', width: 14 },
    { header: 'Purchase value (₹)', key: 'value', width: 18 },
    { header: 'Warranty ends', key: 'warrantyEnd', width: 14 },
  ];
  const day = (iso: string | null) => (iso ? iso.split('-').reverse().join('-') : '');
  for (const row of rows) {
    const paise = row.purchaseValuePaise ? BigInt(row.purchaseValuePaise) : null;
    sheet.addRow({
      tag: neutralizeCell(row.tag),
      typeName: neutralizeCell(row.typeName),
      name: neutralizeCell(row.name),
      serialNo: neutralizeCell(row.serialNo ?? ''),
      status: row.status.replace('_', ' '),
      holderName: neutralizeCell(row.holderName ?? ''),
      department: neutralizeCell(row.department ?? ''),
      location: neutralizeCell(row.location ?? ''),
      entity: neutralizeCell(row.entity ?? ''),
      purchaseDate: day(row.purchaseDate),
      value: paise === null ? '' : `${paise / 100n}.${String(paise % 100n).padStart(2, '0')}`,
      warrantyEnd: day(row.warrantyEnd),
    });
  }
  sheet.getRow(1).font = { bold: true };
  await s.audit({
    action: 'export',
    entityType: AUDIT.asset,
    entityId: s.actor.orgId,
    metadata: { rows: rows.length, filters },
  });
  const buffer = await book.xlsx.writeBuffer();
  const today = await orgToday(s.tx, s.actor.orgId);
  return {
    fileName: `asset-register-${today}.xlsx`,
    base64: Buffer.from(buffer).toString('base64'),
    rows: rows.length,
  };
}

/** The asset a write-off request is about: the approval screen knows only the record. */
export async function writeOffAssetId(s: ScopedSession, writeOffId: string): Promise<string> {
  const [row] = await s.tx
    .select({ assetId: assetWriteOffs.assetId })
    .from(assetWriteOffs)
    .where(and(eq(assetWriteOffs.orgId, s.actor.orgId), eq(assetWriteOffs.id, writeOffId)));
  if (!row) throw new NotFoundError();
  await requireAsset(s, row.assetId, p['assets.register.read']);
  return row.assetId;
}
