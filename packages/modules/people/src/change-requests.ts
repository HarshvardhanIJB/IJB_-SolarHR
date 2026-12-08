import { z } from 'zod';
import { and, asc, desc, eq, inArray, sql } from '@solarhr/db/orm';
import {
  approvalRequests,
  documentUploadIntents,
  educationRecords,
  emergencyContacts,
  familyMembers,
  nominees,
  orgs,
  people,
  personAddresses,
  personBankAccounts,
  personChangeRequests,
  personDetails,
  personIdentifiers,
  priorExperiences,
  users,
} from '@solarhr/db';
import {
  AccessDeniedError,
  businessDate,
  ConflictError,
  defineApprovalEntity,
  defineResource,
  getFieldCipher,
  hasPermission,
  maskSensitive,
  NotFoundError,
  ScopedSession,
  submitForApproval,
  systemActor,
  ValidationError,
  withdrawRequest,
  type Actor,
  type ApprovalOutcomeContext,
  type Grant,
} from '@solarhr/core';
import {
  completeUpload,
  listDocuments,
  requestDownload,
  requestUpload,
  type DocumentDeps,
} from '@solarhr/core/documents';
import { recordPersonConsent } from './documents';
import { removeListRow, saveListRow, saveNomination, setAddress, updateDetails } from './profile';
import {
  BANK_CHANGE,
  IDENTIFIER_CHANGE,
  PERSON_AUDIT,
  peoplePermissions as p,
} from './permissions';
import { identifierKinds, proposeBankAccount, proposeIdentifier } from './sealed';
import { today } from './scope';
import { SECTION_NAMES, settleChangeRequest } from './settle';
import { loadSummaries } from './summary';
import {
  addressInput,
  assertNomineeShares,
  detailsInput,
  educationInput,
  emergencyInput,
  experienceInput,
  familyInput,
  nominationInput,
  parseInput,
} from './validation';

/*
 * Profile change requests (PPL-06). A person asks for a change to their own record; HR sees before
 * and after and decides; an approval applies it through the same services HR uses. Identifier and
 * bank changes are WP-12's own pending rows and approvals: the request only points at them, so a
 * sealed value is never copied.
 */

export const PROFILE_CHANGE = 'people.profile_change';
export const CHANGE_OWNER = 'people.change_request';
export const CHANGE_DOCUMENT_TYPE = 'change_supporting';

export const CHANGE_SECTIONS = [
  'details',
  'address',
  'family',
  'emergency',
  'education',
  'experience',
  'nomination',
  'identifier',
  'bank',
] as const;
export type ChangeSection = (typeof CHANGE_SECTIONS)[number];

const LIST_SECTIONS = ['family', 'emergency', 'education', 'experience'] as const;
type ListName = (typeof LIST_SECTIONS)[number];

const lists = {
  family: { table: familyMembers, schema: familyInput },
  emergency: { table: emergencyContacts, schema: emergencyInput },
  education: { table: educationRecords, schema: educationInput },
  experience: { table: priorExperiences, schema: experienceInput },
} as const;

/** The personal details a person may ask to change. The work email is the company's to set. */
export const REQUESTABLE_DETAILS = [
  'preferredName',
  'phone',
  'alternatePhone',
  'personalEmail',
  'maritalStatus',
  'dateOfMarriage',
  'bloodGroup',
  'nationality',
  'dateOfBirth',
  'gender',
] as const;

const resource = defineResource({
  type: 'people.change_request',
  table: personChangeRequests,
  permissions: {
    read: p['people.profile.manage'],
    create: p['people.profile.manage'],
    update: p['people.profile.manage'],
    delete: p['people.profile.manage'],
  },
  scope: {
    entity: personChangeRequests.legalEntityId,
    department: personChangeRequests.departmentId,
    subject: personChangeRequests.personId,
  },
});

type RequestRow = typeof personChangeRequests.$inferSelect;

const trusted = (s: ScopedSession) =>
  new ScopedSession(s.tx, systemActor(s.actor.orgId, s.actor.request), getFieldCipher());

/** The same user with extra grants for checked work, so audit and maker still name them. */
function withGrants(
  s: ScopedSession,
  permissions: readonly string[],
  scopeType: 'self' | 'all',
): ScopedSession {
  const grants = permissions.map((permission): Grant => ({
    permission,
    scopeType,
    scopeRef: null,
    departmentIds: [],
    roleKey: 'people',
  }));
  const actor: Actor = { ...s.actor, grants: [...s.actor.grants, ...grants] };
  return new ScopedSession(s.tx, actor, getFieldCipher());
}

