import { and, asc, desc, eq, gte, inArray, isNull, lte, ne, or, sql } from '@solarhr/db/orm';
import {
  approvalRequests,
  companyChangeRequests,
  legalEntities,
  legalEntityBankAccounts,
  legalEntityRegistrations,
  locations,
  roleAssignments,
  roles,
  users,
  type Executor,
} from '@solarhr/db';
import { hasPermission } from '../access/actor';
import { corePermissions as p } from '../access/permissions';
import type { ScopedSession } from '../access/scope';
import { defineApprovalEntity } from '../approvals/registry';
import { getVisibleRequest } from '../approvals/engine';
import { findActiveWorkflow, getWorkflowSteps } from '../approvals/workflows';
import {
  getFieldCipher,
  maskSensitive,
  sealSensitive,
  type SealedValue,
} from '../crypto/sensitive';
import { AccessDeniedError, ConflictError, NotFoundError, ValidationError } from '../errors';
import {
  bankAccountsResource,
  legalEntitiesResource,
  locationsResource,
  registrationsResource,
} from '../resources';
import {
  assertCanClose,
  assertUnused,
  closeBlockers,
  entityDependents,
  locationDependents,
  type CloseBlockers,
  type DependentCount,
} from './closed';
import { applyDocumentTypeChange } from './document-types';
import { applyLimit, findLimitSlot, planLimit, type LimitProposal } from './limits';
import {
  asText,
  bankChanges,
  diffFields,
  maskPan,
  maskRegistration,
  sealedChange,
  previewOf,
  registrationChanges,
  type FieldChange,
  type OpenBank,
  type OpenRegistration,
} from './preview';
import {
  assertCodeFree,
  assertNoOpenChange,
  COMPANY_APPROVAL_ENTITY,
  companyChangesResource,
  companyToday,
  dayBefore,
  lockTarget,
  parseOrInvalid,
  record,
  type CompanyChangeRow,
} from './record';
import {
  entityProposalSchema,
  locationProposalSchema,
  type EntityProposal,
  type LocationProposal,
} from './schema';

/*
 * Company set-up: legal entities and locations (Settings › Company).
 *
 * Every change is a request: it is recorded with its identifiers already sealed and with a
 * before-and-after list of what it changes (identifiers masked to the last four), goes through the
 * approval engine (the person who proposes cannot approve) and only an approval writes the entity
 * or the location. An entity or a location that anything uses is closed with an end date, never
 * deleted; what uses it is found from the database's own columns, so a table a later module adds
 * is counted without anyone remembering to list it here.
 */

const SEAL_PAN = { kind: 'pan', purpose: 'legal_entities.pan' } as const;
const SEAL_BANK = {
  kind: 'bank_account',
  purpose: 'legal_entity_bank_accounts.account_number',
} as const;

// ── reading ──────────────────────────────────────────────────────────────────────────────────────

type EntityRow = typeof legalEntities.$inferSelect;

/** An entity as the screens see it: the PAN only masked, never the envelope or the index. */
export function entityView(row: EntityRow) {
  const rest: Record<string, unknown> = { ...row };
  delete rest['panEnc'];
  delete rest['panBidx'];
  delete rest['panLast4'];
  return {
    ...(rest as Omit<EntityRow, 'panEnc' | 'panBidx' | 'panLast4'>),
    panMasked: maskPan(row.panLast4),
  };
}
export type EntityView = ReturnType<typeof entityView>;

export async function listEntities(s: ScopedSession): Promise<EntityView[]> {
  const rows = await s.list(legalEntitiesResource, { orderBy: [asc(legalEntities.code)] });
  return rows.map(entityView);
}

export interface EntityOverview {
  /** The organisation's date today, for the date a close may name at most. */
  today: string;
  entity: EntityView;
  registrations: {
    id: string;
    kind: (typeof legalEntityRegistrations.$inferSelect)['kind'];
    stateCode: string | null;
    /** In full, except the PAN part of a GSTIN. */
    registrationNumber: string;
    authority: string | null;
    effectiveFrom: string;
    effectiveTo: string | null;
  }[];
  bankAccounts: {
    id: string;
    purpose: 'salary' | 'statutory' | 'general';
    bankName: string;
    branch: string | null;
    ifsc: string;
    accountName: string;
    accountNumberMasked: string;
    effectiveFrom: string;
    effectiveTo: string | null;
  }[];
  locations: { id: string; code: string; name: string; active: boolean }[];
  dependents: DependentCount[];
  /** Number formats that apply: the entity's own, and the organisation-wide ones it falls back to. */
  numberFormats: { own: number; orgWide: number };
}

/** One entity with what is set up for it and what already uses it. Needs `core.entity.manage`. */
export async function getEntityOverview(s: ScopedSession, id: string): Promise<EntityOverview> {
  const entity = await s.get(legalEntitiesResource, id);
  const orgId = s.actor.orgId;
  // Registrations and bank accounts are read through their own scoped resources: a person scoped to
  // one entity reads those of that entity only, however widely the entity list itself is read.
  const registrations = await s.list(registrationsResource, {
    where: eq(legalEntityRegistrations.legalEntityId, id),
    orderBy: [asc(legalEntityRegistrations.kind), desc(legalEntityRegistrations.effectiveFrom)],
  });
  const banks = hasPermission(s.actor, p['core.bank_account.read'])
    ? await s.list(bankAccountsResource, {
        where: eq(legalEntityBankAccounts.legalEntityId, id),
        orderBy: [desc(legalEntityBankAccounts.effectiveFrom)],
      })
    : [];
  const places = await s.list(locationsResource, {
    where: eq(locations.legalEntityId, id),
    orderBy: [asc(locations.code)],
  });
  const dependents = await entityDependents(s.tx, orgId, id);
  const formats = await s.tx.execute<{ own: number; org_wide: number }>(
    sql`select count(*) filter (where legal_entity_id = ${id})::int as own,
               count(*) filter (where legal_entity_id is null)::int as org_wide
        from sequence_formats where org_id = ${orgId}`,
  );
  return {
    today: await companyToday(s.tx, orgId),
    entity: entityView(entity),
    registrations: registrations.map((r) => ({
      id: r.id,
      kind: r.kind,
      stateCode: r.stateCode,
      registrationNumber: maskRegistration(r.kind, r.registrationNumber) ?? '',
      authority: r.authority,
      effectiveFrom: r.effectiveFrom,
      effectiveTo: r.effectiveTo,
    })),
    bankAccounts: banks.map((b) => ({
      id: b.id,
      purpose: b.purpose,
      bankName: b.bankName,
      branch: b.branch,
      ifsc: b.ifsc,
      accountName: b.accountName,
      accountNumberMasked: maskSensitive('bank_account', b.accountNumberLast4),
      effectiveFrom: b.effectiveFrom,
      effectiveTo: b.effectiveTo,
    })),
    locations: places.map((l) => ({ id: l.id, code: l.code, name: l.name, active: l.active })),
    dependents,
    numberFormats: {
      own: Number(formats.rows[0]?.own ?? 0),
      orgWide: Number(formats.rows[0]?.org_wide ?? 0),
    },
  };
}

