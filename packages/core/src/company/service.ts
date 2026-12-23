import { and, asc, desc, eq, gte, inArray, isNull, lte, or, sql } from '@solarhr/db/orm';
import {
  approvalRequests,
  companyChangeRequests,
  legalEntities,
  legalEntityBankAccounts,
  legalEntityRegistrations,
  locations,
  orgs,
  roleAssignments,
  roles,
  type Executor,
} from '@solarhr/db';
import { businessDate, hasPermission } from '../access/actor';
import { corePermissions as p } from '../access/permissions';
import { defineResource, type ScopedSession } from '../access/scope';
import { defineApprovalEntity } from '../approvals/registry';
import { submitForApproval } from '../approvals/engine';
import { findActiveWorkflow, getWorkflowSteps } from '../approvals/workflows';
import {
  getFieldCipher,
  maskSensitive,
  sealSensitive,
  type SealedValue,
} from '../crypto/sensitive';
import { AccessDeniedError, ConflictError, NotFoundError, ValidationError } from '../errors';
import { legalEntitiesResource, locationsResource } from '../resources';
import { applyLimit, findLimitSlot, planLimit, type LimitProposal } from './limits';
import {
  entityProposalSchema,
  locationProposalSchema,
  type EntityProposal,
  type LocationProposal,
} from './schema';

/*
 * Company set-up: legal entities and locations (Settings › Company).
 *
 * Every change is a request: it is recorded with its identifiers already sealed, goes through the
 * approval engine (the person who proposes cannot approve) and only an approval writes the entity
 * or the location. An entity or a location that anything uses is closed with an end date, never
 * deleted; what uses it is found from the database's own columns, so a table a later module adds
 * is counted without anyone remembering to list it here.
 */

export const COMPANY_APPROVAL_ENTITY = 'core.company_change';

export type CompanyChangeRow = typeof companyChangeRequests.$inferSelect;

export const companyChangesResource = defineResource({
  type: 'core.company_change',
  table: companyChangeRequests,
  permissions: {
    read: p['core.entity.read'],
    create: p['core.entity.manage'],
    update: p['core.entity.manage'],
    delete: p['core.entity.manage'],
  },
  scope: { entity: companyChangeRequests.legalEntityId },
  orgWideRead: true,
});

const SEAL_PAN = { kind: 'pan', purpose: 'legal_entities.pan' } as const;
const SEAL_BANK = {
  kind: 'bank_account',
  purpose: 'legal_entity_bank_accounts.account_number',
} as const;

/** The day today in the organisation's own time zone. */
export async function companyToday(ex: Executor, orgId: string): Promise<string> {
  const [org] = await ex.select({ timezone: orgs.timezone }).from(orgs).where(eq(orgs.id, orgId));
  return businessDate(org?.timezone ?? 'Asia/Kolkata');
}