async function me(s: ScopedSession) {
  if (!s.actor.userId) throw new AccessDeniedError();
  const [person] = await s.tx
    .select()
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), eq(people.userId, s.actor.userId)));
  if (!person) throw new NotFoundError();
  return person;
}

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const changeRequestInput = z.object({
  section: z.enum(CHANGE_SECTIONS),
  /** For `address` and `nomination` their own date is used; elsewhere today when absent. */
  effectiveFrom: isoDate.optional(),
  values: z.record(z.string(), z.unknown()),
  /** A list row to take off the record. */
  remove: z.uuid().optional(),
  note: z.string().trim().max(500).optional(),
  /** Aadhaar: the person agrees to the consent text shown to them. */
  consentText: z.string().trim().max(2000).optional(),
});
export type ChangeRequestInput = z.input<typeof changeRequestInput>;

const pick = (source: Record<string, unknown> | undefined, keys: readonly string[]) =>
  Object.fromEntries(keys.map((key) => [key, source?.[key] ?? null]));

interface Prepared {
  payload: Record<string, unknown>;
  before: Record<string, unknown>;
  effectiveFrom: string;
  /** Two requests for the same key cannot both wait. */
  key: string;
}

async function prepare(
  s: ScopedSession,
  person: typeof people.$inferSelect,
  input: z.output<typeof changeRequestInput>,
  asOf: string,
): Promise<Prepared> {
  const own = <T extends { orgId: unknown; personId: unknown }>(table: T) =>
    and(
      eq(table.orgId as typeof familyMembers.orgId, s.actor.orgId),
      eq(table.personId as typeof familyMembers.personId, person.id),
    );
  const date = input.effectiveFrom ?? asOf;

  if (input.section === 'details') {
    const parsed = parseInput(detailsInput.partial(), input.values) as Record<string, unknown>;
    const [details] = await s.tx.select().from(personDetails).where(own(personDetails));
    const current: Record<string, unknown> = { ...details, phone: person.phone };
    const keys = REQUESTABLE_DETAILS.filter(
      (key) => key in input.values && (parsed[key] ?? null) !== (current[key] ?? null),
    );
    if (keys.length === 0) throw new ValidationError('errors.people.nothingChanged');
    return {
      payload: pick(parsed, keys),
      before: pick(current, keys),
      effectiveFrom: date,
      key: 'details',
    };
  }

  if (input.section === 'address') {
    const parsed = parseInput(addressInput, { ...input.values, effectiveFrom: date });
    const [current] = await s.tx
      .select()
      .from(personAddresses)
      .where(and(own(personAddresses), eq(personAddresses.kind, parsed.kind)))
      .orderBy(desc(personAddresses.effectiveFrom))
      .limit(1);
    if (current && current.effectiveFrom > parsed.effectiveFrom)
      throw new ValidationError('errors.people.addressDate');
    const keys = ['line1', 'line2', 'city', 'stateCode', 'pincode'] as const;
    if (current && keys.every((k) => (current[k] ?? null) === (parsed[k] ?? null)))
      throw new ValidationError('errors.people.nothingChanged');
    return {
      payload: { kind: parsed.kind, ...pick(parsed, keys) },
      before: current ? { kind: current.kind, ...pick(current, keys) } : {},
      effectiveFrom: parsed.effectiveFrom,
      key: `address:${parsed.kind}`,
    };
  }

  if (input.section === 'nomination') {
    const parsed = parseInput(nominationInput, { ...input.values, effectiveFrom: date });
    assertNomineeShares(parsed.nominees);
    const open = await s.tx
      .select()
      .from(nominees)
      .where(and(own(nominees), eq(nominees.nominationType, parsed.nominationType)))
      .orderBy(asc(nominees.createdAt));
    const keys = ['fullName', 'relation', 'dateOfBirth', 'shareBp'] as const;
    return {
      payload: { nominationType: parsed.nominationType, nominees: parsed.nominees },
      before: {
        nominationType: parsed.nominationType,
        nominees: open.filter((n) => n.effectiveTo === null).map((n) => pick(n, keys)),
      },
      effectiveFrom: parsed.effectiveFrom,
      key: `nomination:${parsed.nominationType}`,
    };
  }

  const section = input.section as ListName;
  const table = lists[section].table as typeof familyMembers;
  const rowId = input.remove ?? (input.values.id as string | undefined);
  let current: Record<string, unknown> | undefined;
  if (rowId) {
    const [row] = await s.tx
      .select()
      .from(table)
      .where(and(own(table), eq(table.id, rowId), eq(table.active, true)));
    if (!row) throw new NotFoundError();
    current = row;
  }
  const hidden = [
    'id',
    'orgId',
    'personId',
    'active',
    'createdAt',
    'updatedAt',
    'createdBy',
    'updatedBy',
  ];
  const visible = (source: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(source).filter(([key]) => !hidden.includes(key)));
  if (input.remove) {
    return {
      payload: { remove: input.remove },
      before: visible(current!),
      effectiveFrom: date,
      key: `${section}:${input.remove}`,
    };
  }
  const parsed = parseInput(lists[section].schema as never, input.values) as Record<
    string,
    unknown
  >;
  return {
    payload: parsed,
    before: current ? visible(current) : {},
    effectiveFrom: date,
    key: `${section}:${rowId ?? 'new'}`,
  };
}