export async function listLocations(s: ScopedSession) {
  return s.list(locationsResource, { orderBy: [asc(locations.code)] });
}

/** One location with the counts of what uses it. */
export async function getLocationDependents(s: ScopedSession, id: string) {
  const location = await s.get(locationsResource, id);
  return {
    today: await companyToday(s.tx, s.actor.orgId),
    location,
    dependents: await locationDependents(s.tx, s.actor.orgId, id),
  };
}

/** What is in the way of closing an entity on a day, for the screen to say before anyone proposes it. */
export async function entityCloseCheck(
  s: ScopedSession,
  entityId: string,
  closedOn: string,
): Promise<CloseBlockers> {
  const entity = await s.get(legalEntitiesResource, entityId);
  if (!(await s.allows(legalEntitiesResource, p['core.entity.manage'], entity)))
    throw new AccessDeniedError();
  return closeBlockers(s.tx, s.actor.orgId, { kind: 'entity', id: entity.id }, closedOn);
}

/** The same for a location. */
export async function locationCloseCheck(
  s: ScopedSession,
  locationId: string,
  closedOn: string,
): Promise<CloseBlockers> {
  const location = await s.get(locationsResource, locationId);
  if (!(await s.allows(locationsResource, p['core.location.manage'], location)))
    throw new AccessDeniedError();
  return closeBlockers(s.tx, s.actor.orgId, { kind: 'location', id: location.id }, closedOn);
}

/**
 * Whether anyone other than the signed-in person could approve a company set-up change today: a
 * holder of the role of a step of the route, or of its fallback role, whose login is not disabled.
 * When nobody could, the screens say that a second person with the right role is needed, rather
 * than leave a proposal waiting without explanation.
 */
export async function companyApprovers(s: ScopedSession): Promise<{
  otherApprovers: number;
  roleKeys: string[];
}> {
  if (!mayPropose(s)) throw new AccessDeniedError();
  const workflow = await findActiveWorkflow(s, COMPANY_APPROVAL_ENTITY, new Date());
  if (!workflow) return { otherApprovers: 0, roleKeys: [] };
  const steps = await getWorkflowSteps(s, workflow.id);
  const roleKeys = [
    ...new Set([
      ...steps.filter((step) => step.approverKind === 'role').map((step) => step.approverRef),
      ...(workflow.fallbackRoleKey ? [workflow.fallbackRoleKey] : []),
    ]),
  ];
  if (roleKeys.length === 0) return { otherApprovers: 0, roleKeys };
  const today = await companyToday(s.tx, s.actor.orgId);
  const holders = await s.tx
    .selectDistinct({ userId: roleAssignments.userId })
    .from(roleAssignments)
    .innerJoin(roles, eq(roles.id, roleAssignments.roleId))
    .innerJoin(users, eq(users.id, roleAssignments.userId))
    .where(
      and(
        eq(roleAssignments.orgId, s.actor.orgId),
        inArray(roles.key, roleKeys),
        ne(users.status, 'disabled'),
        lte(roleAssignments.effectiveFrom, today),
        or(isNull(roleAssignments.effectiveTo), gte(roleAssignments.effectiveTo, today)),
      ),
    );
  return {
    otherApprovers: holders.filter((holder) => holder.userId !== s.actor.userId).length,
    roleKeys,
  };
}

// ── requests ─────────────────────────────────────────────────────────────────────────────────────

export interface CompanyChangeView {
  id: string;
  subject: CompanyChangeRow['subject'];
  kind: CompanyChangeRow['kind'];
  status: CompanyChangeRow['status'];
  targetId: string | null;
  label: string;
  reason: string | null;
  effectiveOn: string | null;
  createdAt: string;
  createdBy: string | null;
  approvalRequestId: string | null;
  /** Every field the change touches, before and after (identifiers masked). Empty once decided. */
  preview: FieldChange[];
}

/** May this person propose or read company set-up changes of any kind? */
function mayPropose(s: ScopedSession): boolean {
  return (
    hasPermission(s.actor, p['core.entity.manage']) ||
    hasPermission(s.actor, p['core.location.manage']) ||
    hasPermission(s.actor, 'approvals.workflow.manage') ||
    hasPermission(s.actor, 'documents.type.manage')
  );
}

async function withApprovalIds(
  s: ScopedSession,
  rows: CompanyChangeRow[],
  previewFor: (row: CompanyChangeRow) => Promise<FieldChange[]>,
): Promise<CompanyChangeView[]> {
  if (rows.length === 0) return [];
  const approvals = await s.tx
    .select({ id: approvalRequests.id, entityId: approvalRequests.entityId })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        eq(approvalRequests.entityType, COMPANY_APPROVAL_ENTITY),
        inArray(
          approvalRequests.entityId,
          rows.map((row) => row.id),
        ),
      ),
    )
    .orderBy(asc(approvalRequests.createdAt));
  const latest = new Map(approvals.map((a) => [a.entityId, a.id]));
  const previews = new Map<string, FieldChange[]>();
  for (const row of rows) previews.set(row.id, await previewFor(row));
  return rows.map((row) => ({
    id: row.id,
    subject: row.subject,
    kind: row.kind,
    status: row.status,
    targetId: row.targetId,
    label: row.label,
    reason: row.reason,
    effectiveOn: row.effectiveOn,
    createdAt: row.createdAt.toISOString(),
    createdBy: row.createdBy,
    approvalRequestId: latest.get(row.id) ?? null,
    preview: previews.get(row.id) ?? [],
  }));
}

