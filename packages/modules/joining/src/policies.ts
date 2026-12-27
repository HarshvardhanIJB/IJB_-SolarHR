import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, or } from '@solarhr/db/orm';
import {
  joinings,
  joiningAcknowledgements,
  joiningPolicies,
  joiningPolicyVersions,
  people,
  type Database,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  hasPermission,
  NotFoundError,
  systemActor,
  ValidationError,
  withScope,
  type ScopedSession,
} from '@solarhr/core';
import {
  completeUpload,
  listDocumentOwnerTypes,
  readDocument,
  registerDocumentOwner,
  requestDownload,
  requestUpload,
  storeDocument,
  type DocumentDeps,
} from '@solarhr/core/documents';
import { createSigningRequest, requestSigningDownload, signDocument } from '@solarhr/core/esign';
import {
  generateDocument,
  getPublishedVersion,
  parseFields,
  type MergeData,
  type PdfRenderer,
} from '@solarhr/core/templates';
import { z } from 'zod';
import { appliesTo } from './applicability';
import {
  acknowledgementsResource,
  addEvent,
  orgToday,
  requirePermission,
  requireStaff,
  sessionToday,
  trustedSession,
  type JoiningRow,
} from './context';
import { joinerAccess, withSigningGrants, type JoinerAccess } from './joiner';
import { joiningFacts } from './tasks';
import { addDays, policyDueDate } from './logic';
import { personNames, personUserId, seatOfPerson } from './lookup';
import { joiningEvents, notifyQuietly, STAFF_LINKS } from './notify';
import { AUDIT, DOCUMENT_TYPES, PERSON_OWNER_TYPE, joiningPermissions as p } from './permissions';
import { loadSettings, policiesAsOf, versionInForce } from './settings';
import { getPositionAsOf } from '@solarhr/module-org';

/*
 * Policies and undertakings (ONB-10). The library is data: a policy has versions (an uploaded core
 * document, or a core template for an undertaking that carries the person's details), conditions for
 * who it applies to, and a timing (before joining, or within some days after). The joiner opens each
 * one, then signs it with core's e-signature; the record holds who, when and which version. A later
 * package asks existing employees to acknowledge a new version through `requestAcknowledgement`.
 */

export type AckRow = typeof joiningAcknowledgements.$inferSelect;

/** When a signing request made now closes: the number of days is a setting. */
const signingExpiry = (from: Date, days: number) => new Date(from.getTime() + days * 86_400_000);

// ------------------------------------------------------------------------------- asking people

interface Placement {
  legalEntityId: string | null;
  departmentId: string | null;
}

/** Asks one person to acknowledge a version. Never twice: a person has one row per version. */
async function insertAck(
  t: ScopedSession,
  input: {
    personId: string;
    joining: JoiningRow | null;
    policyId: string;
    versionId: string;
    dueDate: string | null;
    placement: Placement;
  },
): Promise<AckRow | null> {
  const [row] = await t.tx
    .insert(joiningAcknowledgements)
    .values({
      orgId: t.actor.orgId,
      personId: input.personId,
      joiningId: input.joining?.id ?? null,
      legalEntityId: input.placement.legalEntityId,
      departmentId: input.placement.departmentId,
      policyId: input.policyId,
      policyVersionId: input.versionId,
      dueDate: input.dueDate,
      requestedBy: t.actor.userId,
      createdBy: t.actor.userId,
      updatedBy: t.actor.userId,
    })
    .onConflictDoNothing()
    .returning();
  return row ?? null;
}

/**
 * The policies that apply to a joiner and are due at the given timing, asked once each. Before
 * joining they are asked when the joining starts; those due after joining are asked at conversion.
 */
export async function ensureAcknowledgements(
  t: ScopedSession,
  joining: JoiningRow,
  timing: 'before_joining' | 'after_joining',
  options: { today: string; announce?: boolean; from?: string },
): Promise<AckRow[]> {
  const orgId = t.actor.orgId;
  const facts = joiningFacts(joining);
  const policies = (await policiesAsOf(t.tx, orgId, options.today)).filter(
    (policy) =>
      policy.requiresAcknowledgement &&
      policy.timing === timing &&
      appliesTo(policy.conditions, facts),
  );
  const created: AckRow[] = [];
  const userId = joining.candidateUserId ?? (await personUserId(t.tx, orgId, joining.personId));
  for (const policy of policies) {
    const version = await versionInForce(t.tx, orgId, policy.id, options.today);
    if (!version) continue;
    const row = await insertAck(t, {
      personId: joining.personId,
      joining,
      policyId: policy.id,
      versionId: version.id,
      dueDate: policyDueDate(
        policy.timing as 'before_joining' | 'after_joining',
        policy.dueDaysAfterJoining,
        options.from ?? joining.joiningDate,
      ),
      placement: { legalEntityId: joining.legalEntityId, departmentId: joining.departmentId },
    });
    if (!row) continue;
    created.push(row);
    if (options.announce !== false)
      await notifyQuietly(
        t,
        joiningEvents.policyRequested,
        [userId],
        { policyTitle: policy.title, dueDate: row.dueDate ?? '' },
        joining.status === 'joined' ? STAFF_LINKS.welcome : STAFF_LINKS.candidateWelcome,
      );
  }
  return created;
}

