import { and, eq, inArray, isNull, lte, or, sql } from '@solarhr/db/orm';
import {
  applicationPipeline,
  applications,
  candidates,
  jobOpenings,
  messageTemplates,
  openingStages,
  roleAssignments,
  rolePermissions,
  roles,
  users,
  type Executor,
} from '@solarhr/db';
import {
  AccessDeniedError,
  defineTemplateKey,
  DomainError,
  getEnv,
  getFieldCipher,
  notify,
  NotFoundError,
  ScopedSession,
  systemActor,
} from '@solarhr/core';
import type { ApplicationRow } from '../applications/hooks';
import { sendMessage } from '../messages/service';
import type { MergeValues } from '../messages/merge-fields';
import { asKind } from '../pipeline/internal';
import type { StageKind } from '../pipeline/state';
import { applicationsResource } from '../resources';

export interface ApplicationContext {
  application: ApplicationRow;
  candidateId: string;
  openingTitle: string;
  openingId: string;
  positionId: string;
  stageKind: StageKind;
  stageName: string;
}

/** Interview and scorecard actions are for signed-in staff. */
export function requireStaff(s: ScopedSession): string {
  if (s.actor.userType !== 'staff' || !s.actor.userId) throw new AccessDeniedError();
  return s.actor.userId;
}

/**
 * The application, if it is inside the actor's scope for `permission`: the scope helper raises
 * AccessDenied for someone who lacks the permission altogether and a row outside scope is "not found".
 */
export async function loadApplicationFor(
  s: ScopedSession,
  applicationId: string,
  permission: string,
): Promise<ApplicationContext> {
  const scope = await s.where(applicationsResource, permission);
  const [row] = await s.tx
    .select({
      a: applications,
      candidateId: applicationPipeline.candidateId,
      title: jobOpenings.publicTitle,
      positionId: jobOpenings.positionId,
      stageKind: openingStages.kind,
      stageName: openingStages.name,
    })
    .from(applications)
    .innerJoin(applicationPipeline, eq(applicationPipeline.applicationId, applications.id))
    .innerJoin(jobOpenings, eq(jobOpenings.id, applications.openingId))
    .innerJoin(openingStages, eq(openingStages.id, applicationPipeline.stageId))
    .where(and(scope, eq(applications.id, applicationId)));
  if (!row) throw new NotFoundError();
  return {
    application: row.a,
    candidateId: row.candidateId,
    openingTitle: row.title,
    openingId: row.a.openingId,
    positionId: row.positionId,
    stageKind: asKind(row.stageKind),
    stageName: row.stageName,
  };
}

/** The same facts for code that has already decided the viewer may see the application (panel members, jobs). */
export async function loadApplicationUnscoped(
  ex: Executor,
  orgId: string,
  applicationId: string,
): Promise<ApplicationContext> {
  const [row] = await ex
    .select({
      a: applications,
      candidateId: applicationPipeline.candidateId,
      title: jobOpenings.publicTitle,
      positionId: jobOpenings.positionId,
      stageKind: openingStages.kind,
      stageName: openingStages.name,
    })
    .from(applications)
    .innerJoin(applicationPipeline, eq(applicationPipeline.applicationId, applications.id))
    .innerJoin(jobOpenings, eq(jobOpenings.id, applications.openingId))
    .innerJoin(openingStages, eq(openingStages.id, applicationPipeline.stageId))
    .where(and(eq(applications.orgId, orgId), eq(applications.id, applicationId)));
  if (!row) throw new NotFoundError();
  return {
    application: row.a,
    candidateId: row.candidateId,
    openingTitle: row.title,
    openingId: row.a.openingId,
    positionId: row.positionId,
    stageKind: asKind(row.stageKind),
    stageName: row.stageName,
  };
}

/** A system session on the same transaction, for changes a person's permissions do not cover (moving the card, storing a file). */
export const trustedSession = (s: ScopedSession): ScopedSession =>
  new ScopedSession(s.tx, systemActor(s.actor.orgId, s.actor.request), getFieldCipher());

