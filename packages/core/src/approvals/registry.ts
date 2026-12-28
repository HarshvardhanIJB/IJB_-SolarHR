import type { SQL } from '@solarhr/db/orm';
import { approvalRequests } from '@solarhr/db';
import { definePermissions } from '../access/permissions';
import { defineResource, type ScopedSession } from '../access/scope';
import { ValidationError } from '../errors';
import type { ApprovalFacts } from './facts';

export const approvalPermissions = definePermissions({
  'approvals.request.read': 'View approval requests and their trail in scope',
  'approvals.request.manage': 'Reassign approvers of requests in scope',
  'approvals.workflow.manage': 'Define approval workflows',
  'approvals.delegation.manage': 'Manage approval delegations of other users',
});

/**
 * Approval requests as a scoped resource: legal entity, department and subject come from the
 * request's facts. Holding `approvals.request.read` in a covering scope makes a user an
 * authorised reader; makers and approvers see their own requests without it.
 */
export const approvalRequestsResource = defineResource({
  type: 'approvals.request',
  table: approvalRequests,
  permissions: {
    read: approvalPermissions['approvals.request.read'],
    create: approvalPermissions['approvals.request.manage'],
    update: approvalPermissions['approvals.request.manage'],
    delete: approvalPermissions['approvals.request.manage'],
  },
  scope: {
    entity: approvalRequests.legalEntityId,
    department: approvalRequests.departmentId,
    subject: approvalRequests.subjectId,
  },
});

export type ApprovalRequestRow = typeof approvalRequests.$inferSelect;

export interface ApprovalOutcomeContext {
  /** The acting user's session (same transaction as the decision). */
  session: ScopedSession;
  /**
   * A system session on the same transaction, for the module's own status change on its record
   * when the approver holds no write permission on it. Its audit rows name the system actor;
   * the approval trail and audit row of the decision name the person.
   */
  trusted: ScopedSession;
  request: ApprovalRequestRow;
  facts: ApprovalFacts;
  comment: string | null;
}

export type ApprovalOutcomeHandler = (context: ApprovalOutcomeContext) => Promise<void>;

/**
 * Runs before an approval is recorded. It may return facts learned only now (`at` is when the
 * decision is being made): they are kept on the request, and a later step of the workflow whose
 * conditions they now meet is added to this round. A step is only ever added, never dropped.
 */
export type ApprovalBeforeHandler = (
  context: ApprovalOutcomeContext & { at: Date },
) => Promise<void | { facts: ApprovalFacts }>;

/**
 * Who a request of this type is about, as `facts.subjectId` (a person id, or a user id). The
 * engine never lets the subject's user approve it (see subject.ts).
 * - `person`: every request is about one person; submitting without a subject is refused.
 * - `optional`: some requests are (a change to a seat that has a holder).
 * - `none`: requests are about no one person (a rule version, a bank file, a statutory challan,
 *   or a candidate who has no person record yet).
 */
export type ApprovalSubjectKind = 'person' | 'optional' | 'none';

/**
 * What a module registers once per entity type. The handlers run inside the decision's
 * transaction: if one throws, the decision rolls back.
 */
export interface ApprovalEntityDef {
  entityType: string;
  /**
   * Who its requests are about. Every product entity declares it (a guard test checks); left
   * out it means `none`. `none` must say why in `noSubjectReason` (the type requires it).
   */
  subject?: ApprovalSubjectKind;
  /** Why requests of this kind are about no one person: a stated decision a reviewer reads. */
  noSubjectReason?: string;
  /**
   * Who the request is about now, when that can change after submission (the holder of a seat):
   * person or user ids, added to the stored subject at assignment, at decision and when the
   * sweep re-routes. The inbox filter uses the stored subject only; the decision check holds.
   */
  currentSubjects?: (s: ScopedSession, request: ApprovalRequestRow) => Promise<readonly string[]>;
  /** Extra permission whose holders (in scope of the request) may read requests of this type. */
  readPermission?: string;
  /**
   * While a request of this type is open (pending or sent back), the person it is about does not
   * see it through any engine read (detail, search, inbox and counts), whatever they hold, unless
   * they made or submitted it. Off by default. Once approved, the reads apply as for any request;
   * a rejected or withdrawn one stays hidden.
   * For requests whose very existence must not reach their subject early (a termination).
   * `'always'` hides an approved one too (a legal hold, an export of a person's file: the person
   * must not learn of it afterwards either).
   */
  hiddenFromSubject?: boolean | 'always';
  /**
   * For a hidden type whose requests are about more than the one stored subject: SQL that holds
   * when the user is one of them, for the list and search queries (`currentSubjects` cannot run
   * inside a query).
   */
  hiddenFromSql?: (user: SQL) => SQL;
  /**
   * Module code may close an open request of this type that its maker did not take back, as the
   * system (`withdrawRequestAsSystem`). Off by default: every other type refuses it.
   */
  systemWithdrawable?: boolean;
  /**
   * Runs before an approval at any step is recorded, after the engine's own checks; `session` is
   * the person deciding. Throwing refuses that approval. For a condition of the module's own on
   * what an approver must have done first.
   */
  beforeApprove?: ApprovalBeforeHandler;
  onApproved?: ApprovalOutcomeHandler;
  onRejected?: ApprovalOutcomeHandler;
  onSentBack?: ApprovalOutcomeHandler;
  onWithdrawn?: ApprovalOutcomeHandler;
  /**
   * Runs when the sender sends it again after it was sent back, before any step is opened: the
   * module checks the record as it would a new submission. Throwing refuses the resubmission.
   */
  onResubmitted?: ApprovalOutcomeHandler;
}