/** May this person propose and read changes of this kind, for the entity the change is about? */
async function canManageChange(s: ScopedSession, row: CompanyChangeRow): Promise<boolean> {
  const orgId = s.actor.orgId;
  switch (row.subject) {
    case 'entity':
      return s.allows(legalEntitiesResource, p['core.entity.manage'], {
        orgId,
        ...(row.legalEntityId ? { id: row.legalEntityId } : {}),
      });
    case 'location':
      return s.allows(locationsResource, p['core.location.manage'], {
        orgId,
        legalEntityId: row.legalEntityId,
      });
    case 'workflow_limit':
      return hasPermission(s.actor, 'approvals.workflow.manage');
    case 'document_type':
      return hasPermission(s.actor, 'documents.type.manage');
    // A setting is the whole company's: the set-up right for every legal entity.
    case 'setting':
      return s.allows(legalEntitiesResource, p['core.entity.manage'], { orgId });
  }
}

/** The bank rows of a preview are for people who may read that entity's bank accounts. */
async function canSeeBankRows(s: ScopedSession, row: CompanyChangeRow): Promise<boolean> {
  return s.allows(bankAccountsResource, p['core.bank_account.read'], {
    orgId: s.actor.orgId,
    ...(row.legalEntityId ? { legalEntityId: row.legalEntityId } : {}),
  });
}

async function previewOfRow(
  s: ScopedSession,
  row: CompanyChangeRow,
  full: boolean,
): Promise<FieldChange[]> {
  if (row.status !== 'pending') return [];
  const preview = previewOf(row.payload);
  return full || (await canSeeBankRows(s, row))
    ? preview
    : preview.filter((change) => !change.field.startsWith('bank.'));
}

/**
 * Change requests, newest first (the payload with its sealed identifiers is never returned). A
 * person lists those of the kind they may manage, for the entities they may manage; the bank rows
 * of a change are shown only to those who may read that entity's bank accounts.
 */
export async function listCompanyChanges(
  s: ScopedSession,
  options: { subject?: CompanyChangeRow['subject']; status?: CompanyChangeRow['status'][] } = {},
): Promise<CompanyChangeView[]> {
  // Proposals are for the people who may propose; reading the entity list is open to all staff.
  if (!mayPropose(s)) throw new AccessDeniedError();
  const all = await s.list(companyChangesResource, {
    where: and(
      options.subject ? eq(companyChangeRequests.subject, options.subject) : undefined,
      options.status?.length ? inArray(companyChangeRequests.status, options.status) : undefined,
    ),
    orderBy: [desc(companyChangeRequests.createdAt)],
  });
  const rows: CompanyChangeRow[] = [];
  for (const row of all) if (await canManageChange(s, row)) rows.push(row);
  return withApprovalIds(s, rows, (row) => previewOfRow(s, row, false));
}

/**
 * One change with its before-and-after list: what the person it is sent to reads before deciding.
 * Whoever can see the change's approval request (its maker, an approver, a delegate, a reader of the
 * entity's approvals) reads it in full; anyone else needs the manage permission for that kind of
 * change and entity, and sees the bank rows only with the right to read that entity's bank accounts.
 */
export async function getCompanyChange(s: ScopedSession, id: string): Promise<CompanyChangeView> {
  const [row] = await s.tx
    .select()
    .from(companyChangeRequests)
    .where(and(eq(companyChangeRequests.orgId, s.actor.orgId), eq(companyChangeRequests.id, id)));
  if (!row) throw new NotFoundError();
  const [approval] = await s.tx
    .select({ id: approvalRequests.id })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        eq(approvalRequests.entityType, COMPANY_APPROVAL_ENTITY),
        eq(approvalRequests.entityId, row.id),
      ),
    )
    .orderBy(desc(approvalRequests.createdAt))
    .limit(1);
  let visible = false;
  if (approval) {
    try {
      await getVisibleRequest(s, approval.id);
      visible = true;
    } catch {
      visible = false;
    }
  }
  if (!visible && !(mayPropose(s) && (await canManageChange(s, row))))
    throw new AccessDeniedError();
  const [view] = await withApprovalIds(s, [row], (r) => previewOfRow(s, r, visible));
  return view!;
}

// ── proposals ────────────────────────────────────────────────────────────────────────────────────

async function sealBank(
  orgId: string,
  bank: { accountNumber: string } & Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const { accountNumber, ...rest } = bank;
  return {
    ...rest,
    account: await sealSensitive(getFieldCipher(), { orgId, ...SEAL_BANK, value: accountNumber }),
  };
}

const ENTITY_FIELDS = [
  'legalName',
  'tradeName',
  'cin',
  'addressLine1',
  'addressLine2',
  'city',
  'stateCode',
  'pincode',
] as const;