export const requestAcknowledgementsInput = z.strictObject({
  policyVersionId: z.uuid(),
  personIds: z.array(z.uuid()).min(1).max(500),
  /** Defaults to the policy's own days after today. */
  dueDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullish(),
});
export type RequestAcknowledgementsInput = z.input<typeof requestAcknowledgementsInput>;

/**
 * The seam for later packages: asks existing employees to acknowledge a version of a policy (a new
 * wording, a yearly reminder). Needs `joining.policy.manage` org-wide. A person already asked for
 * this version is left alone. Returns how many were asked and how many already were.
 */
export async function requestAcknowledgement(
  s: ScopedSession,
  raw: RequestAcknowledgementsInput,
): Promise<{ asked: number; alreadyAsked: number }> {
  // A job asking a published policy's audience (WP-51) has no login; it holds every permission.
  if (s.actor.kind !== 'system') requireStaff(s);
  requirePermission(s, p['joining.policy.manage']);
  const parsed = requestAcknowledgementsInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.joining.invalidRequest');
  const input = parsed.data;
  const orgId = s.actor.orgId;
  const t = trustedSession(s);
  const [version] = await t.tx
    .select()
    .from(joiningPolicyVersions)
    .where(
      and(
        eq(joiningPolicyVersions.orgId, orgId),
        eq(joiningPolicyVersions.id, input.policyVersionId),
      ),
    );
  if (!version) throw new NotFoundError();
  const [policy] = await t.tx
    .select()
    .from(joiningPolicies)
    .where(eq(joiningPolicies.id, version.policyId));
  if (!policy) throw new NotFoundError();
  const today = await sessionToday(s);
  const due = input.dueDate ?? addDays(today, policy.dueDaysAfterJoining ?? 0);
  let asked = 0;
  let alreadyAsked = 0;
  for (const personId of [...new Set(input.personIds)]) {
    // The person must exist and the caller must be allowed to reach them: scope comes from the seat.
    const placement = await placementOf(s, t, personId, today);
    const row = await insertAck(t, {
      personId,
      joining: null,
      policyId: policy.id,
      versionId: version.id,
      dueDate: due,
      placement,
    });
    if (!row) {
      alreadyAsked += 1;
      continue;
    }
    asked += 1;
    await notifyQuietly(
      t,
      joiningEvents.policyRequested,
      [await personUserId(t.tx, orgId, personId)],
      { policyTitle: policy.title, dueDate: due },
      STAFF_LINKS.policies,
    );
  }
  await s.audit({
    action: 'joining.acknowledgement.request',
    entityType: AUDIT.acknowledgement,
    entityId: version.id,
    metadata: { policyId: policy.id, versionNo: version.versionNo, asked, alreadyAsked },
  });
  return { asked, alreadyAsked };
}

async function placementOf(
  s: ScopedSession,
  t: ScopedSession,
  personId: string,
  today: string,
): Promise<Placement> {
  const [person] = await t.tx
    .select({ id: people.id })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), eq(people.id, personId)));
  if (!person) throw new NotFoundError();
  const positionId = await seatOfPerson(t.tx, s.actor.orgId, personId, today);
  if (!positionId) return { legalEntityId: null, departmentId: null };
  const seat = await getPositionAsOf(t, positionId, today);
  return { legalEntityId: seat.legalEntityId, departmentId: seat.departmentId };
}

// ------------------------------------------------------------------------------------- views

export interface AckView {
  id: string;
  policyId: string;
  policyKey: string;
  policyTitle: string;
  policyDescription: string;
  /** Where the policy stands in the library's own order (data), so the list never shuffles. */
  sortOrder: number;
  kind: 'document' | 'undertaking';
  versionNo: number;
  summary: string;
  timing: 'before_joining' | 'after_joining';
  status: 'requested' | 'ready' | 'signed';
  dueDate: string | null;
  overdue: boolean;
  opened: boolean;
  /** An undertaking's own copy is being made for the person. */
  preparing: boolean;
  /** The undertaking has a place for something the person discloses. */
  hasDisclosure: boolean;
  signedAt: string | null;
  signedAs: 'candidate' | 'employee' | null;
}

