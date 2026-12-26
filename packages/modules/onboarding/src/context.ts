import { and, eq } from '@solarhr/db/orm';
import { applications, onboardingCases, onboardingEvents, orgs, type Executor } from '@solarhr/db';
import {
  AccessDeniedError,
  businessDate,
  defineResource,
  getFieldCipher,
  hasPermission,
  NotFoundError,
  ScopedSession,
  systemActor,
  type Actor,
  type Grant,
} from '@solarhr/core';
import { AUDIT, onboardingPermissions as p } from './permissions';

/*
 * Loaders and the two ways into a case. A candidate's right to read or write a case comes from
 * owning it, checked here under their own session; staff come in through the case resource, whose
 * scope is the seat's department and legal entity. Either way the data itself is then read and
 * written under a session that carries only the grants the work needs (see `delegated`), the way
 * the offers module runs its candidate-side services.
 */

const rw = (read: string, write: string) => ({
  read,
  create: write,
  update: write,
  delete: write,
});

export const onboardingCasesResource = defineResource({
  type: 'onboarding.case',
  table: onboardingCases,
  permissions: rw(p['onboarding.case.read'], p['onboarding.case.manage']),
  scope: { entity: onboardingCases.legalEntityId, department: onboardingCases.departmentId },
});

/** The same applications table, read for starting a case by hand (scope of the application). */
export const applicationsResource = defineResource({
  type: 'recruitment.application',
  table: applications,
  permissions: rw(p['onboarding.case.read'], p['onboarding.case.manage']),
  scope: { entity: applications.legalEntityId, department: applications.departmentId },
});

export type CaseRow = typeof onboardingCases.$inferSelect;

/** A system session on the same transaction, for what a person's permissions do not cover. */
export const trustedSession = (s: ScopedSession): ScopedSession =>
  new ScopedSession(s.tx, systemActor(s.actor.orgId, s.actor.request), getFieldCipher());

const grant = (permission: string): Grant => ({
  permission,
  scopeType: 'all',
  scopeRef: null,
  departmentIds: [],
  roleKey: 'onboarding',
});

/** The people module's grants for writing a joiner's record (the case access was checked first). */
export const PEOPLE_GRANTS = [
  'people.profile.read',
  'people.profile.manage',
  'people.identifier.read',
  'people.identifier.manage',
  'people.bank.read',
  'people.bank.manage',
  'org.person.contact.read',
];
/** The document store's grants for filing and reading a case's documents. */
export const DOCUMENT_GRANTS = [
  'documents.document.read',
  'documents.document.upload',
  'documents.sensitive.read',
  'documents.consent.record',
  'onboarding.document.read',
];

/** The assets module's one right behind its list of who is leaving, for a signer of a return line. */
export const LEAVING_GRANTS = ['assets.recovery.read'];

/**
 * The same person on the same transaction with extra grants for the checked work: the actor keeps
 * their user id, so the audit trail and the maker of every record name the candidate or the HR
 * person, never the system. Call only after the access to the case was verified.
 */
export function delegated(s: ScopedSession, permissions: readonly string[]): ScopedSession {
  const actor: Actor = {
    ...s.actor,
    grants: [...s.actor.grants, ...permissions.map(grant)],
  };
  return new ScopedSession(s.tx, actor, getFieldCipher());
}

export function requirePermission(s: ScopedSession, permission: string): void {
  if (!hasPermission(s.actor, permission)) throw new AccessDeniedError();
}

export function requireStaff(s: ScopedSession): string {
  if (s.actor.userType !== 'staff' || !s.actor.userId) throw new AccessDeniedError();
  return s.actor.userId;
}

export function requireCandidate(actor: Actor): string {
  if (actor.userType !== 'candidate' || !actor.userId || !actor.active)
    throw new AccessDeniedError();
  return actor.userId;
}

/** The organisation's date in its own time zone: the only "today" the services use. */
export async function orgToday(
  ex: Executor,
  orgId: string,
  at: Date = new Date(),
): Promise<string> {
  const [org] = await ex.select({ timezone: orgs.timezone }).from(orgs).where(eq(orgs.id, orgId));
  return businessDate(org?.timezone ?? 'Asia/Kolkata', at);
}
export const sessionToday = (s: ScopedSession) => orgToday(s.tx, s.actor.orgId);

/** How the caller reached the case, and the session to read and write the data with. */
export interface CaseAccess {
  row: CaseRow;
  /** `candidate`: their own case. `hr`: staff acting in scope. */
  via: 'candidate' | 'hr';
  userId: string;
  /** The caller's own session (permission checks of the module run on it). */
  s: ScopedSession;
  /** The session the people and document services run under (see `delegated`). */
  writer: ScopedSession;
}

/** The candidate's own case (by id, or their only case). Anything else is "not found". */
export async function candidateAccess(
  s: ScopedSession,
  caseId?: string,
  options: { lock?: boolean } = {},
): Promise<CaseAccess> {
  const userId = requireCandidate(s.actor);
  const query = s.tx
    .select()
    .from(onboardingCases)
    .where(
      and(
        eq(onboardingCases.orgId, s.actor.orgId),
        eq(onboardingCases.candidateUserId, userId),
        ...(caseId ? [eq(onboardingCases.id, caseId)] : []),
      ),
    );
  const rows = await (options.lock ? query.for('update') : query);
  const row = rows[0];
  if (!row || row.status === 'cancelled') throw new NotFoundError();
  return {
    row,
    via: 'candidate',
    userId,
    s,
    writer: delegated(s, [...PEOPLE_GRANTS, ...DOCUMENT_GRANTS]),
  };
}

/** A case in the staff member's scope for `permission`. Out of scope is "not found". */
export async function staffAccess(
  s: ScopedSession,
  caseId: string,
  permission: string,
  options: { lock?: boolean } = {},
): Promise<CaseAccess> {
  const userId = requireStaff(s);
  requirePermission(s, permission);
  const scope = await s.where(onboardingCasesResource, permission);
  const query = s.tx
    .select()
    .from(onboardingCases)
    .where(and(scope, eq(onboardingCases.id, caseId)));
  const [row] = await (options.lock ? query.for('update') : query);
  if (!row) throw new NotFoundError();
  return {
    row,
    via: 'hr',
    userId,
    s,
    writer: delegated(s, [...PEOPLE_GRANTS, ...DOCUMENT_GRANTS]),
  };
}

export interface EventInput {
  caseId: string;
  itemId?: string | null;
  kind: string;
  reason?: string | null;
  detail?: Record<string, unknown> | null;
  actorKind?: 'candidate' | 'hr' | 'system';
}

/** One line of the case history. Never carries a sensitive value. */
export async function addEvent(s: ScopedSession, input: EventInput): Promise<void> {
  await s.tx.insert(onboardingEvents).values({
    orgId: s.actor.orgId,
    caseId: input.caseId,
    itemId: input.itemId ?? null,
    kind: input.kind,
    actorId: s.actor.userId,
    actorKind:
      input.actorKind ??
      (s.actor.userType === 'candidate' ? 'candidate' : s.actor.userId ? 'hr' : 'system'),
    reason: input.reason ?? null,
    detail: input.detail ?? null,
  });
}

export const auditCase = (
  s: ScopedSession,
  caseId: string,
  action: string,
  metadata: Record<string, unknown> = {},
  before?: Record<string, unknown>,
  after?: Record<string, unknown>,
) =>
  s.audit({
    action,
    entityType: AUDIT.case,
    entityId: caseId,
    ...(before ? { before } : {}),
    ...(after ? { after } : {}),
    metadata,
  });