/** The salary bank and registrations in force, for the "before" of a change. */
async function openSetup(s: ScopedSession, entityId: string) {
  const orgId = s.actor.orgId;
  const registrations: OpenRegistration[] = await s.tx
    .select({
      kind: legalEntityRegistrations.kind,
      stateCode: legalEntityRegistrations.stateCode,
      registrationNumber: legalEntityRegistrations.registrationNumber,
      authority: legalEntityRegistrations.authority,
    })
    .from(legalEntityRegistrations)
    .where(
      and(
        eq(legalEntityRegistrations.orgId, orgId),
        eq(legalEntityRegistrations.legalEntityId, entityId),
        isNull(legalEntityRegistrations.effectiveTo),
      ),
    );
  const [bank] = await s.tx
    .select({
      bankName: legalEntityBankAccounts.bankName,
      branch: legalEntityBankAccounts.branch,
      ifsc: legalEntityBankAccounts.ifsc,
      accountName: legalEntityBankAccounts.accountName,
      accountNumberLast4: legalEntityBankAccounts.accountNumberLast4,
      accountNumberBidx: legalEntityBankAccounts.accountNumberBidx,
    })
    .from(legalEntityBankAccounts)
    .where(
      and(
        eq(legalEntityBankAccounts.orgId, orgId),
        eq(legalEntityBankAccounts.legalEntityId, entityId),
        eq(legalEntityBankAccounts.purpose, 'salary'),
        isNull(legalEntityBankAccounts.effectiveTo),
      ),
    );
  return { registrations, bank: (bank ?? null) as OpenBank | null };
}

async function requireBankManage(s: ScopedSession, legalEntityId: string | null) {
  // Writing a salary bank account is a bank-account change, not only an entity change, and it is
  // allowed for that entity (a new entity has none yet: it needs the permission organisation-wide).
  const row: Record<string, unknown> = { orgId: s.actor.orgId };
  if (legalEntityId) row['legalEntityId'] = legalEntityId;
  if (!(await s.allows(bankAccountsResource, p['core.bank_account.manage'], row)))
    throw new AccessDeniedError();
}

/**
 * Proposes a change to a legal entity: add, change, close (with the last day of use) or remove one
 * nothing uses. Needs `core.entity.manage` (and `core.bank_account.manage` for a salary bank); an
 * entity-scoped holder cannot add a new entity. Returns the request and its approval request id;
 * nothing is written until a second user approves.
 */
export async function proposeEntityChange(s: ScopedSession, raw: EntityProposal) {
  const input = parseOrInvalid(() => entityProposalSchema.parse(raw));
  const orgId = s.actor.orgId;
  const today = await companyToday(s.tx, orgId);
  const reason = input.reason ?? null;

  if (input.kind === 'create') {
    if (!(await s.allows(legalEntitiesResource, p['core.entity.manage'], { orgId })))
      throw new AccessDeniedError();
    if (input.salaryBank) await requireBankManage(s, null);
    await assertCodeFree(
      s,
      'entity',
      input.code,
      s.tx
        .select({ id: legalEntities.id })
        .from(legalEntities)
        .where(and(eq(legalEntities.orgId, orgId), eq(legalEntities.code, input.code))),
    );
    const cipher = getFieldCipher();
    const pan = await sealSensitive(cipher, { orgId, ...SEAL_PAN, value: input.pan });
    const registrations = input.registrations ?? [];
    const bank = input.salaryBank ? await sealBank(orgId, input.salaryBank) : null;
    const payload: Record<string, unknown> = {
      code: input.code,
      legalName: input.legalName,
      tradeName: input.tradeName,
      cin: input.cin,
      pan,
      addressLine1: input.addressLine1,
      addressLine2: input.addressLine2,
      city: input.city,
      stateCode: input.stateCode,
      pincode: input.pincode,
      registrations,
      ...(bank ? { salaryBank: bank } : {}),
    };
    const preview: FieldChange[] = [
      { field: 'code', before: null, after: input.code },
      ...diffFields({}, payload, ENTITY_FIELDS),
      sealedChange('pan', null, pan, maskPan)!,
      ...registrationChanges([], registrations),
      ...(input.salaryBank
        ? bankChanges(null, {
            ...input.salaryBank,
            accountLast4: (bank!['account'] as SealedValue).last4,
            accountBidx: (bank!['account'] as SealedValue).bidx,
          })
        : []),
    ];
    return record(s, {
      subject: 'entity',
      kind: 'create',
      targetId: null,
      label: input.legalName,
      payload,
      preview,
      effectiveOn: today,
      reason,
      legalEntityId: null,
    });
  }

  // The row is locked before it is read: what is read is what stays until this proposal is recorded.
  await lockTarget(s, 'entity', input.entityId);
  const entity = await s.get(legalEntitiesResource, input.entityId);
  if (!(await s.allows(legalEntitiesResource, p['core.entity.manage'], entity)))
    throw new AccessDeniedError();
  if (entity.closedOn) throw new ConflictError('errors.company.entityClosed');
  await assertNoOpenChange(s, 'entity', entity.id);

  if (input.kind === 'close') {
    if (input.closedOn > today) throw new ValidationError('errors.company.closeInFuture');
    await assertCanClose(s.tx, orgId, { kind: 'entity', id: entity.id }, input.closedOn);
    return record(s, {
      subject: 'entity',
      kind: 'close',
      targetId: entity.id,
      label: entity.legalName,
      payload: {},
      preview: [{ field: 'closedOn', before: null, after: input.closedOn }],
      effectiveOn: input.closedOn,
      reason,
      legalEntityId: entity.id,
    });
  }
  if (input.kind === 'delete') {
    await assertUnused(entityDependents(s.tx, orgId, entity.id));
    return record(s, {
      subject: 'entity',
      kind: 'delete',
      targetId: entity.id,
      label: entity.legalName,
      payload: {},
      preview: [{ field: 'removed', before: entity.legalName, after: null }],
      effectiveOn: today,
      reason,
      legalEntityId: entity.id,
    });
  }

  // A change: only what was given is in the payload; what was left out stays as it is.
  if (input.salaryBank) await requireBankManage(s, entity.id);
  const given = input as Record<string, unknown>;
  const payload: Record<string, unknown> = {};
  for (const field of ENTITY_FIELDS) {
    if (given[field] === undefined) continue;
    payload[field] = given[field] === '' ? null : given[field];
  }
  const preview: FieldChange[] = diffFields(
    entity as Record<string, unknown>,
    payload,
    ENTITY_FIELDS,
  );
  // A changed field is stored only when it differs; the rest is not touched.
  for (const field of Object.keys(payload)) {
    if (!preview.some((change) => change.field === field)) delete payload[field];
  }
  const cipher = getFieldCipher();
  if (input.pan) {
    // The PAN is compared by its blind index: the same PAN again is no change, and a different PAN
    // that ends the same is one, said plainly.
    const pan = await sealSensitive(cipher, { orgId, ...SEAL_PAN, value: input.pan });
    const change = sealedChange(
      'pan',
      { last4: entity.panLast4, bidx: entity.panBidx },
      pan,
      maskPan,
    );
    if (change) {
      payload['pan'] = pan;
      preview.push(change);
    }
  }
  const setup = await openSetup(s, entity.id);
  if (input.registrations?.length) {
    // Only the registrations that differ from the ones in force are proposed.
    const changed = input.registrations.filter(
      (reg) => registrationChanges(setup.registrations, [reg]).length > 0,
    );
    if (changed.length > 0) {
      payload['registrations'] = changed;
      preview.push(...registrationChanges(setup.registrations, changed));
    }
  }
  if (input.salaryBank) {
    const bank = await sealBank(orgId, input.salaryBank);
    const sealed = bank['account'] as SealedValue;
    const rows = bankChanges(setup.bank, {
      ...input.salaryBank,
      accountLast4: sealed.last4,
      accountBidx: sealed.bidx,
    });
    if (rows.length > 0) {
      payload['salaryBank'] = bank;
      preview.push(...rows);
    }
  }
  if (preview.length === 0) throw new ValidationError('errors.company.nothingChanged');
  return record(s, {
    subject: 'entity',
    kind: 'update',
    targetId: entity.id,
    label: (payload['legalName'] as string | undefined) ?? entity.legalName,
    payload,
    preview,
    effectiveOn: today,
    reason,
    legalEntityId: entity.id,
  });
}