const keyOf = (row: RequestRow): string => {
  if (row.section === 'details') return 'details';
  if (row.section === 'address') return `address:${String(row.payload.kind)}`;
  if (row.section === 'nomination') return `nomination:${String(row.payload.nominationType)}`;
  if (row.section === 'identifier') return `identifier:${String(row.payload.kind)}`;
  if (row.section === 'bank') return 'bank';
  const id = (row.payload.remove ?? row.payload.id) as string | undefined;
  return `${row.section}:${id ?? 'new'}`;
};

/** The signed-in person asks for a change to their own record. */
export async function requestMyChange(
  s: ScopedSession,
  raw: ChangeRequestInput,
): Promise<{ id: string; approvalRequestId: string }> {
  const parsed = changeRequestInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.people.invalid');
  const input = parsed.data;
  const person = await me(s);
  const asOf = await today(s.tx, s.actor.orgId);
  const t = trusted(s);
  const [summary] = await loadSummaries(
    t,
    and(eq(people.orgId, s.actor.orgId), eq(people.id, person.id))!,
    { ids: [person.id] },
  );
  const scope = {
    legalEntityId: summary?.legalEntityId ?? null,
    departmentId: summary?.departmentId ?? null,
  };
  const base = {
    orgId: s.actor.orgId,
    personId: person.id,
    section: input.section,
    note: input.note ?? null,
    ...scope,
    createdBy: s.actor.userId,
    updatedBy: s.actor.userId,
  };

  let values: Pick<Prepared, 'payload' | 'before' | 'effectiveFrom'> & { sealedRecordId?: string };
  let sealedApproval: string | null = null;
  if (input.section === 'identifier') {
    const kind = z.enum(identifierKinds).parse(input.values.kind);
    const value = z.string().min(1).max(40).parse(input.values.value);
    const mine = withGrants(s, [p['people.identifier.manage']], 'self');
    if (kind === 'aadhaar' && input.consentText) {
      await recordPersonConsent(withGrants(s, ['documents.consent.record'], 'all'), person.id, {
        typeKey: 'identity_proof',
        text: input.consentText,
      });
    }
    const effectiveFrom = input.effectiveFrom ?? asOf;
    const proposed = await proposeIdentifier(mine, person.id, { kind, value, effectiveFrom });
    const rows = await t.tx
      .select()
      .from(personIdentifiers)
      .where(and(eq(personIdentifiers.personId, person.id), eq(personIdentifiers.kind, kind)));
    const added = rows.find((r) => r.id === proposed.id)!;
    const active = rows.find((r) => r.status === 'active');
    values = {
      payload: { kind, masked: maskSensitive(kind, added.valueLast4) },
      before: active ? { kind, masked: maskSensitive(kind, active.valueLast4) } : {},
      effectiveFrom,
      sealedRecordId: proposed.id,
    };
    sealedApproval = proposed.approvalRequestId;
  } else if (input.section === 'bank') {
    const effectiveFrom = input.effectiveFrom ?? asOf;
    const mine = withGrants(s, [p['people.bank.manage']], 'self');
    const proposed = await proposeBankAccount(mine, person.id, { ...input.values, effectiveFrom });
    const rows = await t.tx
      .select()
      .from(personBankAccounts)
      .where(eq(personBankAccounts.personId, person.id));
    const view = (row: (typeof rows)[number]) => ({
      accountHolderName: row.accountHolderName,
      bankName: row.bankName,
      branch: row.branch,
      ifsc: row.ifsc,
      accountType: row.accountType,
      masked: maskSensitive('bank_account', row.accountLast4),
    });
    const active = rows.find((r) => r.status === 'active');
    values = {
      payload: view(rows.find((r) => r.id === proposed.id)!),
      before: active ? view(active) : {},
      effectiveFrom,
      sealedRecordId: proposed.id,
    };
    sealedApproval = proposed.approvalRequestId;
  } else {
    const prepared = await prepare(t, person, input, asOf);
    const open = await t.tx
      .select()
      .from(personChangeRequests)
      .where(
        and(
          eq(personChangeRequests.personId, person.id),
          inArray(personChangeRequests.status, ['pending', 'sent_back']),
        ),
      );
    if (!prepared.key.endsWith(':new') && open.some((row) => keyOf(row) === prepared.key))
      throw new ConflictError('errors.people.changePending');
    values = prepared;
  }

  const [row] = await t.tx
    .insert(personChangeRequests)
    .values({
      ...base,
      payload: values.payload,
      before: values.before,
      effectiveFrom: values.effectiveFrom,
      sealedRecordId: values.sealedRecordId ?? null,
    })
    .returning();
  await s.audit({
    action: 'people.change_request.create',
    entityType: PERSON_AUDIT,
    entityId: person.id,
    metadata: {
      requestId: row!.id,
      section: input.section,
      fields: Object.keys(values.payload).sort(),
    },
  });
  if (sealedApproval) return { id: row!.id, approvalRequestId: sealedApproval };

  const facts = {
    subjectId: person.id,
    ...(scope.legalEntityId ? { legalEntityId: scope.legalEntityId } : {}),
    ...(scope.departmentId ? { departmentId: scope.departmentId } : {}),
  };
  const verb = `Change ${SECTION_NAMES[input.section]}`;
  const submit = (title: string) =>
    s.tx.transaction((inner) =>
      submitForApproval(new ScopedSession(inner, s.actor, getFieldCipher()), {
        entityType: PROFILE_CHANGE,
        entityId: row!.id,
        makerId: s.actor.userId!,
        title: title.slice(0, 200),
        facts,
      }),
    );
  let approval;
  try {
    approval = await submit(`${verb}: ${person.fullName}`);
  } catch (error) {
    // A name that looks like a number is refused by the approval guard: send the verb alone.
    if (!(error instanceof ValidationError)) throw error;
    approval = await submit(verb);
  }
  return { id: row!.id, approvalRequestId: approval.id };
}