/** Earliest due first; the library's own order breaks a tie (rows made together share a time). */
const byDueThenLibrary = (a: AckView, b: AckView) =>
  (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999') ||
  a.sortOrder - b.sortOrder ||
  a.policyTitle.localeCompare(b.policyTitle);

async function viewAcks(
  t: ScopedSession,
  rows: readonly AckRow[],
  today: string,
): Promise<AckView[]> {
  if (rows.length === 0) return [];
  const policies = await t.tx
    .select()
    .from(joiningPolicies)
    .where(inArray(joiningPolicies.id, [...new Set(rows.map((r) => r.policyId))]));
  const versions = await t.tx
    .select()
    .from(joiningPolicyVersions)
    .where(inArray(joiningPolicyVersions.id, [...new Set(rows.map((r) => r.policyVersionId))]));
  const policyOf = new Map(policies.map((x) => [x.id, x]));
  const versionOf = new Map(versions.map((x) => [x.id, x]));
  const templateFields = new Map<string, boolean>();
  for (const version of versions) {
    if (!version.templateKey || templateFields.has(version.templateKey)) continue;
    try {
      const published = await getPublishedVersion(t, version.templateKey);
      templateFields.set(
        version.templateKey,
        parseFields(published.version.fields).some((f) => f.key === 'disclosure'),
      );
    } catch {
      templateFields.set(version.templateKey, false);
    }
  }
  return rows.map((row) => {
    const policy = policyOf.get(row.policyId)!;
    const version = versionOf.get(row.policyVersionId)!;
    return {
      id: row.id,
      policyId: policy.id,
      policyKey: policy.key,
      policyTitle: policy.title,
      policyDescription: policy.description,
      sortOrder: policy.sortOrder,
      kind: policy.kind as 'document' | 'undertaking',
      versionNo: version.versionNo,
      summary: version.summary,
      timing: policy.timing as 'before_joining' | 'after_joining',
      status: row.status as AckView['status'],
      dueDate: row.dueDate,
      overdue: row.status !== 'signed' && row.dueDate !== null && row.dueDate < today,
      opened: row.openedAt !== null,
      preparing:
        row.status === 'requested' && row.renderRequestedBy !== null && !row.copyDocumentId,
      hasDisclosure: version.templateKey
        ? (templateFields.get(version.templateKey) ?? false)
        : false,
      signedAt: row.signedAt?.toISOString() ?? null,
      signedAs: (row.signedAs as AckView['signedAs']) ?? null,
    };
  });
}

/** The policies of one person (joiner or employee), signed ones last. */
export async function listMyAcknowledgements(
  s: ScopedSession,
): Promise<{ today: string; policies: AckView[] }> {
  const who = await joinerAccess(s);
  const today = await sessionToday(s);
  const rows = await who.t.tx
    .select()
    .from(joiningAcknowledgements)
    .where(
      and(
        eq(joiningAcknowledgements.orgId, s.actor.orgId),
        eq(joiningAcknowledgements.personId, who.personId),
      ),
    )
    .orderBy(asc(joiningAcknowledgements.dueDate), asc(joiningAcknowledgements.createdAt));
  const views = await viewAcks(who.t, rows, today);
  views.sort(byDueThenLibrary);
  views.sort((a, b) => Number(a.status === 'signed') - Number(b.status === 'signed'));
  return { today, policies: views };
}

export async function acknowledgementViewsFor(
  t: ScopedSession,
  personId: string,
  today: string,
): Promise<AckView[]> {
  const rows = await t.tx
    .select()
    .from(joiningAcknowledgements)
    .where(
      and(
        eq(joiningAcknowledgements.orgId, t.actor.orgId),
        eq(joiningAcknowledgements.personId, personId),
      ),
    )
    .orderBy(asc(joiningAcknowledgements.dueDate), asc(joiningAcknowledgements.createdAt));
  return (await viewAcks(t, rows, today)).sort(byDueThenLibrary);
}

// ------------------------------------------------------------------------------ the joiner acts

async function myAck(who: JoinerAccess, ackId: string, lock = false): Promise<AckRow> {
  const query = who.t.tx
    .select()
    .from(joiningAcknowledgements)
    .where(
      and(
        eq(joiningAcknowledgements.orgId, who.s.actor.orgId),
        eq(joiningAcknowledgements.id, ackId),
        eq(joiningAcknowledgements.personId, who.personId),
      ),
    );
  const [row] = await (lock ? query.for('update') : query);
  if (!row) throw new NotFoundError();
  return row;
}

/** Marks the first reading of a policy. Reading is what unlocks signing. */
async function markOpened(who: JoinerAccess, row: AckRow): Promise<void> {
  if (row.openedAt) return;
  await who.t.tx
    .update(joiningAcknowledgements)
    .set({ openedAt: new Date(), updatedBy: who.userId })
    .where(eq(joiningAcknowledgements.id, row.id));
  if (row.joiningId) {
    const [policy] = await who.t.tx
      .select({ title: joiningPolicies.title })
      .from(joiningPolicies)
      .where(eq(joiningPolicies.id, row.policyId));
    await addEvent(who.s, {
      joiningId: row.joiningId,
      kind: 'policy_opened',
      detail: { policy: policy?.title ?? null },
    });
  }
  await who.s.audit({
    action: 'joining.acknowledgement.open',
    entityType: AUDIT.acknowledgement,
    entityId: row.id,
    metadata: { policyId: row.policyId, versionId: row.policyVersionId },
  });
}

/**
 * The joiner opens a policy: a short-lived link to its document (an undertaking's own copy once it
 * is made). Returns `preparing` while the copy is still being made.
 */
export async function openAcknowledgement(
  s: ScopedSession,
  ackId: string,
  deps: DocumentDeps = {},
): Promise<{ state: 'ready'; url: string; fileName: string } | { state: 'preparing' }> {
  const who = await joinerAccess(s);
  const row = await myAck(who, ackId, true);
  const [version] = await who.t.tx
    .select()
    .from(joiningPolicyVersions)
    .where(eq(joiningPolicyVersions.id, row.policyVersionId));
  if (!version) throw new NotFoundError();
  const w = withSigningGrants(s);
  if (row.status === 'signed' && row.signingRequestId) {
    const link = await requestSigningDownload(w, row.signingRequestId, deps);
    return { state: 'ready', url: link.url, fileName: link.fileName };
  }
  if (version.documentId) {
    const link = await requestDownload(w, version.documentId, {}, deps);
    await markOpened(who, row);
    return { state: 'ready', url: link.url, fileName: link.fileName };
  }
  if (!row.copyDocumentId) return { state: 'preparing' };
  const link = await requestDownload(w, row.copyDocumentId, {}, deps);
  await markOpened(who, row);
  return { state: 'ready', url: link.url, fileName: link.fileName };
}

export const prepareUndertakingInput = z.strictObject({
  ackId: z.uuid(),
  disclosure: z.string().trim().max(2000).nullish(),
});

/**
 * Starts making the person's own copy of an undertaking (the worker renders it from the core
 * template with their details). A disclosure is kept with the acknowledgement, never in an audit
 * entry or a notice.
 */
export async function prepareUndertaking(
  s: ScopedSession,
  raw: z.input<typeof prepareUndertakingInput>,
): Promise<{ state: 'preparing' | 'ready' }> {
  const parsed = prepareUndertakingInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.joining.invalidRequest');
  const who = await joinerAccess(s);
  const row = await myAck(who, parsed.data.ackId, true);
  if (row.status === 'signed') throw new ConflictError('errors.joining.alreadySigned');
  const [version] = await who.t.tx
    .select()
    .from(joiningPolicyVersions)
    .where(eq(joiningPolicyVersions.id, row.policyVersionId));
  if (!version?.templateKey) throw new ConflictError('errors.joining.notAnUndertaking');
  if (row.copyDocumentId) return { state: 'ready' };
  await who.t.tx
    .update(joiningAcknowledgements)
    .set({
      disclosure: parsed.data.disclosure?.trim() || null,
      renderRequestedBy: who.userId,
      updatedBy: who.userId,
    })
    .where(eq(joiningAcknowledgements.id, row.id));
  await who.s.audit({
    action: 'joining.acknowledgement.prepare',
    entityType: AUDIT.acknowledgement,
    entityId: row.id,
    metadata: { policyId: row.policyId, disclosureGiven: Boolean(parsed.data.disclosure?.trim()) },
  });
  return { state: 'preparing' };
}

export const signAcknowledgementInput = z.strictObject({
  ackId: z.uuid(),
  signature: z.strictObject({
    method: z.enum(['typed', 'drawn']),
    typedName: z.string().trim().max(80).nullish(),
    drawnPng: z.string().max(400_000).nullish(),
    consentAccepted: z.literal(true),
  }),
});

/**
 * The joiner (or the employee) signs a policy they have opened. The signer of the request is always
 * the person themself: core takes the signer from the session. A document policy is copied for them
 * first so the signature never touches the shared file.
 */
export async function signAcknowledgement(
  s: ScopedSession,
  raw: z.input<typeof signAcknowledgementInput>,
  deps: DocumentDeps = {},
): Promise<{ signedAt: string }> {
  const parsed = signAcknowledgementInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.joining.invalidRequest');
  const { ackId, signature } = parsed.data;
  const who = await joinerAccess(s);
  const row = await myAck(who, ackId, true);
  if (row.status === 'signed') throw new ConflictError('errors.joining.alreadySigned');
  if (!row.openedAt) throw new ConflictError('errors.joining.openFirst');
  const w = withSigningGrants(s);
  const [version] = await who.t.tx
    .select()
    .from(joiningPolicyVersions)
    .where(eq(joiningPolicyVersions.id, row.policyVersionId));
  const [policy] = await who.t.tx
    .select()
    .from(joiningPolicies)
    .where(eq(joiningPolicies.id, row.policyId));
  if (!version || !policy) throw new NotFoundError();
  let requestId = row.signingRequestId;
  if (!requestId) {
    if (!version.documentId) throw new ConflictError('errors.joining.notReady');
    const source = await readDocument(w, version.documentId, {}, deps);
    const stored = await storeDocument(
      w,
      {
        typeKey: DOCUMENT_TYPES.copy,
        ownerEntityType: PERSON_OWNER_TYPE,
        ownerEntityId: who.personId,
        subjectUserId: who.userId,
        legalEntityId: row.legalEntityId,
        departmentId: row.departmentId,
        title: policy.title,
        fileName: `${policy.key}-v${version.versionNo}.pdf`,
        mediaType: 'application/pdf',
        bytes: source.bytes,
      },
      deps,
    );
    const request = await createSigningRequest(
      w,
      {
        documentId: stored.document.id,
        signers: [{ userId: who.userId, roleLabel: 'Employee' }],
        expiresAt: signingExpiry(
          (deps.now ?? (() => new Date()))(),
          (await loadSettings(who.t.tx, s.actor.orgId)).signingWindowDays,
        ),
        title: policy.title,
      },
      deps,
    );
    requestId = request.id;
    await who.t.tx
      .update(joiningAcknowledgements)
      .set({ copyDocumentId: stored.document.id, signingRequestId: requestId })
      .where(eq(joiningAcknowledgements.id, row.id));
  }
  const signed = await signDocument(
    s,
    {
      requestId,
      method: signature.method,
      ...(signature.typedName ? { typedName: signature.typedName } : {}),
      ...(signature.drawnPng
        ? { drawnPng: Uint8Array.from(Buffer.from(signature.drawnPng, 'base64')) }
        : {}),
      consentAccepted: true,
    },
    deps,
  );
  if (!signed.completed) throw new ConflictError('errors.joining.notReady');
  const now = new Date();
  await who.t.tx
    .update(joiningAcknowledgements)
    .set({
      status: 'signed',
      signedAt: now,
      signedBy: who.userId,
      signedAs: who.via,
      updatedBy: who.userId,
    })
    .where(eq(joiningAcknowledgements.id, row.id));
  if (row.joiningId)
    await addEvent(s, {
      joiningId: row.joiningId,
      kind: 'policy_signed',
      detail: { policyKey: policy.key, versionNo: version.versionNo, policy: policy.title },
    });
  await s.audit({
    action: 'joining.acknowledgement.sign',
    entityType: AUDIT.acknowledgement,
    entityId: row.id,
    metadata: {
      policyId: policy.id,
      policyKey: policy.key,
      versionNo: version.versionNo,
      versionId: version.id,
      method: signature.method,
      signedAs: who.via,
    },
  });
  return { signedAt: now.toISOString() };
}

// -------------------------------------------------------------------------- HR: tracker, library

export interface TrackerRow {
  id: string;
  personId: string;
  personName: string;
  policyId: string;
  policyTitle: string;
  versionNo: number;
  status: AckView['status'];
  dueDate: string | null;
  overdue: boolean;
  signedAt: string | null;
  signedAs: 'candidate' | 'employee' | null;
  joiningId: string | null;
}

export interface TrackerFilter {
  policyId?: string | undefined;
  status?: 'unsigned' | 'signed' | undefined;
  overdueOnly?: boolean | undefined;
  search?: string | undefined;
}

/** Who has not signed what: the rows of people in scope, unsigned first. Needs `joining.policy.read`. */
export async function policyTracker(
  s: ScopedSession,
  filter: TrackerFilter = {},
): Promise<{ today: string; rows: TrackerRow[]; policies: { id: string; title: string }[] }> {
  requireStaff(s);
  requirePermission(s, p['joining.policy.read']);
  const scope = await s.where(acknowledgementsResource, p['joining.policy.read']);
  const today = await sessionToday(s);
  const rows = await s.tx
    .select()
    .from(joiningAcknowledgements)
    .where(
      and(
        scope,
        filter.policyId ? eq(joiningAcknowledgements.policyId, filter.policyId) : undefined,
      ),
    )
    .orderBy(asc(joiningAcknowledgements.dueDate), desc(joiningAcknowledgements.createdAt))
    .limit(1000);
  const views = await viewAcks(trustedSession(s), rows, today);
  const names = await personNames(
    s.tx,
    s.actor.orgId,
    rows.map((r) => r.personId),
  );
  let out: TrackerRow[] = rows.map((row, i) => ({
    id: row.id,
    personId: row.personId,
    personName: names.get(row.personId)?.name ?? '',
    policyId: row.policyId,
    policyTitle: views[i]!.policyTitle,
    versionNo: views[i]!.versionNo,
    status: views[i]!.status,
    dueDate: row.dueDate,
    overdue: views[i]!.overdue,
    signedAt: views[i]!.signedAt,
    signedAs: views[i]!.signedAs,
    joiningId: row.joiningId,
  }));
  if (filter.status === 'signed') out = out.filter((r) => r.status === 'signed');
  if (filter.status === 'unsigned') out = out.filter((r) => r.status !== 'signed');
  if (filter.overdueOnly) out = out.filter((r) => r.overdue);
  const q = filter.search?.trim().toLowerCase();
  if (q) out = out.filter((r) => `${r.personName} ${r.policyTitle}`.toLowerCase().includes(q));
  out.sort(
    (a, b) =>
      Number(a.status === 'signed') - Number(b.status === 'signed') ||
      Number(b.overdue) - Number(a.overdue) ||
      (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999') ||
      a.personName.localeCompare(b.personName) ||
      a.policyTitle.localeCompare(b.policyTitle),
  );
  const policies = await policiesAsOf(s.tx, s.actor.orgId, today);
  return { today, rows: out, policies: policies.map((x) => ({ id: x.id, title: x.title })) };
}

export interface PolicyStatus {
  policyVersionId: string;
  asked: number;
  signed: number;
  unsigned: number;
  overdue: number;
}

/** How a version stands: how many were asked, signed, still open, overdue. The read a later package uses. */
export async function acknowledgementStatus(
  s: ScopedSession,
  input: { policyVersionId: string },
): Promise<PolicyStatus> {
  requireStaff(s);
  requirePermission(s, p['joining.policy.read']);
  const scope = await s.where(acknowledgementsResource, p['joining.policy.read']);
  const today = await sessionToday(s);
  const rows = await s.tx
    .select()
    .from(joiningAcknowledgements)
    .where(and(scope, eq(joiningAcknowledgements.policyVersionId, input.policyVersionId)));
  const signed = rows.filter((r) => r.status === 'signed').length;
  return {
    policyVersionId: input.policyVersionId,
    asked: rows.length,
    signed,
    unsigned: rows.length - signed,
    overdue: rows.filter((r) => r.status !== 'signed' && r.dueDate !== null && r.dueDate < today)
      .length,
  };
}

export interface LibraryRow {
  id: string;
  key: string;
  title: string;
  description: string;
  kind: 'document' | 'undertaking';
  timing: 'before_joining' | 'after_joining';
  dueDaysAfterJoining: number | null;
  conditions: unknown[];
  versionNo: number | null;
  versionId: string | null;
  summary: string;
  effectiveFrom: string;
  asked: number;
  signed: number;
}

export async function listLibrary(
  s: ScopedSession,
): Promise<{ today: string; policies: LibraryRow[] }> {
  requireStaff(s);
  if (
    !hasPermission(s.actor, p['joining.policy.read']) &&
    !hasPermission(s.actor, p['joining.policy.manage'])
  )
    throw new AccessDeniedError();
  const orgId = s.actor.orgId;
  const today = await sessionToday(s);
  const policies = await policiesAsOf(s.tx, orgId, today);
  const out: LibraryRow[] = [];
  for (const policy of policies) {
    const version = await versionInForce(s.tx, orgId, policy.id, today);
    const acks = version
      ? await s.tx
          .select({ status: joiningAcknowledgements.status })
          .from(joiningAcknowledgements)
          .where(eq(joiningAcknowledgements.policyVersionId, version.id))
      : [];
    out.push({
      id: policy.id,
      key: policy.key,
      title: policy.title,
      description: policy.description,
      kind: policy.kind as LibraryRow['kind'],
      timing: policy.timing as LibraryRow['timing'],
      dueDaysAfterJoining: policy.dueDaysAfterJoining,
      conditions: policy.conditions,
      versionNo: version?.versionNo ?? null,
      versionId: version?.id ?? null,
      summary: version?.summary ?? '',
      effectiveFrom: policy.effectiveFrom,
      asked: acks.length,
      signed: acks.filter((a) => a.status === 'signed').length,
    });
  }
  return { today, policies: out };
}

// ---------------------------------------------------------------- the library's own documents

/** Policies are filed under their own owner type: only people who manage the library attach to one. */
export function registerPolicyOwner(): void {
  if (listDocumentOwnerTypes().includes('joining.policy')) return;
  registerDocumentOwner('joining.policy', async (s, policyId) => {
    if (!hasPermission(s.actor, p['joining.policy.manage'])) return null;
    const [row] = await s.tx
      .select({ id: joiningPolicies.id })
      .from(joiningPolicies)
      .where(and(eq(joiningPolicies.orgId, s.actor.orgId), eq(joiningPolicies.id, policyId)));
    return row ? { legalEntityId: null, departmentId: null, subjectUserId: null } : null;
  });
}

export const policyUploadInput = z.strictObject({
  policyId: z.uuid(),
  fileName: z.string().trim().min(1).max(200),
  sizeBytes: z
    .number()
    .int()
    .min(1)
    .max(50 * 1024 * 1024),
});

/** Step 1 of adding a version: a signed link to upload the PDF to. */
export async function requestPolicyUpload(
  s: ScopedSession,
  raw: z.input<typeof policyUploadInput>,
  deps: DocumentDeps = {},
) {
  requireStaff(s);
  requirePermission(s, p['joining.policy.manage']);
  const parsed = policyUploadInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.joining.invalidRequest');
  const [policy] = await s.tx
    .select()
    .from(joiningPolicies)
    .where(
      and(eq(joiningPolicies.orgId, s.actor.orgId), eq(joiningPolicies.id, parsed.data.policyId)),
    );
  if (!policy) throw new NotFoundError();
  if (policy.kind !== 'document') throw new ConflictError('errors.joining.notADocumentPolicy');
  return requestUpload(
    withSigningGrants(s),
    {
      typeKey: DOCUMENT_TYPES.policy,
      ownerEntityType: 'joining.policy',
      ownerEntityId: policy.id,
      title: policy.title,
      fileName: parsed.data.fileName,
      mediaType: 'application/pdf',
      sizeBytes: parsed.data.sizeBytes,
    },
    deps,
  );
}

export const policyVersionInput = z.strictObject({
  policyId: z.uuid(),
  intentId: z.uuid(),
  summary: z.string().trim().max(400).default(''),
  effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

/** Step 2: the file is checked and becomes the next version of the policy, from the given date. */
export async function completePolicyUpload(
  s: ScopedSession,
  raw: z.input<typeof policyVersionInput>,
  deps: DocumentDeps = {},
): Promise<{ versionNo: number } | { rejected: string }> {
  requireStaff(s);
  requirePermission(s, p['joining.policy.manage']);
  const parsed = policyVersionInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.joining.invalidRequest');
  const input = parsed.data;
  const result = await completeUpload(withSigningGrants(s), input.intentId, deps);
  if (result.status === 'rejected') return { rejected: result.code };
  return addPolicyVersion(s, {
    policyId: input.policyId,
    documentId: result.document.id,
    templateKey: null,
    summary: input.summary,
    effectiveFrom: input.effectiveFrom,
  });
}

/** Adds a version to a policy (a core document, or the key of a core template for an undertaking). */
export async function addPolicyVersion(
  s: ScopedSession,
  input: {
    policyId: string;
    documentId: string | null;
    templateKey: string | null;
    summary: string;
    effectiveFrom: string;
  },
): Promise<{ versionNo: number }> {
  requireStaff(s);
  requirePermission(s, p['joining.policy.manage']);
  if ((input.documentId === null) === (input.templateKey === null))
    throw new ValidationError('errors.joining.invalidRequest');
  const [policy] = await s.tx
    .select()
    .from(joiningPolicies)
    .where(and(eq(joiningPolicies.orgId, s.actor.orgId), eq(joiningPolicies.id, input.policyId)))
    .for('update');
  if (!policy) throw new NotFoundError();
  if ((policy.kind === 'document') !== (input.documentId !== null))
    throw new ConflictError('errors.joining.versionKind');
  const [latest] = await s.tx
    .select({ versionNo: joiningPolicyVersions.versionNo })
    .from(joiningPolicyVersions)
    .where(eq(joiningPolicyVersions.policyId, policy.id))
    .orderBy(desc(joiningPolicyVersions.versionNo))
    .limit(1);
  const versionNo = (latest?.versionNo ?? 0) + 1;
  await s.tx.insert(joiningPolicyVersions).values({
    orgId: s.actor.orgId,
    policyId: policy.id,
    versionNo,
    documentId: input.documentId,
    templateKey: input.templateKey,
    summary: input.summary,
    effectiveFrom: input.effectiveFrom,
    createdBy: s.actor.userId,
  });
  await s.audit({
    action: 'joining.policy.version',
    entityType: AUDIT.policy,
    entityId: policy.id,
    metadata: { key: policy.key, versionNo },
  });
  return { versionNo };
}

// ----------------------------------------------------------------------- the worker's part

export interface SweepDeps extends Pick<DocumentDeps, 'store' | 'scanner'> {
  renderer: PdfRenderer;
  now?: () => Date;
}

/**
 * Makes the copies of undertakings that people asked for: the PDF comes from the published core
 * template with the person's details, and a signing request is opened with the person as the one
 * signer. Safe to run twice: a copy is made once, claimed by the row itself.
 */
export async function runUndertakingSweep(
  db: Database,
  deps: SweepDeps,
): Promise<{ ready: number; failed: number }> {
  const result = { ready: 0, failed: 0 };
  const pending = await db
    .select({ id: joiningAcknowledgements.id, orgId: joiningAcknowledgements.orgId })
    .from(joiningAcknowledgements)
    .leftJoin(joinings, eq(joinings.id, joiningAcknowledgements.joiningId))
    .where(
      and(
        eq(joiningAcknowledgements.status, 'requested'),
        isNotNull(joiningAcknowledgements.renderRequestedBy),
        isNull(joiningAcknowledgements.copyDocumentId),
        // Nothing is made for, or sent to, someone who did not join.
        or(isNull(joinings.id), ne(joinings.status, 'did_not_join')),
      ),
    )
    .limit(50);
  for (const { id, orgId } of pending) {
    try {
      await withScope(db, systemActor(orgId), async (s) => {
        const [row] = await s.tx
          .select()
          .from(joiningAcknowledgements)
          .where(eq(joiningAcknowledgements.id, id))
          .for('update', { skipLocked: true });
        if (!row || row.copyDocumentId) return;
        const [version] = await s.tx
          .select()
          .from(joiningPolicyVersions)
          .where(eq(joiningPolicyVersions.id, row.policyVersionId));
        const [policy] = await s.tx
          .select()
          .from(joiningPolicies)
          .where(eq(joiningPolicies.id, row.policyId));
        const [person] = await s.tx.select().from(people).where(eq(people.id, row.personId));
        if (!version?.templateKey || !policy || !person || !row.legalEntityId)
          throw new NotFoundError();
        const [joining] = row.joiningId
          ? await s.tx.select().from(joinings).where(eq(joinings.id, row.joiningId))
          : [];
        const facts = (joining?.facts ?? {}) as { positionTitle?: string; departmentName?: string };
        const userId = row.renderRequestedBy!;
        const data: MergeData = {
          employeeName: person.fullName,
          positionTitle: facts.positionTitle ?? '',
          department: facts.departmentName ?? '',
          joiningDate: joining?.joiningDate ?? '',
          disclosure: row.disclosure ?? 'Nothing to disclose.',
        };
        const published = await getPublishedVersion(s, version.templateKey);
        const known = new Set(parseFields(published.version.fields).map((f) => f.key));
        for (const key of Object.keys(data)) if (!known.has(key)) delete data[key];
        const now = (deps.now ?? (() => new Date()))();
        const generated = await generateDocument(
          s,
          {
            templateKey: version.templateKey,
            data,
            legalEntityId: row.legalEntityId,
            departmentId: row.departmentId,
            ownerEntityType: PERSON_OWNER_TYPE,
            ownerEntityId: row.personId,
            subjectUserId: userId,
            title: policy.title,
            documentTypeKey: DOCUMENT_TYPES.copy,
            issueDate: await orgToday(s.tx, orgId, now),
          },
          deps,
        );
        const request = await createSigningRequest(
          s,
          {
            documentId: generated.documentId,
            signers: [{ userId, roleLabel: 'Employee' }],
            expiresAt: signingExpiry(now, (await loadSettings(s.tx, orgId)).signingWindowDays),
            title: policy.title,
          },
          deps,
        );
        await s.tx
          .update(joiningAcknowledgements)
          .set({
            copyDocumentId: generated.documentId,
            signingRequestId: request.id,
            status: 'ready',
          })
          .where(eq(joiningAcknowledgements.id, id));
      });
      result.ready += 1;
    } catch (error) {
      result.failed += 1;
      // The class of failure only: the data holds personal details.
      console.warn(
        `[joining] undertaking ${id} failed: ${(error as Error).name} ${(error as { code?: string }).code ?? ''}`,
      );
    }
  }
  return result;
}