const entities = new Map<string, ApprovalEntityDef>();

/**
 * Registers an entity type with the approval engine (once, at module import):
 *
 *   defineApprovalEntity({
 *     entityType: 'leave.request',
 *     subject: 'person',
 *     onApproved: async ({ trusted, request }) => { await trusted.update(leaveResource, request.entityId, { status: 'approved' }) },
 *     onRejected: async ({ trusted, request }) => { ... },
 *   });
 */
/** A `none` declaration carries its reason; `person` and `optional` carry none. */
export type ApprovalEntityDeclaration = ApprovalEntityDef &
  (
    | { subject?: 'person' | 'optional'; noSubjectReason?: undefined }
    | { subject: 'none'; noSubjectReason: string }
  );

export function defineApprovalEntity(def: ApprovalEntityDeclaration): ApprovalEntityDef {
  if (!/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(def.entityType)) {
    throw new Error(`Approval entity type "${def.entityType}" must look like module.record`);
  }
  entities.set(def.entityType, def);
  return def;
}

export function getApprovalEntity(entityType: string): ApprovalEntityDef {
  const def = entities.get(entityType);
  if (!def) throw new ValidationError('errors.approvals.unknownEntityType');
  return def;
}

export function findApprovalEntity(entityType: string): ApprovalEntityDef | undefined {
  return entities.get(entityType);
}

/** Every registered entity type (the reference-data completeness test checks each has a workflow). */
export function listApprovalEntities(): string[] {
  return [...entities.keys()].sort();
}

/** Entity types whose open requests are hidden from their subject (`hiddenFromSubject`). */
export function entityTypesHiddenFromSubject(): string[] {
  return [...entities.values()].filter((def) => def.hiddenFromSubject).map((def) => def.entityType);
}

/** The hidden types that name further subjects in SQL. */
export function entityTypesWithHiddenSql(): { entityType: string; sql: (user: SQL) => SQL }[] {
  return [...entities.values()].flatMap((def) =>
    def.hiddenFromSubject && def.hiddenFromSql
      ? [{ entityType: def.entityType, sql: def.hiddenFromSql }]
      : [],
  );
}

/** Those of them that stay hidden once approved. */
export function entityTypesAlwaysHiddenFromSubject(): string[] {
  return [...entities.values()]
    .filter((def) => def.hiddenFromSubject === 'always')
    .map((def) => def.entityType);
}

/** Entity types whose subject can change after submission (they declare `currentSubjects`). */
export function entityTypesWithCurrentSubjects(): string[] {
  return [...entities.values()].filter((def) => def.currentSubjects).map((def) => def.entityType);
}

/** Input to an approver resolver. Facts are those of the request at submission/resubmission. */
export interface ApproverResolverInput {
  session: ScopedSession;
  request: ApprovalRequestRow;
  facts: ApprovalFacts;
  /** The rule's reference: role key, user id, or whatever the resolver expects (often unused). */
  ref: string;
  /** Business date (org time zone) the approvers must hold their position on. */
  onDate: string;
}

/** Returns user ids of the approvers. Empty means "nobody": the engine uses the fallback role. */
export type ApproverResolver = (input: ApproverResolverInput) => Promise<readonly string[]>;

const resolvers = new Map<string, ApproverResolver>();

/**
 * Registers a resolver key for steps with approver kind `resolver`, e.g. WP-12 registers
 * `reporting_manager` and `department_head` once positions and employment exist. A key with no
 * registered resolver resolves to nobody (fallback role), never to an automatic approval.
 */
export function registerApproverResolver(key: string, resolver: ApproverResolver): void {
  resolvers.set(key, resolver);
}

export function unregisterApproverResolver(key: string): void {
  resolvers.delete(key);
}

export function getApproverResolver(key: string): ApproverResolver | undefined {
  return resolvers.get(key);
}