/** Applies an approved request in the approval's transaction, as the approver. */
async function apply(context: ApprovalOutcomeContext): Promise<void> {
  const [row] = await context.trusted.tx
    .select()
    .from(personChangeRequests)
    .where(eq(personChangeRequests.id, context.request.entityId))
    .for('update');
  if (!row || row.status !== 'pending') throw new ConflictError('errors.people.notPending');
  const s = withGrants(
    context.session,
    [p['people.profile.read'], p['people.profile.manage']],
    'all',
  );
  const { payload, personId, effectiveFrom } = row;
  const section = row.section as ChangeSection;
  if (section === 'details') await updateDetails(s, personId, payload);
  else if (section === 'address') await setAddress(s, personId, { ...payload, effectiveFrom });
  else if (section === 'nomination')
    await saveNomination(s, personId, { ...payload, effectiveFrom });
  else if ((LIST_SECTIONS as readonly string[]).includes(section)) {
    const name = section as ListName;
    if (payload.remove) await removeListRow(s, personId, name, String(payload.remove));
    else {
      // A changed entry is a new row; the one it replaces is retired, so both stay on file.
      const { id, ...values } = payload as { id?: string } & Record<string, unknown>;
      if (id) await removeListRow(s, personId, name, id);
      await saveListRow(s, personId, name, values);
    }
  }
  await settleChangeRequest(context, { id: row.id }, 'approved');
}

