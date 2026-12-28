import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { id, makers, orgIsolation, timestamps } from './_shared';
import type { roleAssignments } from './access';
import { approvalRequests } from './approvals';
import { users } from './auth';
import { settlements } from './settlements';
import { departments, legalEntities, orgs } from './org';
import { employments, people } from './org-structure';

/*
 * Offboarding (WP-54, OFF-01..06). One exit case takes a person from "leaving" to "left": raised,
 * approved through the engine, notice tracked to a last working day, cleared by every department,
 * the settlement opened with what the case knows, letters issued, the exit interview and rehire
 * eligibility recorded. The case stores no money: every amount belongs to settlements or assets.
 * The reason of an exit is one of the settlement reasons (`SEPARATION_REASONS` of the payroll
 * package), validated by the service: no second list is declared here.
 */

const orgRef = () =>
  uuid('org_id')
    .notNull()
    .references(() => orgs.id);
const personRef = () =>
  uuid('person_id')
    .notNull()
    .references(() => people.id);
const scopeColumns = () => ({
  legalEntityId: uuid('legal_entity_id').references(() => legalEntities.id),
  departmentId: uuid('department_id').references(() => departments.id),
});

export const EXIT_STAGES = [
  'proposed',
  'pending',
  'sent_back',
  // Stepped aside for the person's own resignation: not live until HR resumes it.
  'set_aside',
  'approved',
  'left',
  'withdrawn',
  'rejected',
  'dismissed',
  'reinstated',
] as const;
export type ExitStage = (typeof EXIT_STAGES)[number];
/** Stages of a case that still stands: one per employment. */
export const EXIT_LIVE_STAGES = ['proposed', 'pending', 'sent_back', 'approved', 'left'] as const;

export const EXIT_ORIGINS = ['employee', 'hr', 'proposed'] as const;
export const EXIT_RELEASES = ['none', 'early_release', 'waiver', 'in_lieu'] as const;
export const EXIT_ACCESS_STATES = ['staff', 'former', 'disabled'] as const;
export const REHIRE_STATUSES = ['eligible', 'not_eligible', 'conditional'] as const;

const list = (values: readonly string[]) => values.map((v) => `'${v}'`).join(', ');

/**
 * Why a case's account change needs a look: `not_changed`, `only_administrator` and `former_access`
 * are tried again by the daily job, `not_closed` while the sign-in is still to be disabled;
 * `still_employed` and `changed_by_hand` say what was deliberately left alone.
 */
export const EXIT_ACCESS_PROBLEMS = [
  'not_changed',
  'only_administrator',
  'former_access',
  'not_closed',
  'still_employed',
  'changed_by_hand',
] as const;
export type ExitAccessProblem = (typeof EXIT_ACCESS_PROBLEMS)[number];

type ScopeType = (typeof roleAssignments.$inferSelect)['scopeType'];

/** What an exit itself changed on the person's login, kept so that only that is ever undone. */
export interface ExitAccessRecord {
  /** Role assignments given an earlier end: the end they had, and the one the exit set. */
  ended: { id: string; effectiveTo: string | null; endedOn: string }[];
  /** Assignments that would have started after the person left: removed, kept here whole. */
  removed: {
    id: string;
    roleId: string;
    scopeType: ScopeType;
    scopeRef: string | null;
    effectiveFrom: string;
    effectiveTo: string | null;
  }[];
  /** The former-employee assignment the exit gave. */
  former: { id: string; effectiveTo: string } | null;
  /** True when the exit itself disabled the login. */
  disabled: boolean;
}