const LOCATION_FIELDS = [
  'name',
  'placeKind',
  'addressLine1',
  'addressLine2',
  'city',
  'stateCode',
  'pincode',
] as const;

async function entityCodeOf(ex: Executor, orgId: string, id: string | null) {
  if (!id) return null;
  const [row] = await ex
    .select({ code: legalEntities.code, name: legalEntities.legalName })
    .from(legalEntities)
    .where(and(eq(legalEntities.orgId, orgId), eq(legalEntities.id, id)));
  return row ? `${row.code} · ${row.name}` : null;
}

/** Proposes a change to a location (see proposeEntityChange). Needs `core.location.manage`. */
export async function proposeLocationChange(s: ScopedSession, raw: LocationProposal) {
  const input = parseOrInvalid(() => locationProposalSchema.parse(raw));
  const orgId = s.actor.orgId;
  const today = await companyToday(s.tx, orgId);
  const reason = input.reason ?? null;
  const manage = p['core.location.manage'];

  const assertEntityOpen = async (entityId: string) => {
    await lockTarget(s, 'entity', entityId);
    const entity = await s.get(legalEntitiesResource, entityId);
    if (entity.closedOn || !entity.active) throw new ConflictError('errors.company.entityClosed');
  };

  if (input.kind === 'create') {
    if (!(await s.allows(locationsResource, manage, { orgId, legalEntityId: input.legalEntityId })))
      throw new AccessDeniedError();
    await assertEntityOpen(input.legalEntityId);
    await assertCodeFree(
      s,
      'location',
      input.code,
      s.tx
        .select({ id: locations.id })
        .from(locations)
        .where(and(eq(locations.orgId, orgId), eq(locations.code, input.code))),
    );
    const payload: Record<string, unknown> = {
      code: input.code,
      name: input.name,
      placeKind: input.placeKind,
      legalEntityId: input.legalEntityId,
      addressLine1: input.addressLine1,
      addressLine2: input.addressLine2,
      city: input.city,
      stateCode: input.stateCode,
      pincode: input.pincode,
    };
    return record(s, {
      subject: 'location',
      kind: 'create',
      targetId: null,
      label: input.name,
      payload,
      preview: [
        { field: 'code', before: null, after: input.code },
        {
          field: 'legalEntity',
          before: null,
          after: await entityCodeOf(s.tx, orgId, input.legalEntityId),
        },
        ...diffFields({}, payload, LOCATION_FIELDS),
      ],
      effectiveOn: today,
      reason,
      legalEntityId: input.legalEntityId,
    });
  }

  await lockTarget(s, 'location', input.locationId);
  const location = await s.get(locationsResource, input.locationId);
  if (!(await s.allows(locationsResource, manage, location))) throw new AccessDeniedError();
  if (location.closedOn) throw new ConflictError('errors.company.locationClosed');
  await assertNoOpenChange(s, 'location', location.id);

  if (input.kind === 'close') {
    if (input.closedOn > today) throw new ValidationError('errors.company.closeInFuture');
    await assertCanClose(s.tx, orgId, { kind: 'location', id: location.id }, input.closedOn);
    return record(s, {
      subject: 'location',
      kind: 'close',
      targetId: location.id,
      label: location.name,
      payload: {},
      preview: [{ field: 'closedOn', before: null, after: input.closedOn }],
      effectiveOn: input.closedOn,
      reason,
      legalEntityId: location.legalEntityId,
    });
  }
  if (input.kind === 'delete') {
    await assertUnused(locationDependents(s.tx, orgId, location.id));
    return record(s, {
      subject: 'location',
      kind: 'delete',
      targetId: location.id,
      label: location.name,
      payload: {},
      preview: [{ field: 'removed', before: location.name, after: null }],
      effectiveOn: today,
      reason,
      legalEntityId: location.legalEntityId,
    });
  }

  const given = input as Record<string, unknown>;
  const payload: Record<string, unknown> = {};
  for (const field of LOCATION_FIELDS) {
    if (given[field] !== undefined) payload[field] = given[field] === '' ? null : given[field];
  }
  const current = { ...location, placeKind: location.kind } as Record<string, unknown>;
  const preview = diffFields(current, payload, LOCATION_FIELDS);
  for (const field of Object.keys(payload)) {
    if (!preview.some((change) => change.field === field)) delete payload[field];
  }
  let legalEntityId = location.legalEntityId;
  if (input.legalEntityId && input.legalEntityId !== location.legalEntityId) {
    // Moving a place to another entity: the person must be allowed on the destination as well.
    if (
      !(await s.allows(locationsResource, manage, {
        ...location,
        legalEntityId: input.legalEntityId,
      }))
    )
      throw new AccessDeniedError();
    await assertEntityOpen(input.legalEntityId);
    await assertUnused(locationDependents(s.tx, orgId, location.id));
    payload['legalEntityId'] = input.legalEntityId;
    legalEntityId = input.legalEntityId;
    preview.push({
      field: 'legalEntity',
      before: await entityCodeOf(s.tx, orgId, location.legalEntityId),
      after: await entityCodeOf(s.tx, orgId, input.legalEntityId),
    });
  }
  if (preview.length === 0) throw new ValidationError('errors.company.nothingChanged');
  return record(s, {
    subject: 'location',
    kind: 'update',
    targetId: location.id,
    label: (payload['name'] as string | undefined) ?? location.name,
    payload,
    preview,
    effectiveOn: today,
    reason,
    legalEntityId,
  });
}