export async function withdrawMyChange(s: ScopedSession, requestId: string): Promise<void> {
  const person = await me(s);
  const t = trusted(s);
  const [row] = await t.tx
    .select()
    .from(personChangeRequests)
    .where(
      and(eq(personChangeRequests.id, requestId), eq(personChangeRequests.personId, person.id)),
    );
  if (!row) throw new NotFoundError();
  if (row.status !== 'pending' && row.status !== 'sent_back')
    throw new ConflictError('errors.people.notPending');
  const approvalId = await approvalOf(t, row);
  if (!approvalId) throw new NotFoundError();
  await withdrawRequest(s, approvalId);
}

const entityOf = (row: RequestRow) =>
  row.section === 'identifier'
    ? { type: IDENTIFIER_CHANGE, id: row.sealedRecordId! }
    : row.section === 'bank'
      ? { type: BANK_CHANGE, id: row.sealedRecordId! }
      : { type: PROFILE_CHANGE, id: row.id };

async function approvalOf(s: ScopedSession, row: RequestRow): Promise<string | null> {
  const entity = entityOf(row);
  const [approval] = await s.tx
    .select({ id: approvalRequests.id })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        eq(approvalRequests.entityType, entity.type),
        eq(approvalRequests.entityId, entity.id),
      ),
    )
    .orderBy(desc(approvalRequests.createdAt))
    .limit(1);
  return approval?.id ?? null;
}

export interface ChangeRequestSummary {
  id: string;
  personId: string;
  personName: string;
  section: ChangeSection;
  status: 'pending' | 'sent_back' | 'approved' | 'rejected' | 'withdrawn';
  effectiveFrom: string;
  /** The organisation's date it was asked on. */
  requestedOn: string;
  note: string | null;
  decisionComment: string | null;
}

async function summaries(
  s: ScopedSession,
  where: ReturnType<typeof and>,
): Promise<ChangeRequestSummary[]> {
  const rows = await s.tx
    .select({ row: personChangeRequests, personName: people.fullName })
    .from(personChangeRequests)
    .innerJoin(people, eq(people.id, personChangeRequests.personId))
    .where(and(eq(personChangeRequests.orgId, s.actor.orgId), where))
    .orderBy(desc(personChangeRequests.createdAt))
    .limit(200);
  const [org] = await s.tx
    .select({ timezone: orgs.timezone })
    .from(orgs)
    .where(eq(orgs.id, s.actor.orgId));
  return rows.map(({ row, personName }) => ({
    id: row.id,
    personId: row.personId,
    personName,
    section: row.section as ChangeSection,
    status: row.status as ChangeRequestSummary['status'],
    effectiveFrom: row.effectiveFrom,
    requestedOn: businessDate(org?.timezone ?? 'Asia/Kolkata', row.createdAt),
    note: row.note,
    decisionComment: row.decisionComment,
  }));
}

export async function myChangeRequests(s: ScopedSession): Promise<ChangeRequestSummary[]> {
  const person = await me(s);
  return summaries(trusted(s), and(eq(personChangeRequests.personId, person.id)));
}

/** HR's queue: requests of people in the actor's scope. */
export async function listProfileChangeRequests(
  s: ScopedSession,
  input: { open?: boolean | undefined } = {},
): Promise<ChangeRequestSummary[]> {
  const scope = await s.where(resource, p['people.profile.manage']);
  return summaries(
    s,
    and(
      scope,
      input.open ? inArray(personChangeRequests.status, ['pending', 'sent_back']) : undefined,
    ),
  );
}

/** Whether the actor is the person, HR in scope, or an approver of the request. */
async function access(s: ScopedSession, requestId: string) {
  const t = trusted(s);
  const [row] = await t.tx
    .select()
    .from(personChangeRequests)
    .where(
      and(eq(personChangeRequests.orgId, s.actor.orgId), eq(personChangeRequests.id, requestId)),
    );
  if (!row) throw new NotFoundError();
  const [person] = await t.tx.select().from(people).where(eq(people.id, row.personId));
  const own = person!.userId === s.actor.userId;
  const approvalRequestId = await approvalOf(t, row);
  const inScope =
    hasPermission(s.actor, p['people.profile.manage']) &&
    (await s.allows(resource, p['people.profile.manage'], row));
  const sealedOk =
    row.section === 'identifier'
      ? hasPermission(s.actor, p['people.identifier.read'])
      : row.section === 'bank'
        ? hasPermission(s.actor, p['people.bank.read'])
        : true;
  const assigned = approvalRequestId
    ? (
        await t.tx.execute<{ ok: boolean }>(
          sql`select exists (select 1 from approval_assignments a
              where a.request_id = ${approvalRequestId}::uuid
                and a.approver_id = ${s.actor.userId}::uuid) as ok`,
        )
      ).rows[0]!.ok
    : false;
  if (!own && !(inScope && sealedOk) && !assigned) throw new NotFoundError();
  return { row, person: person!, own, approvalRequestId, trusted: t };
}