export const exitCases = pgTable(
  'exit_cases',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    /** The live employment row (a seat move keeps its id: WP-55). */
    employmentId: uuid('employment_id')
      .notNull()
      .references(() => employments.id),
    /** The person's login when the case was raised (the subject of the approval). */
    personUserId: uuid('person_user_id').references(() => users.id),
    /** One of the settlement reasons; the kind of exit and what the settlement is opened with. */
    reason: text('reason').notNull(),
    origin: text('origin').notNull(),
    stage: text('stage').notNull(),
    raisedOn: date('raised_on').notNull(),
    raisedBy: uuid('raised_by').references(() => users.id),
    noticeRequiredDays: integer('notice_required_days').notNull().default(0),
    noticeStart: date('notice_start').notNull(),
    proposedLastDay: date('proposed_last_day').notNull(),
    approvedLastDay: date('approved_last_day'),
    release: text('release').notNull().default('none'),
    releaseReason: text('release_reason'),
    /** True for an exit made from an absence case: no notice was served, whatever the dates say. */
    noticeUnserved: boolean('notice_unserved').notNull().default(false),
    /**
     * True for a resignation linked to an absence case: only days attended or on approved leave
     * count as notice served.
     */
    noticeByAttendance: boolean('notice_by_attendance').notNull().default(false),
    /** The days of notice counted when the exit was approved: the figure the settlement uses. */
    noticeServedAtApproval: integer('notice_served_at_approval'),
    /** The words of whoever raised it (the resignation note, the grounds of a termination). */
    note: text('note'),
    approvalRequestId: uuid('approval_request_id').references(() => approvalRequests.id),
    approvedBy: uuid('approved_by'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    settlementId: uuid('settlement_id').references(() => settlements.id),
    /** Why the settlement could not be opened at approval (an error code), until it is. */
    settlementProblem: text('settlement_problem'),
    clearanceOverrideReason: text('clearance_override_reason'),
    clearanceOverrideBy: uuid('clearance_override_by'),
    clearanceOverrideAt: timestamp('clearance_override_at', { withTimezone: true }),
    rehireStatus: text('rehire_status'),
    rehireReason: text('rehire_reason'),
    rehireBy: uuid('rehire_by'),
    rehireAt: timestamp('rehire_at', { withTimezone: true }),
    accessState: text('access_state').notNull().default('staff'),
    accessUntil: date('access_until'),
    accessChangedAt: timestamp('access_changed_at', { withTimezone: true }),
    accessRecord: jsonb('access_record').$type<ExitAccessRecord>(),
    accessProblem: text('access_problem'),
    /** A request that stepped aside: the resignation it stepped aside for, and the day. */
    setAsideByCaseId: uuid('set_aside_by_case_id').references((): AnyPgColumn => exitCases.id),
    setAsideOn: date('set_aside_on'),
    /** What a proposal was made from (`contract_end` or `retirement`) and for which date. */
    proposalKey: text('proposal_key'),
    ...scopeColumns(),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('exit_cases_live_uq')
      .on(t.employmentId)
      .where(sql`${t.stage} in (${sql.raw(list(EXIT_LIVE_STAGES))})`),
    // One request at a time is set aside for an employment.
    uniqueIndex('exit_cases_set_aside_uq')
      .on(t.employmentId)
      .where(sql`${t.stage} = 'set_aside'`),
    uniqueIndex('exit_cases_proposal_uq')
      .on(t.orgId, t.proposalKey)
      .where(sql`${t.proposalKey} is not null`),
    index('exit_cases_person_idx').on(t.personId),
    check('exit_cases_stage_ck', sql`${t.stage} in (${sql.raw(list(EXIT_STAGES))})`),
    check('exit_cases_origin_ck', sql`${t.origin} in (${sql.raw(list(EXIT_ORIGINS))})`),
    check('exit_cases_release_ck', sql`${t.release} in (${sql.raw(list(EXIT_RELEASES))})`),
    check(
      'exit_cases_release_reason_ck',
      sql`${t.release} = 'none' or ${t.releaseReason} is not null`,
    ),
    check('exit_cases_access_ck', sql`${t.accessState} in (${sql.raw(list(EXIT_ACCESS_STATES))})`),
    check(
      'exit_cases_access_problem_ck',
      sql`${t.accessProblem} is null or ${t.accessProblem} in (${sql.raw(list(EXIT_ACCESS_PROBLEMS))})`,
    ),
    check(
      'exit_cases_rehire_ck',
      sql`${t.rehireStatus} is null or ${t.rehireStatus} in (${sql.raw(list(REHIRE_STATUSES))})`,
    ),
    check(
      'exit_cases_dates_ck',
      sql`${t.proposedLastDay} >= ${t.noticeStart} or ${t.reason} in ('death', 'disablement')`,
    ),
    check(
      'exit_cases_notice_ck',
      sql`${t.noticeRequiredDays} >= 0 and ${t.noticeRequiredDays} <= 365`,
    ),
    check(
      'exit_cases_set_aside_ck',
      sql`(${t.stage} = 'set_aside') = (${t.setAsideOn} is not null)`,
    ),
    check(
      'exit_cases_set_aside_by_ck',
      sql`${t.setAsideByCaseId} is null or ${t.setAsideByCaseId} <> ${t.id}`,
    ),
    orgIsolation(t.orgId),
  ],
);