/**
 * Proposes a limit in an approval route ("leave of more than 5 days also goes to HR"), or taking
 * one away. A second user approves it; the approval writes a new version of the route. Needs
 * `approvals.workflow.manage`.
 */
export async function proposeLimit(s: ScopedSession, raw: LimitProposal) {
  const plan = await planLimit(s, raw);
  return record(s, {
    subject: 'workflow_limit',
    kind: 'set_limit',
    targetId: plan.workflowId,
    label: plan.label,
    payload: { slot: plan.slot.key, value: plan.value },
    preview: [{ field: 'limit', before: asText(plan.before), after: asText(plan.value) }],
    effectiveOn: await companyToday(s.tx, s.actor.orgId),
    reason: plan.reason,
    legalEntityId: null,
  });
}

// ── applying an approved change ──────────────────────────────────────────────────────────────────

type Payload = Record<string, unknown>;

const str = (value: unknown): string | null => (typeof value === 'string' ? value : null);

function sealedOf(value: unknown): SealedValue {
  return value as SealedValue;
}

async function writeRegistrations(
  tx: Executor,
  input: { orgId: string; entityId: string; list: unknown; from: string; by: string | null },
) {
  for (const reg of (Array.isArray(input.list) ? input.list : []) as Payload[]) {
    const kind = reg['kind'] as (typeof legalEntityRegistrations.$inferInsert)['kind'];
    const stateCode = str(reg['stateCode']);
    const sameKind = and(
      eq(legalEntityRegistrations.orgId, input.orgId),
      eq(legalEntityRegistrations.legalEntityId, input.entityId),
      eq(legalEntityRegistrations.kind, kind),
      stateCode
        ? eq(legalEntityRegistrations.stateCode, stateCode)
        : isNull(legalEntityRegistrations.stateCode),
      isNull(legalEntityRegistrations.effectiveTo),
    );
    const [open] = await tx.select().from(legalEntityRegistrations).where(sameKind);
    // The issuing office left out of a change stays as it was; given as null it is cleared.
    const authority =
      'authority' in reg ? str(reg['authority']) || null : (open?.authority ?? null);
    if (open && open.effectiveFrom >= input.from) {
      await tx
        .update(legalEntityRegistrations)
        .set({
          registrationNumber: String(reg['registrationNumber']),
          authority,
          updatedBy: input.by,
        })
        .where(eq(legalEntityRegistrations.id, open.id));
      continue;
    }
    if (open) {
      await tx
        .update(legalEntityRegistrations)
        .set({ effectiveTo: dayBefore(input.from), updatedBy: input.by })
        .where(eq(legalEntityRegistrations.id, open.id));
    }
    await tx.insert(legalEntityRegistrations).values({
      orgId: input.orgId,
      legalEntityId: input.entityId,
      kind,
      stateCode,
      registrationNumber: String(reg['registrationNumber']),
      authority,
      effectiveFrom: input.from,
      createdBy: input.by,
      updatedBy: input.by,
    });
  }
}

async function writeSalaryBank(
  tx: Executor,
  input: { orgId: string; entityId: string; bank: unknown; from: string; by: string | null },
) {
  if (!input.bank) return;
  const bank = input.bank as Payload;
  const sealed = sealedOf(bank['account']);
  const open = and(
    eq(legalEntityBankAccounts.orgId, input.orgId),
    eq(legalEntityBankAccounts.legalEntityId, input.entityId),
    eq(legalEntityBankAccounts.purpose, 'salary'),
    isNull(legalEntityBankAccounts.effectiveTo),
  );
  const [current] = await tx.select().from(legalEntityBankAccounts).where(open);
  const values = {
    bankName: String(bank['bankName']),
    branch: str(bank['branch']),
    ifsc: String(bank['ifsc']),
    accountName: String(bank['accountName']),
    accountNumberEnc: sealed.enc,
    accountNumberBidx: sealed.bidx,
    accountNumberLast4: sealed.last4,
  };
  if (current && current.effectiveFrom >= input.from) {
    await tx
      .update(legalEntityBankAccounts)
      .set({ ...values, updatedBy: input.by })
      .where(eq(legalEntityBankAccounts.id, current.id));
    return;
  }
  if (current) {
    await tx
      .update(legalEntityBankAccounts)
      .set({ effectiveTo: dayBefore(input.from), updatedBy: input.by })
      .where(eq(legalEntityBankAccounts.id, current.id));
  }
  await tx.insert(legalEntityBankAccounts).values({
    orgId: input.orgId,
    legalEntityId: input.entityId,
    purpose: 'salary',
    ...values,
    effectiveFrom: input.from,
    createdBy: input.by,
    updatedBy: input.by,
  });
}