export async function getChangeRequest(s: ScopedSession, requestId: string) {
  const found = await access(s, requestId);
  const { row, person, own, approvalRequestId } = found;
  const [summary] = await summaries(found.trusted, and(eq(personChangeRequests.id, row.id)));
  const [decider] = row.decidedBy
    ? await found.trusted.tx
        .select({ name: users.name })
        .from(users)
        .where(eq(users.id, row.decidedBy))
    : [];
  const documents = await listDocuments(
    withGrants(s, ['documents.document.read', 'documents.sensitive.read'], 'all'),
    { ownerEntityType: CHANGE_OWNER, ownerEntityId: row.id },
  );
  return {
    ...summary!,
    before: row.before,
    after: row.payload,
    sealedRecordId: row.sealedRecordId,
    decidedBy: decider?.name ?? null,
    approvalRequestId,
    documents: documents.map((d) => ({ id: d.document.id, title: d.document.title })),
    own,
    can: {
      decide: !own && row.createdBy !== s.actor.userId && row.status === 'pending',
      withdraw: own && (row.status === 'pending' || row.status === 'sent_back'),
    },
    personUserLinked: person.userId !== null,
  };
}

const DOC_GRANTS = [
  'documents.document.read',
  'documents.document.upload',
  'documents.sensitive.read',
] as const;

export async function requestChangeDocument(
  s: ScopedSession,
  requestId: string,
  input: { title: string; fileName: string; mediaType: string; sizeBytes: number },
  deps: DocumentDeps = {},
) {
  const { row, own } = await access(s, requestId);
  if (!own) throw new NotFoundError();
  if (row.status !== 'pending' && row.status !== 'sent_back')
    throw new ConflictError('errors.people.notPending');
  return requestUpload(
    withGrants(s, DOC_GRANTS, 'all'),
    {
      ...input,
      typeKey: CHANGE_DOCUMENT_TYPE,
      ownerEntityType: CHANGE_OWNER,
      ownerEntityId: row.id,
      subjectUserId: row.personId,
      legalEntityId: row.legalEntityId,
      departmentId: row.departmentId,
    },
    deps,
  );
}

export async function completeChangeDocument(
  s: ScopedSession,
  requestId: string,
  intentId: string,
  deps: DocumentDeps = {},
): Promise<{ documentId: string }> {
  const { own } = await access(s, requestId);
  if (!own) throw new NotFoundError();
  const [intent] = await s.tx
    .select({ ownerId: documentUploadIntents.ownerEntityId })
    .from(documentUploadIntents)
    .where(
      and(eq(documentUploadIntents.orgId, s.actor.orgId), eq(documentUploadIntents.id, intentId)),
    );
  if (intent?.ownerId !== requestId) throw new NotFoundError();
  const result = await completeUpload(withGrants(s, DOC_GRANTS, 'all'), intentId, deps);
  if (result.status === 'rejected') throw new ValidationError(result.code);
  return { documentId: result.document.id };
}

export async function changeDocumentLink(
  s: ScopedSession,
  requestId: string,
  documentId: string,
  deps: DocumentDeps = {},
) {
  const view = await getChangeRequest(s, requestId);
  if (!view.documents.some((d) => d.id === documentId)) throw new NotFoundError();
  return requestDownload(withGrants(s, DOC_GRANTS, 'all'), documentId, {}, deps);
}

let registered = false;
export function registerProfileChangeApproval(): void {
  if (registered) return;
  registered = true;
  defineApprovalEntity({
    entityType: PROFILE_CHANGE,
    readPermission: p['people.profile.manage'],
    onApproved: apply,
    onRejected: (c) => settleChangeRequest(c, { id: c.request.entityId }, 'rejected'),
    onSentBack: (c) => settleChangeRequest(c, { id: c.request.entityId }, 'sent_back'),
    onWithdrawn: (c) => settleChangeRequest(c, { id: c.request.entityId }, 'withdrawn'),
  });
}