export const EXIT_CHANGE_KINDS = ['withdraw', 'change_date'] as const;
export const EXIT_CHANGE_STATUSES = ['pending', 'approved', 'rejected', 'withdrawn'] as const;

/** A withdrawal or a new last working day asked for after the exit was approved. */
export const exitCaseChanges = pgTable(
  'exit_case_changes',
  {
    id: id(),
    orgId: orgRef(),
    caseId: uuid('case_id')
      .notNull()
      .references(() => exitCases.id),
    personId: personRef(),
    kind: text('kind').notNull(),
    newLastDay: date('new_last_day'),
    release: text('release'),
    releaseReason: text('release_reason'),
    reason: text('reason').notNull(),
    status: text('status').notNull().default('pending'),
    requestedBy: uuid('requested_by'),
    decidedBy: uuid('decided_by'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    approvalRequestId: uuid('approval_request_id'),
    ...scopeColumns(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('exit_case_changes_pending_uq')
      .on(t.caseId)
      .where(sql`${t.status} = 'pending'`),
    check('exit_case_changes_kind_ck', sql`${t.kind} in (${sql.raw(list(EXIT_CHANGE_KINDS))})`),
    check(
      'exit_case_changes_status_ck',
      sql`${t.status} in (${sql.raw(list(EXIT_CHANGE_STATUSES))})`,
    ),
    check(
      'exit_case_changes_date_ck',
      sql`(${t.kind} = 'change_date') = (${t.newLastDay} is not null)`,
    ),
    orgIsolation(t.orgId),
  ],
);

export const CLEARANCE_ITEM_STATUSES = ['pending', 'cleared', 'not_cleared'] as const;

/** One department's sign-off on a case, copied from the policy pack when the case is approved. */
export const exitClearanceItems = pgTable(
  'exit_clearance_items',
  {
    id: id(),
    orgId: orgRef(),
    caseId: uuid('case_id')
      .notNull()
      .references(() => exitCases.id),
    personId: personRef(),
    itemKey: text('item_key').notNull(),
    department: text('department').notNull(),
    label: text('label').notNull(),
    /** The permission whose holder signs this item off. */
    permission: text('permission').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    status: text('status').notNull().default('pending'),
    note: text('note'),
    decidedBy: uuid('decided_by'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    ...scopeColumns(),
    ...timestamps(),
  },
  (t) => [
    unique('exit_clearance_items_case_item_uq').on(t.caseId, t.itemKey),
    check(
      'exit_clearance_items_status_ck',
      sql`${t.status} in (${sql.raw(list(CLEARANCE_ITEM_STATUSES))})`,
    ),
    check(
      'exit_clearance_items_note_ck',
      sql`${t.status} <> 'not_cleared' or ${t.note} is not null`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** The exit interview of a case. Answers are sealed; who recorded them is kept. */
export const exitInterviews = pgTable(
  'exit_interviews',
  {
    id: id(),
    orgId: orgRef(),
    caseId: uuid('case_id')
      .notNull()
      .references(() => exitCases.id),
    personId: personRef(),
    answersEnc: text('answers_enc').notNull(),
    /** The policy version the questions came from. */
    questionsVersion: text('questions_version'),
    recordedBy: uuid('recorded_by'),
    /** True when HR recorded the answers for the person. */
    onBehalf: boolean('on_behalf').notNull().default(false),
    ...scopeColumns(),
    ...timestamps(),
  },
  (t) => [unique('exit_interviews_case_uq').on(t.caseId), orgIsolation(t.orgId)],
);

export const EXIT_LETTER_KINDS = ['relieving', 'experience', 'termination'] as const;
export const EXIT_LETTER_STATUSES = ['queued', 'waiting_for_template', 'ready', 'signed'] as const;

/** A relieving or experience letter: made by the worker, signed by an authorised signatory. */
export const exitLetters = pgTable(
  'exit_letters',
  {
    id: id(),
    orgId: orgRef(),
    caseId: uuid('case_id')
      .notNull()
      .references(() => exitCases.id),
    personId: personRef(),
    kind: text('kind').notNull(),
    status: text('status').notNull().default('queued'),
    signerUserId: uuid('signer_user_id').notNull(),
    requestedBy: uuid('requested_by'),
    documentId: uuid('document_id'),
    signingRequestId: uuid('signing_request_id'),
    signedAt: timestamp('signed_at', { withTimezone: true }),
    ...scopeColumns(),
    ...timestamps(),
  },
  (t) => [
    unique('exit_letters_case_kind_uq').on(t.caseId, t.kind),
    check('exit_letters_kind_ck', sql`${t.kind} in (${sql.raw(list(EXIT_LETTER_KINDS))})`),
    check('exit_letters_status_ck', sql`${t.status} in (${sql.raw(list(EXIT_LETTER_STATUSES))})`),
    orgIsolation(t.orgId),
  ],
);

/** The trail of a case: append-only. */
export const exitEvents = pgTable(
  'exit_events',
  {
    id: id(),
    orgId: orgRef(),
    caseId: uuid('case_id')
      .notNull()
      .references(() => exitCases.id),
    personId: personRef(),
    action: text('action').notNull(),
    actorId: uuid('actor_id'),
    /** Whether only case readers may see the entry (a termination's grounds, an override). */
    restricted: boolean('restricted').notNull().default(false),
    comment: text('comment'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('exit_events_case_idx').on(t.caseId), orgIsolation(t.orgId)],
);

/*
 * Absent without notice. A case for a person who stops coming to work without resigning, kept so
 * that the company can show afterwards, in order, what it did: the notices, how and when each was
 * sent, the replies and the decision. It stores no money; pay is held or left out by payroll, and
 * an exit that follows is an ordinary exit case. Stages: open (notices are being sent), deciding
 * (an outcome waits for a second person), then returned, resigned, abandoned or superseded (another
 * exit of the person was approved).
 */
export const ABSENCE_STAGES = [
  'open',
  'deciding',
  'returned',
  'resigned',
  'abandoned',
  'superseded',
] as const;
export type AbsenceStage = (typeof ABSENCE_STAGES)[number];
export const ABSENCE_LIVE_STAGES = ['open', 'deciding'] as const;
export const ABSENCE_CLOSED_STAGES = ['returned', 'resigned', 'abandoned', 'superseded'] as const;
export const ABSENCE_SOURCES = ['alert', 'manual'] as const;
export const ABSENCE_OUTCOMES = ['returned', 'resigned', 'abandoned'] as const;
export type AbsenceOutcome = (typeof ABSENCE_OUTCOMES)[number];
export const ABSENCE_NOTICE_TEMPLATES = ['first', 'reminder', 'final'] as const;
export type AbsenceNoticeTemplate = (typeof ABSENCE_NOTICE_TEMPLATES)[number];
/** The product's own e-mail only queues a message (no provider): it never counts as a notice. */
export const ABSENCE_CHANNELS = ['email', 'registered_post', 'by_hand'] as const;
export type AbsenceChannel = (typeof ABSENCE_CHANNELS)[number];
export const ABSENCE_REPLY_WAYS = ['self', 'post', 'hand', 'email', 'phone'] as const;
export type AbsenceReplyWay = (typeof ABSENCE_REPLY_WAYS)[number];
export const ABSENCE_PAY_CHOICES = ['pay_worked', 'leave_out'] as const;
export type AbsencePayChoice = (typeof ABSENCE_PAY_CHOICES)[number];
/** A pay choice takes effect on a second person's approval. */
export const ABSENCE_PAY_STATUSES = [
  'pending',
  'approved',
  'rejected',
  'withdrawn',
  'superseded',
] as const;
export type AbsencePayStatus = (typeof ABSENCE_PAY_STATUSES)[number];
export const ABSENCE_DELIVERY_OUTCOMES = ['delivered', 'returned'] as const;
export type AbsenceDeliveryOutcome = (typeof ABSENCE_DELIVERY_OUTCOMES)[number];

/**
 * The company's answers to the legal questions of a case, copied from the policy pack when it is
 * opened so that a later change of policy moves nothing. Each is for the company's lawyer to
 * confirm.
 */
export interface AbsenceTerms {
  gratuityOnAbandonment: 'pay' | 'forfeit';
  /** Which final-settlement deadline abandonment falls under, and the day it is counted from. */
  deadlineAs: 'employer_ended' | 'resignation';
  deadlineFrom: 'approval' | 'last_working_day';
  replyClockFrom: 'posting' | 'delivery';
  noticeRecovery: 'as_resignation' | 'recover' | 'waive';
  /** Whether a domestic enquiry must be on record before services end for abandonment. */
  enquiry: 'required' | 'not_required';
}

/** The notices a case will send, copied from the policy pack when it is opened. */
export interface AbsenceNoticeStep {
  step: number;
  template: AbsenceNoticeTemplate;
  /** Days the person has to reply, counted from the day the notice was posted or handed over. */
  replyDays: number;
}

export const absenceCases = pgTable(
  'absence_cases',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    employmentId: uuid('employment_id')
      .notNull()
      .references(() => employments.id),
    stage: text('stage').notNull().default('open'),
    source: text('source').notNull(),
    openedOn: date('opened_on').notNull(),
    openedBy: uuid('opened_by').references(() => users.id),
    lastAttendedOn: date('last_attended_on').notNull(),
    absentFrom: date('absent_from').notNull(),
    noticePlan: jsonb('notice_plan').$type<AbsenceNoticeStep[]>().notNull(),
    policyVersionId: text('policy_version_id').notNull(),
    terms: jsonb('terms').$type<AbsenceTerms>().notNull(),
    /** The last working day the proposer confirmed, with a reason when not the one on record. */
    confirmedLastDay: date('confirmed_last_day'),
    lastDayReason: text('last_day_reason'),
    /** The reply or uploaded letter a resignation rests on. */
    resignationReplyId: uuid('resignation_reply_id'),
    /** The outcome proposed or decided, its date (returned on, resignation received on) and HR's note. */
    outcome: text('outcome'),
    outcomeOn: date('outcome_on'),
    note: text('note'),
    proposedBy: uuid('proposed_by').references(() => users.id),
    approvalRequestId: uuid('approval_request_id').references(() => approvalRequests.id),
    exitCaseId: uuid('exit_case_id').references(() => exitCases.id),
    closedOn: date('closed_on'),
    ...scopeColumns(),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('absence_cases_live_uq')
      .on(t.employmentId)
      .where(sql`${t.stage} in (${sql.raw(list(ABSENCE_LIVE_STAGES))})`),
    index('absence_cases_person_idx').on(t.personId),
    check('absence_cases_stage_ck', sql`${t.stage} in (${sql.raw(list(ABSENCE_STAGES))})`),
    check('absence_cases_source_ck', sql`${t.source} in (${sql.raw(list(ABSENCE_SOURCES))})`),
    check(
      'absence_cases_outcome_ck',
      sql`${t.outcome} is null or ${t.outcome} in (${sql.raw(list(ABSENCE_OUTCOMES))})`,
    ),
    check('absence_cases_dates_ck', sql`${t.absentFrom} > ${t.lastAttendedOn}`),
    check(
      'absence_cases_last_day_ck',
      sql`${t.confirmedLastDay} is null or ${t.confirmedLastDay} >= ${t.lastAttendedOn}`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** One notice of a case: the letter of one step. How it was sent is in the dispatches. */
export const absenceNotices = pgTable(
  'absence_notices',
  {
    id: id(),
    orgId: orgRef(),
    caseId: uuid('case_id')
      .notNull()
      .references(() => absenceCases.id),
    personId: personRef(),
    step: integer('step').notNull(),
    template: text('template').notNull(),
    /** `preparing` until the worker has made the letter; `failed`, with why, until HR tries again. */
    status: text('status').notNull().default('preparing'),
    failureReason: text('failure_reason'),
    documentId: uuid('document_id'),
    versionId: uuid('version_id'),
    /** The day the letter was made: it cannot have been sent before. */
    madeOn: date('made_on'),
    /** Set by the first dispatch that counts: posted or handed over, never e-mail. */
    replyDueOn: date('reply_due_on'),
    createdBy: uuid('created_by'),
    ...scopeColumns(),
    ...timestamps(),
  },
  (t) => [
    unique('absence_notices_step_uq').on(t.caseId, t.step),
    check(
      'absence_notices_template_ck',
      sql`${t.template} in (${sql.raw(list(ABSENCE_NOTICE_TEMPLATES))})`,
    ),
    check('absence_notices_status_ck', sql`${t.status} in ('preparing', 'ready', 'failed')`),
    orgIsolation(t.orgId),
  ],
);

/** How and when a notice was sent, to which address. Append-only. */
export const absenceDispatches = pgTable(
  'absence_dispatches',
  {
    id: id(),
    orgId: orgRef(),
    caseId: uuid('case_id')
      .notNull()
      .references(() => absenceCases.id),
    noticeId: uuid('notice_id')
      .notNull()
      .references(() => absenceNotices.id),
    personId: personRef(),
    channel: text('channel').notNull(),
    addressEnc: text('address_enc').notNull(),
    /** The day posted, handed over or queued. */
    sentOn: date('sent_on').notNull(),
    trackingNumber: text('tracking_number'),
    witness: text('witness'),
    proofDocumentId: uuid('proof_document_id'),
    /** For the e-mail channel, how many messages were queued (none: it was not sent). */
    queuedCount: integer('queued_count'),
    /** The file as it was when the sending was recorded. */
    proofVersionId: uuid('proof_version_id'),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('absence_dispatches_case_idx').on(t.caseId),
    check(
      'absence_dispatches_channel_ck',
      sql`${t.channel} in (${sql.raw(list(ABSENCE_CHANNELS))})`,
    ),
    check(
      'absence_dispatches_post_ck',
      sql`${t.channel} <> 'registered_post' or (${t.trackingNumber} is not null and ${t.proofDocumentId} is not null)`,
    ),
    check('absence_dispatches_hand_ck', sql`${t.channel} <> 'by_hand' or ${t.witness} is not null`),
    orgIsolation(t.orgId),
  ],
);

/** A reply of the person, typed by them or recorded by HR with the document. Append-only. */
export const absenceReplies = pgTable(
  'absence_replies',
  {
    id: id(),
    orgId: orgRef(),
    caseId: uuid('case_id')
      .notNull()
      .references(() => absenceCases.id),
    personId: personRef(),
    receivedOn: date('received_on').notNull(),
    way: text('way').notNull(),
    textEnc: text('text_enc').notNull(),
    documentId: uuid('document_id'),
    versionId: uuid('version_id'),
    recordedBy: uuid('recorded_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('absence_replies_case_idx').on(t.caseId),
    check('absence_replies_way_ck', sql`${t.way} in (${sql.raw(list(ABSENCE_REPLY_WAYS))})`),
    orgIsolation(t.orgId),
  ],
);

/** HR's explicit choice of how the person is paid in one pay month while the case is open. */
export const absencePayChoices = pgTable(
  'absence_pay_choices',
  {
    id: id(),
    orgId: orgRef(),
    caseId: uuid('case_id')
      .notNull()
      .references(() => absenceCases.id),
    personId: personRef(),
    /** First day of the pay month. */
    month: date('month').notNull(),
    choice: text('choice').notNull(),
    reason: text('reason').notNull(),
    chosenBy: uuid('chosen_by'),
    status: text('status').notNull().default('pending'),
    approvalRequestId: uuid('approval_request_id').references(() => approvalRequests.id),
    decidedBy: uuid('decided_by'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    ...scopeColumns(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('absence_pay_choices_pending_uq')
      .on(t.caseId, t.month)
      .where(sql`${t.status} = 'pending'`),
    uniqueIndex('absence_pay_choices_approved_uq')
      .on(t.caseId, t.month)
      .where(sql`${t.status} = 'approved'`),
    check(
      'absence_pay_choices_choice_ck',
      sql`${t.choice} in (${sql.raw(list(ABSENCE_PAY_CHOICES))})`,
    ),
    check(
      'absence_pay_choices_status_ck',
      sql`${t.status} in (${sql.raw(list(ABSENCE_PAY_STATUSES))})`,
    ),
    orgIsolation(t.orgId),
  ],
);

/**
 * What became of a registered post: delivered, or returned undelivered, and on which day. One per
 * dispatch, append-only.
 */
export const absenceDeliveries = pgTable(
  'absence_deliveries',
  {
    id: id(),
    orgId: orgRef(),
    caseId: uuid('case_id')
      .notNull()
      .references(() => absenceCases.id),
    dispatchId: uuid('dispatch_id')
      .notNull()
      .references(() => absenceDispatches.id),
    personId: personRef(),
    outcome: text('outcome').$type<AbsenceDeliveryOutcome>().notNull(),
    on: date('on_date').notNull(),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('absence_deliveries_dispatch_uq').on(t.dispatchId),
    check(
      'absence_deliveries_outcome_ck',
      sql`${t.outcome} in (${sql.raw(list(ABSENCE_DELIVERY_OUTCOMES))})`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** The trail of a case: append-only. */
/**
 * A domestic enquiry held on a case, where the company's policy asks for one before services end
 * for abandonment. A record of what a person did and found: the product decides nothing from it.
 * Append-only; the latest one stands.
 */
export const absenceEnquiries = pgTable(
  'absence_enquiries',
  {
    id: id(),
    orgId: orgRef(),
    caseId: uuid('case_id')
      .notNull()
      .references(() => absenceCases.id),
    personId: personRef(),
    heldOn: date('held_on').notNull(),
    heldBy: text('held_by').notNull(),
    attended: boolean('attended').notNull(),
    /** What the person answered, sealed; null when they gave no response. */
    responseEnc: text('response_enc'),
    findingEnc: text('finding_enc').notNull(),
    /** The record of the enquiry. */
    documentId: uuid('document_id').notNull(),
    versionId: uuid('version_id').notNull(),
    chargeSheetDocumentId: uuid('charge_sheet_document_id'),
    chargeSheetVersionId: uuid('charge_sheet_version_id'),
    chargeSheetOn: date('charge_sheet_on'),
    recordedBy: uuid('recorded_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('absence_enquiries_case_idx').on(t.caseId),
    check(
      'absence_enquiries_charge_sheet_ck',
      sql`(${t.chargeSheetDocumentId} is null) = (${t.chargeSheetOn} is null)
        and (${t.chargeSheetDocumentId} is null) = (${t.chargeSheetVersionId} is null)
        and (${t.chargeSheetOn} is null or ${t.chargeSheetOn} <= ${t.heldOn})`,
    ),
    orgIsolation(t.orgId),
  ],
);

export const absenceEvents = pgTable(
  'absence_events',
  {
    id: id(),
    orgId: orgRef(),
    caseId: uuid('case_id')
      .notNull()
      .references(() => absenceCases.id),
    personId: personRef(),
    action: text('action').notNull(),
    actorId: uuid('actor_id'),
    /** Whether only case readers may see the entry (HR's notes and decisions in the making). */
    restricted: boolean('restricted').notNull().default(true),
    comment: text('comment'),
    documentId: uuid('document_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('absence_events_case_idx').on(t.caseId), orgIsolation(t.orgId)],
);

export type AbsenceCaseRow = typeof absenceCases.$inferSelect;
export type AbsenceNoticeRow = typeof absenceNotices.$inferSelect;
export type AbsenceDispatchRow = typeof absenceDispatches.$inferSelect;
export type AbsenceDeliveryRow = typeof absenceDeliveries.$inferSelect;
export type AbsenceReplyRow = typeof absenceReplies.$inferSelect;
export type AbsencePayChoiceRow = typeof absencePayChoices.$inferSelect;
export type AbsenceEventRow = typeof absenceEvents.$inferSelect;

export type ExitCaseRow = typeof exitCases.$inferSelect;
export type ExitCaseChangeRow = typeof exitCaseChanges.$inferSelect;
export type ExitClearanceItemRow = typeof exitClearanceItems.$inferSelect;
export type ExitLetterRow = typeof exitLetters.$inferSelect;