function entityColumns(payload: Payload): Partial<typeof legalEntities.$inferInsert> {
  const out: Partial<typeof legalEntities.$inferInsert> = {};
  const has = (key: string) => key in payload;
  if (has('legalName')) out.legalName = String(payload['legalName']);
  if (has('tradeName')) out.tradeName = str(payload['tradeName']);
  if (has('cin')) out.cin = str(payload['cin']);
  if (has('addressLine1')) out.addressLine1 = String(payload['addressLine1']);
  if (has('addressLine2')) out.addressLine2 = str(payload['addressLine2']);
  if (has('city')) out.city = String(payload['city']);
  if (has('stateCode')) out.stateCode = String(payload['stateCode']);
  if (has('pincode')) out.pincode = String(payload['pincode']);
  // The pictures' storage keys, set only by `proposeBrandingChange`.
  if (has('logoFileKey')) out.logoFileKey = str(payload['logoFileKey']);
  if (has('letterheadFileKey')) out.letterheadFileKey = str(payload['letterheadFileKey']);
  if (has('pan')) {
    const pan = sealedOf(payload['pan']);
    out.panEnc = pan.enc;
    out.panBidx = pan.bidx;
    out.panLast4 = pan.last4;
  }
  return out;
}

/**
 * A new location, or a location moved, needs an entity that is open now: the row is locked so a
 * close approved at the same moment cannot slip in between.
 */
async function assertEntityOpenForPlace(tx: Executor, orgId: string, entityId: string) {
  const [entity] = await tx
    .select({ closedOn: legalEntities.closedOn, active: legalEntities.active })
    .from(legalEntities)
    .where(and(eq(legalEntities.orgId, orgId), eq(legalEntities.id, entityId)))
    .for('update');
  if (!entity) throw new NotFoundError();
  if (entity.closedOn || !entity.active) throw new ConflictError('errors.company.entityClosed');
}