function dayBefore(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

// ── closed entities and locations ────────────────────────────────────────────────────────────────

/**
 * Refuses a new record on a legal entity that was closed before `date` (its `closed_on` is the last
 * day it is in use). The server does this whatever a picker shows. A module passes its own error
 * code so the message reads in its own words.
 */
export async function assertEntityOpenOn(
  ex: Executor,
  orgId: string,
  entityId: string | null | undefined,
  date: string,
  code = 'errors.company.entityClosedOn',
): Promise<void> {
  if (!entityId) return;
  const [entity] = await ex
    .select({ closedOn: legalEntities.closedOn })
    .from(legalEntities)
    .where(and(eq(legalEntities.orgId, orgId), eq(legalEntities.id, entityId)));
  if (entity?.closedOn && entity.closedOn < date) throw new ValidationError(code);
}

/** The same for a location. */
export async function assertLocationOpenOn(
  ex: Executor,
  orgId: string,
  locationId: string | null | undefined,
  date: string,
  code = 'errors.company.locationClosedOn',
): Promise<void> {
  if (!locationId) return;
  const [location] = await ex
    .select({ closedOn: locations.closedOn })
    .from(locations)
    .where(and(eq(locations.orgId, orgId), eq(locations.id, locationId)));
  if (location?.closedOn && location.closedOn < date) throw new ValidationError(code);
}

// ── what uses an entity or a location ────────────────────────────────────────────────────────────

export interface DependentCount {
  /** Database table that holds the records. */
  table: string;
  count: number;
}

/** Tables that belong to the entity itself or only record requests about it: they never count as use. */
const NOT_USE = new Set([
  'legal_entity_registrations',
  'legal_entity_bank_accounts',
  'company_change_requests',
  'approval_requests',
]);

/**
 * Counts, per table, the records that point at an entity (`legal_entity_id`) or a location
 * (`location_id`) of this organisation. Found from the column name so new modules are included.
 */
async function referencing(
  ex: Executor,
  column: 'legal_entity_id' | 'location_id',
  orgId: string,
  id: string,
): Promise<DependentCount[]> {
  const found = await ex.execute<{ table_name: string }>(
    sql`select distinct c.table_name from information_schema.columns c
        join information_schema.tables t
          on t.table_schema = c.table_schema and t.table_name = c.table_name and t.table_type = 'BASE TABLE'
        where c.table_schema = 'public' and c.column_name = ${column}
          and exists (select 1 from information_schema.columns o
                      where o.table_schema = c.table_schema and o.table_name = c.table_name
                        and o.column_name = 'org_id')
        order by c.table_name`,
  );
  const names = found.rows.map((r) => r.table_name).filter((name) => !NOT_USE.has(name));
  if (names.length === 0) return [];
  const parts = names.map(
    (name) =>
      sql`select ${name}::text as table_name, count(*)::int as n from ${sql.identifier(name)}
          where org_id = ${orgId} and ${sql.identifier(column)} = ${id}`,
  );
  const result = await ex.execute<{ table_name: string; n: number }>(
    sql.join(parts, sql` union all `),
  );
  return result.rows
    .filter((row) => Number(row.n) > 0)
    .map((row) => ({ table: row.table_name, count: Number(row.n) }));
}

export const entityDependents = (ex: Executor, orgId: string, entityId: string) =>
  referencing(ex, 'legal_entity_id', orgId, entityId);

export const locationDependents = (ex: Executor, orgId: string, locationId: string) =>
  referencing(ex, 'location_id', orgId, locationId);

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
    panMasked: row.panLast4 ? maskSensitive('pan', row.panLast4) : null,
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
  registrations: (typeof legalEntityRegistrations.$inferSelect)[];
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

/** One entity with what is set up for it and what already uses it. Needs `core.entity.read`. */
export async function getEntityOverview(s: ScopedSession, id: string): Promise<EntityOverview> {
  const entity = await s.get(legalEntitiesResource, id);
  const orgId = s.actor.orgId;
  const registrations = await s.tx
    .select()
    .from(legalEntityRegistrations)
    .where(
      and(
        eq(legalEntityRegistrations.orgId, orgId),
        eq(legalEntityRegistrations.legalEntityId, id),
      ),
    )
    .orderBy(asc(legalEntityRegistrations.kind), desc(legalEntityRegistrations.effectiveFrom));
  const canSeeBank = hasPermission(s.actor, p['core.bank_account.read']);
  const banks = canSeeBank
    ? await s.tx
        .select()
        .from(legalEntityBankAccounts)
        .where(
          and(
            eq(legalEntityBankAccounts.orgId, orgId),
            eq(legalEntityBankAccounts.legalEntityId, id),
          ),
        )
        .orderBy(desc(legalEntityBankAccounts.effectiveFrom))
    : [];
  const places = await s.tx
    .select({
      id: locations.id,
      code: locations.code,
      name: locations.name,
      active: locations.active,
    })
    .from(locations)
    .where(and(eq(locations.orgId, orgId), eq(locations.legalEntityId, id)))
    .orderBy(asc(locations.code));
  const dependents = await entityDependents(s.tx, orgId, id);
  const formats = await s.tx.execute<{ own: number; org_wide: number }>(
    sql`select count(*) filter (where legal_entity_id = ${id})::int as own,
               count(*) filter (where legal_entity_id is null)::int as org_wide
        from sequence_formats where org_id = ${orgId}`,
  );
  return {
    today: await companyToday(s.tx, orgId),
    entity: entityView(entity),
    registrations,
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
    locations: places,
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

/**
 * Whether anyone other than the signed-in person could approve a company set-up change today: a
 * holder of the role of a step of the route, or of its fallback role. When nobody could, the
 * screens say that a second person with the right role is needed, rather than leave a proposal
 * waiting without explanation.
 */
export async function companyApprovers(s: ScopedSession): Promise<{
  otherApprovers: number;
  roleKeys: string[];
}> {
  if (
    !hasPermission(s.actor, p['core.entity.manage']) &&
    !hasPermission(s.actor, p['core.location.manage'])
  )
    throw new AccessDeniedError();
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
    .where(
      and(
        eq(roleAssignments.orgId, s.actor.orgId),
        inArray(roles.key, roleKeys),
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
  /** What the change is about, from the proposed values that are not identifiers (never a PAN or a number). */
  details: Record<string, string>;
}

const SAFE_DETAILS = [
  'code',
  'legalName',
  'name',
  'placeKind',
  'city',
  'stateCode',
  'pincode',
  'slot',
  'value',
] as const;

/** The proposed values a reader may see: names, places and a limit; never an identifier. */
function detailsOf(row: CompanyChangeRow): Record<string, string> {
  const payload = (row.payload ?? {}) as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const key of SAFE_DETAILS) {
    const value = payload[key];
    if (typeof value === 'string' || typeof value === 'number') out[key] = String(value);
  }
  if (row.effectiveOn && row.kind === 'close') out['closedOn'] = row.effectiveOn;
  return out;
}

async function withApprovalIds(
  s: ScopedSession,
  rows: CompanyChangeRow[],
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
    details: detailsOf(row),
  }));
}

/** Change requests, newest first (the payload with its sealed identifiers is never returned). */
export async function listCompanyChanges(
  s: ScopedSession,
  options: { subject?: CompanyChangeRow['subject']; status?: CompanyChangeRow['status'][] } = {},
): Promise<CompanyChangeView[]> {
  // Proposals are for the people who may propose; reading the entity list is open to all staff.
  if (
    !hasPermission(s.actor, p['core.entity.manage']) &&
    !hasPermission(s.actor, p['core.location.manage'])
  )
    throw new AccessDeniedError();
  const rows = await s.list(companyChangesResource, {
    where: and(
      options.subject ? eq(companyChangeRequests.subject, options.subject) : undefined,
      options.status?.length ? inArray(companyChangeRequests.status, options.status) : undefined,
    ),
    orderBy: [desc(companyChangeRequests.createdAt)],
  });
  return withApprovalIds(s, rows);
}

async function assertNoOpenChange(
  s: ScopedSession,
  subject: CompanyChangeRow['subject'],
  targetId: string,
) {
  const [open] = await s.tx
    .select({ id: companyChangeRequests.id })
    .from(companyChangeRequests)
    .where(
      and(
        eq(companyChangeRequests.orgId, s.actor.orgId),
        eq(companyChangeRequests.subject, subject),
        eq(companyChangeRequests.targetId, targetId),
        inArray(companyChangeRequests.status, ['pending', 'sent_back']),
      ),
    );
  if (open) throw new ConflictError('errors.company.changePending');
}

async function assertCodeFree(
  s: ScopedSession,
  subject: 'entity' | 'location',
  code: string,
): Promise<void> {
  const orgId = s.actor.orgId;
  const [taken] =
    subject === 'entity'
      ? await s.tx
          .select({ id: legalEntities.id })
          .from(legalEntities)
          .where(and(eq(legalEntities.orgId, orgId), eq(legalEntities.code, code)))
      : await s.tx
          .select({ id: locations.id })
          .from(locations)
          .where(and(eq(locations.orgId, orgId), eq(locations.code, code)));
  if (taken) throw new ConflictError('errors.company.codeTaken');
  const [waiting] = await s.tx
    .select({ id: companyChangeRequests.id })
    .from(companyChangeRequests)
    .where(
      and(
        eq(companyChangeRequests.orgId, orgId),
        eq(companyChangeRequests.subject, subject),
        eq(companyChangeRequests.kind, 'create'),
        inArray(companyChangeRequests.status, ['pending', 'sent_back']),
        sql`${companyChangeRequests.payload}->>'code' = ${code}`,
      ),
    );
  if (waiting) throw new ConflictError('errors.company.codeTaken');
}

/** Fields of a proposal that are not values of the record itself (the PAN and bank are sealed separately). */
const NOT_PAYLOAD = new Set(['kind', 'entityId', 'locationId', 'reason', 'pan', 'salaryBank']);

const SUBJECT_WORDS: Record<CompanyChangeRow['subject'], string> = {
  entity: 'legal entity',
  location: 'location',
  workflow_limit: 'approval route',
};

const VERB: Record<CompanyChangeRow['kind'], string> = {
  create: 'Add',
  update: 'Change',
  close: 'Close',
  delete: 'Remove',
  set_limit: 'Set limit on',
};

async function record(
  s: ScopedSession,
  values: {
    subject: CompanyChangeRow['subject'];
    kind: CompanyChangeRow['kind'];
    targetId: string | null;
    label: string;
    payload: Record<string, unknown>;
    effectiveOn: string | null;
    reason: string | null;
    legalEntityId: string | null;
  },
) {
  const [row] = await s.tx
    .insert(companyChangeRequests)
    .values({
      orgId: s.actor.orgId,
      ...values,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .returning();
  const request = row!;
  await s.audit({
    action: 'company.change.propose',
    entityType: COMPANY_APPROVAL_ENTITY,
    entityId: request.id,
    after: {
      subject: values.subject,
      kind: values.kind,
      targetId: values.targetId,
      label: values.label,
    },
  });
  const approval = await submitForApproval(s, {
    entityType: COMPANY_APPROVAL_ENTITY,
    entityId: request.id,
    makerId: s.actor.userId!,
    title: `${VERB[values.kind]} ${SUBJECT_WORDS[values.subject]}: ${values.label}`.slice(0, 200),
    facts: {
      subject: values.subject,
      kind: values.kind,
      ...(values.legalEntityId ? { legalEntityId: values.legalEntityId } : {}),
    },
  });
  return { request, approvalRequestId: approval.id };
}

function parseOrInvalid<T>(parse: () => T): T {
  try {
    return parse();
  } catch {
    throw new ValidationError('errors.company.invalid');
  }
}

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

/**
 * Proposes a change to a legal entity: add, change, close (with the last day of use) or remove one
 * nothing uses. Needs `core.entity.manage`; an entity-scoped holder cannot add a new entity.
 * Returns the request and its approval request id; nothing is written until a second user approves.
 */
export async function proposeEntityChange(s: ScopedSession, raw: EntityProposal) {
  const input = parseOrInvalid(() => entityProposalSchema.parse(raw));
  const orgId = s.actor.orgId;
  const today = await companyToday(s.tx, orgId);
  const reason = input.reason ?? null;

  if (input.kind === 'create') {
    if (!(await s.allows(legalEntitiesResource, p['core.entity.manage'], { orgId })))
      throw new AccessDeniedError();
    await assertCodeFree(s, 'entity', input.code);
    const cipher = getFieldCipher();
    const payload: Record<string, unknown> = {
      code: input.code,
      legalName: input.legalName,
      tradeName: input.tradeName,
      cin: input.cin,
      pan: await sealSensitive(cipher, { orgId, ...SEAL_PAN, value: input.pan }),
      addressLine1: input.addressLine1,
      addressLine2: input.addressLine2,
      city: input.city,
      stateCode: input.stateCode,
      pincode: input.pincode,
      registrations: input.registrations ?? [],
      ...(input.salaryBank ? { salaryBank: await sealBank(orgId, input.salaryBank) } : {}),
    };
    return record(s, {
      subject: 'entity',
      kind: 'create',
      targetId: null,
      label: input.legalName,
      payload,
      effectiveOn: today,
      reason,
      legalEntityId: null,
    });
  }

  const entity = await s.get(legalEntitiesResource, input.entityId);
  if (!(await s.allows(legalEntitiesResource, p['core.entity.manage'], entity)))
    throw new AccessDeniedError();
  if (entity.closedOn) throw new ConflictError('errors.company.entityClosed');
  await assertNoOpenChange(s, 'entity', entity.id);

  if (input.kind === 'close') {
    if (input.closedOn > today) throw new ValidationError('errors.company.closeInFuture');
    await assertCanCloseEntity(s.tx, orgId, entity.id);
    return record(s, {
      subject: 'entity',
      kind: 'close',
      targetId: entity.id,
      label: entity.legalName,
      payload: {},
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
      effectiveOn: today,
      reason,
      legalEntityId: entity.id,
    });
  }

  const cipher = getFieldCipher();
  const { pan, salaryBank } = input;
  const payload: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (value !== undefined && !NOT_PAYLOAD.has(key)) payload[key] = value;
  }
  if (pan) payload['pan'] = await sealSensitive(cipher, { orgId, ...SEAL_PAN, value: pan });
  if (salaryBank) payload['salaryBank'] = await sealBank(orgId, salaryBank);
  if (Object.keys(payload).length === 0) throw new ValidationError('errors.company.nothingChanged');
  return record(s, {
    subject: 'entity',
    kind: 'update',
    targetId: entity.id,
    label: input.legalName ?? entity.legalName,
    payload,
    effectiveOn: today,
    reason,
    legalEntityId: entity.id,
  });
}

async function assertUnused(pending: Promise<DependentCount[]>) {
  if ((await pending).length > 0) throw new ConflictError('errors.company.inUse');
}

async function assertCanCloseEntity(ex: Executor, orgId: string, entityId: string) {
  const [open] = await ex
    .select({ id: locations.id })
    .from(locations)
    .where(
      and(
        eq(locations.orgId, orgId),
        eq(locations.legalEntityId, entityId),
        eq(locations.active, true),
      ),
    )
    .limit(1);
  if (open) throw new ConflictError('errors.company.entityHasOpenLocations');
}

/** Proposes a change to a location (see proposeEntityChange). Needs `core.location.manage`. */
export async function proposeLocationChange(s: ScopedSession, raw: LocationProposal) {
  const input = parseOrInvalid(() => locationProposalSchema.parse(raw));
  const orgId = s.actor.orgId;
  const today = await companyToday(s.tx, orgId);
  const reason = input.reason ?? null;
  const manage = p['core.location.manage'];

  const assertEntityOpen = async (entityId: string) => {
    const entity = await s.get(legalEntitiesResource, entityId);
    if (entity.closedOn || !entity.active) throw new ConflictError('errors.company.entityClosed');
  };

  if (input.kind === 'create') {
    if (!(await s.allows(locationsResource, manage, { orgId, legalEntityId: input.legalEntityId })))
      throw new AccessDeniedError();
    await assertEntityOpen(input.legalEntityId);
    await assertCodeFree(s, 'location', input.code);
    return record(s, {
      subject: 'location',
      kind: 'create',
      targetId: null,
      label: input.name,
      payload: {
        code: input.code,
        name: input.name,
        placeKind: input.placeKind,
        legalEntityId: input.legalEntityId,
        addressLine1: input.addressLine1,
        addressLine2: input.addressLine2,
        city: input.city,
        stateCode: input.stateCode,
        pincode: input.pincode,
      },
      effectiveOn: today,
      reason,
      legalEntityId: input.legalEntityId,
    });
  }

  const location = await s.get(locationsResource, input.locationId);
  if (!(await s.allows(locationsResource, manage, location))) throw new AccessDeniedError();
  if (location.closedOn) throw new ConflictError('errors.company.locationClosed');
  await assertNoOpenChange(s, 'location', location.id);

  if (input.kind === 'close') {
    if (input.closedOn > today) throw new ValidationError('errors.company.closeInFuture');
    return record(s, {
      subject: 'location',
      kind: 'close',
      targetId: location.id,
      label: location.name,
      payload: {},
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
      effectiveOn: today,
      reason,
      legalEntityId: location.legalEntityId,
    });
  }

  const payload: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (value !== undefined && !NOT_PAYLOAD.has(key)) payload[key] = value;
  }
  if (Object.keys(payload).length === 0) throw new ValidationError('errors.company.nothingChanged');
  if (input.legalEntityId && input.legalEntityId !== location.legalEntityId) {
    await assertEntityOpen(input.legalEntityId);
    await assertUnused(locationDependents(s.tx, orgId, location.id));
  }
  return record(s, {
    subject: 'location',
    kind: 'update',
    targetId: location.id,
    label: input.name ?? location.name,
    payload,
    effectiveOn: today,
    reason,
    legalEntityId: input.legalEntityId ?? location.legalEntityId,
  });
}

/**
 * Proposes a limit in an approval route ("leave of more than 5 days also goes to HR"). A second user
 * approves it; the approval writes a new version of the route. Needs `approvals.workflow.manage`.
 */
export async function proposeLimit(s: ScopedSession, raw: LimitProposal) {
  const plan = await planLimit(s, raw);
  return record(s, {
    subject: 'workflow_limit',
    kind: 'set_limit',
    targetId: plan.workflowId,
    label: plan.label,
    payload: { slot: plan.slot.key, value: plan.value },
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
  input: {
    orgId: string;
    entityId: string;
    list: unknown;
    from: string;
    by: string | null;
  },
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
    if (open && open.effectiveFrom >= input.from) {
      await tx
        .update(legalEntityRegistrations)
        .set({
          registrationNumber: String(reg['registrationNumber']),
          authority: str(reg['authority']),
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
      authority: str(reg['authority']),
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
  if (has('pan')) {
    const pan = sealedOf(payload['pan']);
    out.panEnc = pan.enc;
    out.panBidx = pan.bidx;
    out.panLast4 = pan.last4;
  }
  return out;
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
  if (change.status !== 'pending' && change.status !== 'sent_back')
    throw new ConflictError('errors.company.notPending');
  const payload = change.payload as Payload;
  const by = change.createdBy;
  const today = await companyToday(tx, orgId);
  const from = change.effectiveOn ?? today;
  let entityId: string | null = change.targetId;
  let entityType = 'core.legal_entity';
  let summary: Record<string, unknown> = {};

  if (change.subject === 'entity') {
    if (change.kind === 'create') {
      await assertCodeFreeInTx(tx, orgId, 'entity', String(payload['code']));
      const [created] = await tx
        .insert(legalEntities)
        .values({
          orgId,
          code: String(payload['code']),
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
      summary = { code: payload['code'], legalName: payload['legalName'] };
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
        summary = {
          changed: Object.keys(payload).filter((k) => k !== 'pan' && k !== 'salaryBank'),
        };
      } else if (change.kind === 'close') {
        await assertCanCloseEntity(tx, orgId, entity.id);
        await tx
          .update(legalEntities)
          .set({ active: false, closedOn: from, updatedBy: by })
          .where(eq(legalEntities.id, entity.id));
        summary = { closedOn: from };
      } else if (change.kind === 'delete') {
        await assertUnused(entityDependents(tx, orgId, entity.id));
        await tx
          .delete(legalEntityRegistrations)
          .where(eq(legalEntityRegistrations.legalEntityId, entity.id));
        await tx
          .delete(legalEntityBankAccounts)
          .where(eq(legalEntityBankAccounts.legalEntityId, entity.id));
        await tx.delete(legalEntities).where(eq(legalEntities.id, entity.id));
        summary = { removed: true };
      }
    }
  } else if (change.subject === 'location') {
    entityType = 'core.location';
    if (change.kind === 'create') {
      await assertCodeFreeInTx(tx, orgId, 'location', String(payload['code']));
      const [created] = await tx
        .insert(locations)
        .values({
          orgId,
          code: String(payload['code']),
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
      summary = { code: payload['code'], name: payload['name'], stateCode: payload['stateCode'] };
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
          await assertUnused(locationDependents(tx, orgId, location.id));
          patch.legalEntityId = String(payload['legalEntityId']);
        }
        await tx
          .update(locations)
          .set({ ...patch, updatedBy: by })
          .where(eq(locations.id, location.id));
        summary = { changed: Object.keys(payload) };
      } else if (change.kind === 'close') {
        await tx
          .update(locations)
          .set({ active: false, closedOn: from, updatedBy: by })
          .where(eq(locations.id, location.id));
        summary = { closedOn: from };
      } else if (change.kind === 'delete') {
        await assertUnused(locationDependents(tx, orgId, location.id));
        await tx.delete(locations).where(eq(locations.id, location.id));
        summary = { removed: true };
      }
    }
  } else if (change.subject === 'workflow_limit') {
    entityType = 'approvals.workflow';
    const slot = findLimitSlot(payload['slot']);
    const written = await applyLimit(trusted, tx, {
      slot: slot.key,
      value: Number(payload['value']),
      by,
    });
    entityId = written.workflowId;
    summary = { slot: slot.key, value: payload['value'], version: written.version };
  } else {
    throw new ValidationError('errors.company.invalid');
  }

  await tx
    .update(companyChangeRequests)
    // The sealed values served their purpose: the request keeps its name, kind and date for the record.
    .set({ status: 'approved', decidedAt: new Date(), targetId: entityId, payload: {} })
    .where(eq(companyChangeRequests.id, change.id));
  // No identifier of any kind is written to the audit entry: names, codes and dates only.
  await session.audit({
    action: `company.${change.subject}.${change.kind}`,
    entityType,
    entityId: entityId ?? change.id,
    after: summary,
    metadata: { changeId: change.id, requestId: approvalRequestId },
  });
}

async function assertCodeFreeInTx(
  tx: Executor,
  orgId: string,
  subject: 'entity' | 'location',
  code: string,
) {
  const [taken] =
    subject === 'entity'
      ? await tx
          .select({ id: legalEntities.id })
          .from(legalEntities)
          .where(and(eq(legalEntities.orgId, orgId), eq(legalEntities.code, code)))
      : await tx
          .select({ id: locations.id })
          .from(locations)
          .where(and(eq(locations.orgId, orgId), eq(locations.code, code)));
  if (taken) throw new ConflictError('errors.company.codeTaken');
}

async function setStatus(
  trusted: ScopedSession,
  changeId: string,
  status: 'rejected' | 'sent_back' | 'withdrawn',
) {
  await trusted.tx
    .update(companyChangeRequests)
    .set({
      status,
      decidedAt: status === 'sent_back' ? null : new Date(),
      // A decided or withdrawn request keeps no sealed values; a request sent back keeps them to be amended.
      ...(status === 'sent_back' ? {} : { payload: {} }),
    })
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
  readPermission: p['core.entity.read'],
  onApproved: ({ session, trusted, request }) =>
    applyChange(trusted, session, request.entityId, request.id),
  onRejected: ({ trusted, request }) => setStatus(trusted, request.entityId, 'rejected'),
  onSentBack: ({ trusted, request }) => setStatus(trusted, request.entityId, 'sent_back'),
  onWithdrawn: ({ trusted, request }) => setStatus(trusted, request.entityId, 'withdrawn'),
});