/** Staff accounts whose role grants `permission` (or a wildcard that covers it), at any scope. */
export async function usersWithPermission(
  ex: Executor,
  orgId: string,
  permission: string,
  today: string,
): Promise<{ id: string; name: string; email: string | null }[]> {
  const namespace = permission.split('.').slice(0, -1);
  const wildcards = ['*', ...namespace.map((_, i) => `${namespace.slice(0, i + 1).join('.')}.*`)];
  const rows = await ex
    .selectDistinct({ id: users.id, name: users.name, email: users.email })
    .from(roleAssignments)
    .innerJoin(roles, eq(roles.id, roleAssignments.roleId))
    .innerJoin(rolePermissions, eq(rolePermissions.roleId, roles.id))
    .innerJoin(users, eq(users.id, roleAssignments.userId))
    .where(
      and(
        eq(roleAssignments.orgId, orgId),
        eq(users.userType, 'staff'),
        eq(users.status, 'active'),
        inArray(rolePermissions.permission, [permission, ...wildcards]),
        lte(roleAssignments.effectiveFrom, today),
        or(isNull(roleAssignments.effectiveTo), sql`${roleAssignments.effectiveTo} >= ${today}`),
      ),
    );
  return rows.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Message templates the interview service sends (reference data, interviews/seed.ts). A candidate
 * with no e-mail address gets the `_sms` one.
 */
export const INTERVIEW_MESSAGE_KEYS = {
  scheduled: defineTemplateKey('message', 'interview_scheduled'),
  scheduledSms: defineTemplateKey('message', 'interview_scheduled_sms'),
  rescheduled: defineTemplateKey('message', 'interview_rescheduled'),
  rescheduledSms: defineTemplateKey('message', 'interview_rescheduled_sms'),
  cancelled: defineTemplateKey('message', 'interview_cancelled'),
  cancelledSms: defineTemplateKey('message', 'interview_cancelled_sms'),
} as const;

export const portalLink = () => `${getEnv().APP_URL.replace(/\/$/, '')}/candidate/applications`;

export type CandidateNotice = 'sent' | 'no_template' | 'no_address' | 'refused';

/** A calendar file to go with an e-mail. */
export type CalendarFile = { filename: string; content: string };

/** What happened to a message to the candidate, and for a refusal the error's code (never the text). */
export interface CandidateMessage {
  notice: CandidateNotice;
  reason: string | null;
}

/**
 * Tells the candidate through WP-14's message service, from the organisation's templates
 * (`<key>` for e-mail, `<key>_sms` for a text). Never fails the change it announces: the result
 * says what happened so the screen can tell HR.
 */
export async function messageCandidateWithReason(
  s: ScopedSession,
  application: Pick<ApplicationRow, 'id' | 'email' | 'phone'>,
  templateKey: string,
  extra: MergeValues,
  calendar?: CalendarFile,
): Promise<CandidateMessage> {
  const key = application.email ? templateKey : `${templateKey}_sms`;
  if (!application.email && !application.phone) return { notice: 'no_address', reason: null };
  const [template] = await s.tx
    .select({ id: messageTemplates.id })
    .from(messageTemplates)
    .where(
      and(
        eq(messageTemplates.orgId, s.actor.orgId),
        eq(messageTemplates.key, key),
        eq(messageTemplates.active, true),
      ),
    );
  if (!template) return { notice: 'no_template', reason: null };
  try {
    // A savepoint: a refusal part-way leaves no half-written message behind.
    await s.tx.transaction((inner) =>
      sendMessage(
        new ScopedSession(inner, s.actor, getFieldCipher()),
        { applicationId: application.id, templateId: template.id },
        extra,
        calendar,
      ),
    );
    return { notice: 'sent', reason: null };
  } catch (error) {
    if (!(error instanceof DomainError)) throw error;
    // The reason is kept (the error's code, never the text) so HR can be told why.
    return { notice: 'refused', reason: error.code };
  }
}

/** The same, when only what happened matters. */
export async function messageCandidate(
  s: ScopedSession,
  application: Pick<ApplicationRow, 'id' | 'email' | 'phone'>,
  templateKey: string,
  extra: MergeValues,
): Promise<CandidateNotice> {
  return (await messageCandidateWithReason(s, application, templateKey, extra)).notice;
}

export async function userNames(
  ex: Executor,
  orgId: string,
  ids: string[],
): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await ex
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(and(eq(users.orgId, orgId), inArray(users.id, [...new Set(ids)])));
  return new Map(rows.map((r) => [r.id, r.name]));
}

export async function candidateRow(ex: Executor, orgId: string, candidateId: string) {
  const [row] = await ex
    .select()
    .from(candidates)
    .where(and(eq(candidates.orgId, orgId), eq(candidates.id, candidateId)));
  return row ?? null;
}

/** A notification must never fail the change it announces (a refusal part-way leaves nothing behind). */
export async function notifyQuietly(
  s: ScopedSession,
  event: Parameters<typeof notify>[1]['event'],
  recipients: string[],
  vars: Record<string, string>,
  path: string,
  calendar?: CalendarFile,
): Promise<void> {
  // Whoever made the change already knows, so they are not told about their own action, except
  // that their calendar needs the file like anyone else's.
  const to = [...new Set(recipients)].filter((id) => calendar || id !== s.actor.userId);
  if (to.length === 0) return;
  try {
    await s.tx.transaction((inner) =>
      notify(new ScopedSession(inner, s.actor, getFieldCipher()), {
        event,
        recipients: to,
        vars,
        link: { path },
        ...(calendar ? { calendar } : {}),
      }),
    );
  } catch (error) {
    if (!(error instanceof DomainError)) throw error;
  }
}