/** Writes an approved change. Runs inside the approval decision's transaction. */
async function applyChange(
  trusted: ScopedSession,
  session: ScopedSession,
  changeId: string,
  approvalRequestId: string,
): Promise<void> {
  const tx = trusted.tx;
  const orgId = trusted.actor.orgId;
  const [change] = await tx
    .select()
    .from(companyChangeRequests)
    .where(and(eq(companyChangeRequests.orgId, orgId), eq(companyChangeRequests.id, changeId)))
    .for('update');
  if (!change) throw new NotFoundError();
  if (change.status !== 'pending') throw new ConflictError('errors.company.notPending');
  const payload = change.payload as Payload;
  const preview = previewOf(payload);
  const by = change.createdBy;
  const today = await companyToday(tx, orgId);
  const from = change.effectiveOn ?? today;

  // Decided first, with the second person's name: the database allows a change of `closed_on` only
  // under a change decided like this, and the sealed values are blanked at the same moment.
  await tx
    .update(companyChangeRequests)
    .set({
      status: 'approved',
      decidedAt: new Date(),
      decidedBy: session.actor.userId,
      // A setting's value holds nothing sealed and is its history: it stays on the request.
      payload: change.subject === 'setting' ? payload : {},
      // And it applies from the day it is approved, never back to the day it was asked: what joiners
      // in between were computed and paid stays as it was.
      ...(change.subject === 'setting' && from < today ? { effectiveOn: today } : {}),
    })
    .where(eq(companyChangeRequests.id, change.id));
  await tx.execute(sql`select set_config('solarhr.company_change', ${change.id}, true)`);

  let entityId: string | null = change.targetId;
  let entityType = 'core.legal_entity';
  let summary: Record<string, unknown> = {};

  if (change.subject === 'entity') {
    if (change.kind === 'create') {
      const code = String(payload['code']);
      const [taken] = await tx
        .select({ id: legalEntities.id })
        .from(legalEntities)
        .where(and(eq(legalEntities.orgId, orgId), eq(legalEntities.code, code)));
      if (taken) throw new ConflictError('errors.company.codeTaken');
      const [created] = await tx
        .insert(legalEntities)
        .values({
          orgId,
          code,
          legalName: String(payload['legalName']),
          ...entityColumns(payload),
          addressLine1: String(payload['addressLine1']),
          city: String(payload['city']),
          stateCode: String(payload['stateCode']),
          pincode: String(payload['pincode']),
          createdBy: by,
          updatedBy: by,
        })
        .returning({ id: legalEntities.id });
      entityId = created!.id;
      await writeRegistrations(tx, { orgId, entityId, list: payload['registrations'], from, by });
      await writeSalaryBank(tx, { orgId, entityId, bank: payload['salaryBank'], from, by });
    } else {
      const [entity] = await tx
        .select()
        .from(legalEntities)
        .where(and(eq(legalEntities.orgId, orgId), eq(legalEntities.id, change.targetId!)))
        .for('update');
      if (!entity) throw new NotFoundError();
      if (change.kind === 'update') {
        if (entity.closedOn) throw new ConflictError('errors.company.entityClosed');
        await tx
          .update(legalEntities)
          .set({ ...entityColumns(payload), updatedBy: by })
          .where(eq(legalEntities.id, entity.id));
        await writeRegistrations(tx, {
          orgId,
          entityId: entity.id,
          list: payload['registrations'],
          from,
          by,
        });
        await writeSalaryBank(tx, {
          orgId,
          entityId: entity.id,
          bank: payload['salaryBank'],
          from,
          by,
        });
      } else if (change.kind === 'close') {
        await assertCanClose(tx, orgId, { kind: 'entity', id: entity.id }, from);
        await tx
          .update(legalEntities)
          .set({ active: false, closedOn: from, updatedBy: by })
          .where(eq(legalEntities.id, entity.id));
      } else if (change.kind === 'delete') {
        await assertUnused(entityDependents(tx, orgId, entity.id));
        await tx
          .delete(legalEntityRegistrations)
          .where(eq(legalEntityRegistrations.legalEntityId, entity.id));
        await tx
          .delete(legalEntityBankAccounts)
          .where(eq(legalEntityBankAccounts.legalEntityId, entity.id));
        await tx.delete(legalEntities).where(eq(legalEntities.id, entity.id));
      }
    }
  } else if (change.subject === 'location') {
    entityType = 'core.location';
    if (change.kind === 'create') {
      const code = String(payload['code']);
      const [taken] = await tx
        .select({ id: locations.id })
        .from(locations)
        .where(and(eq(locations.orgId, orgId), eq(locations.code, code)));
      if (taken) throw new ConflictError('errors.company.codeTaken');
      await assertEntityOpenForPlace(tx, orgId, String(payload['legalEntityId']));
      const [created] = await tx
        .insert(locations)
        .values({
          orgId,
          code,
          name: String(payload['name']),
          kind: payload['placeKind'] as (typeof locations.$inferInsert)['kind'],
          legalEntityId: String(payload['legalEntityId']),
          addressLine1: str(payload['addressLine1']),
          addressLine2: str(payload['addressLine2']),
          city: String(payload['city']),
          stateCode: String(payload['stateCode']),
          pincode: str(payload['pincode']),
          createdBy: by,
          updatedBy: by,
        })
        .returning({ id: locations.id });
      entityId = created!.id;
    } else {
      const [location] = await tx
        .select()
        .from(locations)
        .where(and(eq(locations.orgId, orgId), eq(locations.id, change.targetId!)))
        .for('update');
      if (!location) throw new NotFoundError();
      if (change.kind === 'update') {
        if (location.closedOn) throw new ConflictError('errors.company.locationClosed');
        const patch: Partial<typeof locations.$inferInsert> = {};
        const has = (key: string) => key in payload;
        if (has('name')) patch.name = String(payload['name']);
        if (has('placeKind'))
          patch.kind = payload['placeKind'] as (typeof locations.$inferInsert)['kind'];
        if (has('addressLine1')) patch.addressLine1 = str(payload['addressLine1']);
        if (has('addressLine2')) patch.addressLine2 = str(payload['addressLine2']);
        if (has('city')) patch.city = String(payload['city']);
        if (has('stateCode')) patch.stateCode = String(payload['stateCode']);
        if (has('pincode')) patch.pincode = str(payload['pincode']);
        if (has('legalEntityId') && payload['legalEntityId'] !== location.legalEntityId) {
          await assertEntityOpenForPlace(tx, orgId, String(payload['legalEntityId']));
          await assertUnused(locationDependents(tx, orgId, location.id));
          patch.legalEntityId = String(payload['legalEntityId']);
        }
        await tx
          .update(locations)
          .set({ ...patch, updatedBy: by })
          .where(eq(locations.id, location.id));
      } else if (change.kind === 'close') {
        await assertCanClose(tx, orgId, { kind: 'location', id: location.id }, from);
        await tx
          .update(locations)
          .set({ active: false, closedOn: from, updatedBy: by })
          .where(eq(locations.id, location.id));
      } else if (change.kind === 'delete') {
        await assertUnused(locationDependents(tx, orgId, location.id));
        await tx.delete(locations).where(eq(locations.id, location.id));
      }
    }
  } else if (change.subject === 'workflow_limit') {
    entityType = 'approvals.workflow';
    const slot = findLimitSlot(payload['slot']);
    const value = payload['value'] === null ? null : Number(payload['value']);
    const written = await applyLimit(trusted, tx, { slot: slot.key, value, by });
    entityId = written.workflowId;
    summary = { slot: slot.key, version: written.version };
  } else if (change.subject === 'setting') {
    // Nothing to write: the approved request is the setting's history.
    entityType = 'core.org';
    entityId = orgId;
    summary = {
      ...(payload['overtimeRules']
        ? (payload['overtimeRules'] as Record<string, unknown>)
        : { overtimeDefaultClass: payload['overtimeDefaultClass'] }),
      from: from < today ? today : from,
    };
  } else if (change.subject === 'document_type') {
    entityType = 'documents.document_type';
    const written = await applyDocumentTypeChange(trusted, change, payload);
    entityId = written.targetId ?? change.targetId;
    summary = written.summary;
  } else {
    throw new ValidationError('errors.company.invalid');
  }

  // A new record is named on its request once it exists; a change to something that was there keeps
  // its target (the record, or for a limit the route version it replaced).
  if (change.targetId === null && entityId !== null) {
    await tx
      .update(companyChangeRequests)
      .set({ targetId: entityId })
      .where(eq(companyChangeRequests.id, change.id));
  }
  // The audit entry says what changed, field by field, before and after: identifiers as the last
  // four only, never the sealed values.
  await session.audit({
    action: `company.${change.subject}.${change.kind}`,
    entityType,
    entityId: entityId ?? change.id,
    after: { ...summary, changes: preview },
    metadata: { changeId: change.id, requestId: approvalRequestId },
  });
}

async function setStatus(
  trusted: ScopedSession,
  changeId: string,
  status: 'rejected' | 'withdrawn',
) {
  await trusted.tx
    .update(companyChangeRequests)
    .set({ status, decidedAt: new Date(), payload: {} })
    .where(
      and(
        eq(companyChangeRequests.orgId, trusted.actor.orgId),
        eq(companyChangeRequests.id, changeId),
      ),
    );
}

defineApprovalEntity({
  entityType: COMPANY_APPROVAL_ENTITY,
  subject: 'none',
  noSubjectReason: 'A change to the company set-up is about no one person.',
  // Only people who manage the set-up (in the entity's scope) read these requests by right; the maker,
  // the approvers and their delegates read their own.
  readPermission: p['core.entity.manage'],
  onApproved: ({ session, trusted, request }) =>
    applyChange(trusted, session, request.entityId, request.id),
  onRejected: async ({ trusted, request, comment }) => {
    // The second person says why, so the first can propose it again with that in mind.
    if (!comment || comment.trim().length === 0)
      throw new ValidationError('errors.company.rejectNeedsReason');
    await setStatus(trusted, request.entityId, 'rejected');
  },
  // Nothing waits "sent back": the second person rejects with a reason and it is proposed again.
  onSentBack: async () => {
    throw new ValidationError('errors.company.noSendBack');
  },
  onWithdrawn: ({ trusted, request }) => setStatus(trusted, request.entityId, 'withdrawn'),
});
