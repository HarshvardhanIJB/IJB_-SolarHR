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
} from 'drizzle-orm/pg-core';
import { id, makers, orgIsolation, timestamps } from './_shared';
import { orgs } from './org';
import { people, positions } from './org-structure';

/*
 * Learning and skills (WP-52). Catalogues (skills, certification types, trainings) are data HR
 * edits. What a person proposes is confirmed by a second user; what HR or a manager records for
 * them counts at once. Nobody confirms their own (a trigger in the migration holds that). A rule says who must
 * take a training and by when; the assignment job turns rules into one row per person, training and
 * cycle. An assignment's state (assigned, due, done, overdue) is worked out from its dates and is
 * never stored. Sessions, courses and assessments complete assignments.
 */

const orgRef = () =>
  uuid('org_id')
    .notNull()
    .references(() => orgs.id);
/** A person's rows go with the person (other packages' test clean-ups delete people). */
const personRef = (name = 'person_id') =>
  uuid(name)
    .notNull()
    .references(() => people.id, { onDelete: 'cascade' });
const idList = (name: string) =>
  jsonb(name)
    .$type<string[]>()
    .notNull()
    .default(sql`'[]'::jsonb`);
const list = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(', '));

export const LEARNING_RECORD_STATUSES = [
  'proposed',
  'confirmed',
  'rejected',
  'superseded',
  'withdrawn',
] as const;
export const TRAINING_CATEGORIES = [
  'safety',
  'posh',
  'technical',
  'compliance',
  'induction',
  'other',
] as const;
export const ASSIGNMENT_SOURCES = ['rule', 'manual'] as const;
export const COMPLETION_KINDS = ['session', 'course', 'assessment', 'recorded'] as const;
export const SESSION_MODES = ['classroom', 'online'] as const;
export const SESSION_STATUSES = ['scheduled', 'completed', 'cancelled'] as const;
export const NOMINATION_STATUSES = ['nominated', 'withdrawn'] as const;
export const ATTENDANCE_MARKS = ['attended', 'absent'] as const;
export const COURSE_ITEM_KINDS = ['link', 'document', 'video_link', 'video_file'] as const;
export const REMINDER_SUBJECTS = ['certification', 'assignment'] as const;

/** One row per organisation: the day counts reminders and states are worked out from. */
export const learningSettings = pgTable(
  'learning_settings',
  {
    id: id(),
    orgId: orgRef(),
    /** Days before a certificate expires at which the person and their manager are reminded. */
    certReminderDays: jsonb('cert_reminder_days').$type<number[]>().notNull(),
    /** An open assignment is "due" from this many days before its due date. */
    dueSoonDays: integer('due_soon_days').notNull(),
    /** A repeating training is assigned again this many days before it falls due. */
    renewalLeadDays: integer('renewal_lead_days').notNull(),
    /** An overdue assignment is chased again every this many days. */
    overdueRepeatDays: integer('overdue_repeat_days').notNull(),
    /** How long an earlier session can still be counted, for a training no rule repeats. */
    creditMonths: integer('credit_months').notNull().default(12),
    /** Names of the skill levels, lowest first; a level is a position in this list (from 1). */
    skillLevels: jsonb('skill_levels').$type<string[]>().notNull(),
    ...timestamps(),
    ...makers(),
  },
  (t) => [unique('learning_settings_org_uq').on(t.orgId), orgIsolation(t.orgId)],
);

export const learningSkills = pgTable(
  'learning_skills',
  {
    id: id(),
    orgId: orgRef(),
    name: text('name').notNull(),
    category: text('category').notNull().default(''),
    description: text('description').notNull().default(''),
    active: boolean('active').notNull().default(true),
    ...timestamps(),
    ...makers(),
  },
  (t) => [
    uniqueIndex('learning_skills_name_uq').on(t.orgId, sql`lower(${t.name})`),
    orgIsolation(t.orgId),
  ],
);

export const learningCertificationTypes = pgTable(
  'learning_certification_types',
  {
    id: id(),
    orgId: orgRef(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    defaultIssuer: text('default_issuer').notNull().default(''),
    /** Suggested life of a certificate; the certificate's own expiry date is what counts. */
    validityMonths: integer('validity_months'),
    safetyCritical: boolean('safety_critical').notNull().default(false),
    requiresDocument: boolean('requires_document').notNull().default(true),
    active: boolean('active').notNull().default(true),
    ...timestamps(),
    ...makers(),
  },
  (t) => [
    uniqueIndex('learning_certification_types_name_uq').on(t.orgId, sql`lower(${t.name})`),
    check(
      'learning_certification_types_validity',
      sql`${t.validityMonths} is null or ${t.validityMonths} > 0`,
    ),
    orgIsolation(t.orgId),
  ],
);

export const learningPersonSkills = pgTable(
  'learning_person_skills',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    skillId: uuid('skill_id')
      .notNull()
      .references(() => learningSkills.id),
    level: integer('level').notNull(),
    note: text('note').notNull().default(''),
    status: text('status').notNull().default('proposed'),
    proposedBy: uuid('proposed_by').notNull(),
    decidedBy: uuid('decided_by'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    decisionNote: text('decision_note').notNull().default(''),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('learning_person_skills_confirmed_uq')
      .on(t.orgId, t.personId, t.skillId)
      .where(sql`${t.status} = 'confirmed'`),
    uniqueIndex('learning_person_skills_proposed_uq')
      .on(t.orgId, t.personId, t.skillId)
      .where(sql`${t.status} = 'proposed'`),
    index('learning_person_skills_person_idx').on(t.orgId, t.personId),
    check('learning_person_skills_status', sql`${t.status} in (${list(LEARNING_RECORD_STATUSES)})`),
    check('learning_person_skills_level', sql`${t.level} > 0`),
    check(
      'learning_person_skills_decided',
      sql`${t.status} <> 'confirmed' or ${t.decidedBy} is not null`,
    ),
    orgIsolation(t.orgId),
  ],
);

export const learningPersonCertifications = pgTable(
  'learning_person_certifications',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    certificationTypeId: uuid('certification_type_id')
      .notNull()
      .references(() => learningCertificationTypes.id),
    issuer: text('issuer').notNull(),
    certificateNumber: text('certificate_number').notNull().default(''),
    issuedOn: date('issued_on').notNull(),
    expiresOn: date('expires_on'),
    /** The certificate itself, in the document store. */
    documentId: uuid('document_id'),
    status: text('status').notNull().default('proposed'),
    proposedBy: uuid('proposed_by').notNull(),
    decidedBy: uuid('decided_by'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    decisionNote: text('decision_note').notNull().default(''),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('learning_person_certifications_confirmed_uq')
      .on(t.orgId, t.personId, t.certificationTypeId)
      .where(sql`${t.status} = 'confirmed'`),
    uniqueIndex('learning_person_certifications_proposed_uq')
      .on(t.orgId, t.personId, t.certificationTypeId)
      .where(sql`${t.status} = 'proposed'`),
    index('learning_person_certifications_expiry_idx').on(t.orgId, t.status, t.expiresOn),
    check(
      'learning_person_certifications_status',
      sql`${t.status} in (${list(LEARNING_RECORD_STATUSES)})`,
    ),
    check(
      'learning_person_certifications_dates',
      sql`${t.expiresOn} is null or ${t.expiresOn} >= ${t.issuedOn}`,
    ),
    check(
      'learning_person_certifications_decided',
      sql`${t.status} <> 'confirmed' or ${t.decidedBy} is not null`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** What a seat asks of whoever holds it: a valid certificate, or a skill at a level or above. */
export const learningRequirements = pgTable(
  'learning_requirements',
  {
    id: id(),
    orgId: orgRef(),
    positionId: uuid('position_id')
      .notNull()
      .references(() => positions.id, { onDelete: 'cascade' }),
    certificationTypeId: uuid('certification_type_id').references(
      () => learningCertificationTypes.id,
    ),
    skillId: uuid('skill_id').references(() => learningSkills.id),
    minLevel: integer('min_level'),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    ...timestamps(),
    ...makers(),
  },
  (t) => [
    index('learning_requirements_position_idx').on(t.orgId, t.positionId),
    check(
      'learning_requirements_one_thing',
      sql`(${t.certificationTypeId} is null) <> (${t.skillId} is null) and ((${t.skillId} is null) = (${t.minLevel} is null))`,
    ),
    orgIsolation(t.orgId),
  ],
);

export const learningTrainings = pgTable(
  'learning_trainings',
  {
    id: id(),
    orgId: orgRef(),
    name: text('name').notNull(),
    category: text('category').notNull().default('other'),
    description: text('description').notNull().default(''),
    active: boolean('active').notNull().default(true),
    ...timestamps(),
    ...makers(),
  },
  (t) => [
    uniqueIndex('learning_trainings_name_uq').on(t.orgId, sql`lower(${t.name})`),
    check('learning_trainings_category', sql`${t.category} in (${list(TRAINING_CATEGORIES)})`),
    orgIsolation(t.orgId),
  ],
);

/** The content of a training that can be taken on screen. */
export const learningCourseItems = pgTable(
  'learning_course_items',
  {
    id: id(),
    orgId: orgRef(),
    trainingId: uuid('training_id')
      .notNull()
      .references(() => learningTrainings.id),
    sortOrder: integer('sort_order').notNull().default(0),
    kind: text('kind').notNull(),
    title: text('title').notNull(),
    url: text('url'),
    documentId: uuid('document_id'),
    /** An uploaded video's key in the object store (videos are not a document type). */
    storageKey: text('storage_key'),
    mediaType: text('media_type'),
    active: boolean('active').notNull().default(true),
    ...timestamps(),
    ...makers(),
  },
  (t) => [
    index('learning_course_items_training_idx').on(t.orgId, t.trainingId),
    check('learning_course_items_kind', sql`${t.kind} in (${list(COURSE_ITEM_KINDS)})`),
    orgIsolation(t.orgId),
  ],
);

export const learningItemProgress = pgTable(
  'learning_item_progress',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    itemId: uuid('item_id')
      .notNull()
      .references(() => learningCourseItems.id),
    /** The assignment in hand when it was finished: a repeated training starts afresh. */
    assignmentId: uuid('assignment_id').references(() => learningAssignments.id),
    completedAt: timestamp('completed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('learning_item_progress_uq').on(t.orgId, t.personId, t.itemId),
    orgIsolation(t.orgId),
  ],
);

/** Who must take a training, by when and how often. A change is a new row; the old one is ended. */
export const learningRules = pgTable(
  'learning_rules',
  {
    id: id(),
    orgId: orgRef(),
    name: text('name').notNull(),
    trainingId: uuid('training_id')
      .notNull()
      .references(() => learningTrainings.id),
    /** An empty list does not filter. Lists of different kinds must all match. */
    gradeIds: idList('grade_ids'),
    departmentIds: idList('department_ids'),
    positionIds: idList('position_ids'),
    locationIds: idList('location_ids'),
    legalEntityIds: idList('legal_entity_ids'),
    /** Only people who join on or after the rule starts. */
    joinersOnly: boolean('joiners_only').notNull().default(false),
    /** "Joiners" are people who join from this day: kept when a rule is changed. */
    joinersFrom: date('joiners_from').notNull(),
    /** Days from assignment to the due date. */
    dueDays: integer('due_days').notNull(),
    /** For someone who joins after the rule starts: days from the joining date (else dueDays). */
    joinerDueDays: integer('joiner_due_days'),
    repeatMonths: integer('repeat_months'),
    effectiveFrom: date('effective_from').notNull(),
    effectiveTo: date('effective_to'),
    ...timestamps(),
    ...makers(),
  },
  (t) => [
    check(
      'learning_rules_days',
      sql`${t.dueDays} >= 0 and (${t.joinerDueDays} is null or ${t.joinerDueDays} >= 0) and (${t.repeatMonths} is null or ${t.repeatMonths} > 0)`,
    ),
    orgIsolation(t.orgId),
  ],
);

export const learningAssignments = pgTable(
  'learning_assignments',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    trainingId: uuid('training_id')
      .notNull()
      .references(() => learningTrainings.id),
    ruleId: uuid('rule_id').references(() => learningRules.id),
    source: text('source').notNull(),
    cycle: integer('cycle').notNull().default(1),
    assignedOn: date('assigned_on').notNull(),
    dueOn: date('due_on').notNull(),
    completedOn: date('completed_on'),
    completionKind: text('completion_kind'),
    /** The session, attempt or item that completed it. */
    completionRef: uuid('completion_ref'),
    cancelledOn: date('cancelled_on'),
    /** Why it was cancelled: the person left, no rule asks, taken back by hand, or folded into a later round. */
    cancelledWhy: text('cancelled_why'),
    /** Attempts at the assessment granted to this person on top of its limit. */
    extraAttempts: integer('extra_attempts').notNull().default(0),
    /** Who assigned it by hand; null for the job. */
    assignedBy: uuid('assigned_by'),
    ...timestamps(),
  },
  (t) => [
    unique('learning_assignments_cycle_uq').on(t.orgId, t.personId, t.trainingId, t.cycle),
    index('learning_assignments_open_idx').on(t.orgId, t.completedOn, t.cancelledOn, t.dueOn),
    check('learning_assignments_source', sql`${t.source} in (${list(ASSIGNMENT_SOURCES)})`),
    check(
      'learning_assignments_completion',
      sql`(${t.completedOn} is null) = (${t.completionKind} is null) and (${t.completionKind} is null or ${t.completionKind} in (${list(COMPLETION_KINDS)}))`,
    ),
    orgIsolation(t.orgId),
  ],
);

export const learningSessions = pgTable(
  'learning_sessions',
  {
    id: id(),
    orgId: orgRef(),
    trainingId: uuid('training_id')
      .notNull()
      .references(() => learningTrainings.id),
    mode: text('mode').notNull(),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
    /** A colleague who runs it; an outside trainer is named in trainerName. */
    trainerPersonId: uuid('trainer_person_id').references(() => people.id, {
      onDelete: 'set null',
    }),
    trainerName: text('trainer_name').notNull().default(''),
    place: text('place').notNull().default(''),
    link: text('link').notNull().default(''),
    seats: integer('seats').notNull(),
    status: text('status').notNull().default('scheduled'),
    ...timestamps(),
    ...makers(),
  },
  (t) => [
    index('learning_sessions_start_idx').on(t.orgId, t.startsAt),
    check('learning_sessions_mode', sql`${t.mode} in (${list(SESSION_MODES)})`),
    check('learning_sessions_status', sql`${t.status} in (${list(SESSION_STATUSES)})`),
    check('learning_sessions_times', sql`${t.endsAt} > ${t.startsAt}`),
    check('learning_sessions_seats', sql`${t.seats} > 0`),
    orgIsolation(t.orgId),
  ],
);

export const learningNominations = pgTable(
  'learning_nominations',
  {
    id: id(),
    orgId: orgRef(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => learningSessions.id),
    personId: personRef(),
    status: text('status').notNull().default('nominated'),
    nominatedBy: uuid('nominated_by').notNull(),
    attendance: text('attendance'),
    markedBy: uuid('marked_by'),
    markedAt: timestamp('marked_at', { withTimezone: true }),
    ...timestamps(),
  },
  (t) => [
    unique('learning_nominations_uq').on(t.orgId, t.sessionId, t.personId),
    check('learning_nominations_status', sql`${t.status} in (${list(NOMINATION_STATUSES)})`),
    check(
      'learning_nominations_attendance',
      sql`${t.attendance} is null or ${t.attendance} in (${list(ATTENDANCE_MARKS)})`,
    ),
    orgIsolation(t.orgId),
  ],
);

export const learningFeedback = pgTable(
  'learning_feedback',
  {
    id: id(),
    orgId: orgRef(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => learningSessions.id),
    personId: personRef(),
    rating: integer('rating').notNull(),
    comment: text('comment').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('learning_feedback_uq').on(t.orgId, t.sessionId, t.personId),
    check('learning_feedback_rating', sql`${t.rating} between 1 and 5`),
    orgIsolation(t.orgId),
  ],
);

/** A learning plan: the trainings suggested for a grade or a seat. */
export const learningPlans = pgTable(
  'learning_plans',
  {
    id: id(),
    orgId: orgRef(),
    name: text('name').notNull(),
    gradeIds: idList('grade_ids'),
    positionIds: idList('position_ids'),
    trainingIds: idList('training_ids'),
    active: boolean('active').notNull().default(true),
    ...timestamps(),
    ...makers(),
  },
  (t) => [
    uniqueIndex('learning_plans_name_uq').on(t.orgId, sql`lower(${t.name})`),
    orgIsolation(t.orgId),
  ],
);

export const learningAssessments = pgTable(
  'learning_assessments',
  {
    id: id(),
    orgId: orgRef(),
    trainingId: uuid('training_id')
      .notNull()
      .references(() => learningTrainings.id),
    passPercent: integer('pass_percent').notNull(),
    attemptsAllowed: integer('attempts_allowed').notNull(),
    active: boolean('active').notNull().default(true),
    ...timestamps(),
    ...makers(),
  },
  (t) => [
    unique('learning_assessments_training_uq').on(t.orgId, t.trainingId),
    check('learning_assessments_pass', sql`${t.passPercent} between 1 and 100`),
    check('learning_assessments_attempts', sql`${t.attemptsAllowed} > 0`),
    orgIsolation(t.orgId),
  ],
);

/** A question as the person taking it may see it. The right answers are in another table. */
export const learningQuestions = pgTable(
  'learning_questions',
  {
    id: id(),
    orgId: orgRef(),
    assessmentId: uuid('assessment_id')
      .notNull()
      .references(() => learningAssessments.id),
    sortOrder: integer('sort_order').notNull().default(0),
    text: text('text').notNull(),
    options: jsonb('options').$type<{ id: string; text: string }[]>().notNull(),
    /** More than one option may be right: the screen shows tick boxes. */
    multiple: boolean('multiple').notNull().default(false),
    active: boolean('active').notNull().default(true),
    ...timestamps(),
    ...makers(),
  },
  (t) => [
    index('learning_questions_assessment_idx').on(t.orgId, t.assessmentId),
    orgIsolation(t.orgId),
  ],
);

export const learningQuestionKeys = pgTable(
  'learning_question_keys',
  {
    id: id(),
    orgId: orgRef(),
    questionId: uuid('question_id')
      .notNull()
      .references(() => learningQuestions.id),
    correct: jsonb('correct').$type<string[]>().notNull(),
    ...timestamps(),
    ...makers(),
  },
  (t) => [unique('learning_question_keys_uq').on(t.orgId, t.questionId), orgIsolation(t.orgId)],
);

export const learningAttempts = pgTable(
  'learning_attempts',
  {
    id: id(),
    orgId: orgRef(),
    assessmentId: uuid('assessment_id')
      .notNull()
      .references(() => learningAssessments.id),
    personId: personRef(),
    attemptNo: integer('attempt_no').notNull(),
    /** The assignment the attempt counts against: a repeated training starts afresh. */
    assignmentId: uuid('assignment_id').references(() => learningAssignments.id),
    /** The questions asked, so a later change to the bank does not change what was marked. */
    questionIds: idList('question_ids'),
    answers: jsonb('answers').$type<Record<string, string[]>>(),
    scorePercent: integer('score_percent'),
    passed: boolean('passed'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    /** The certificate of a pass, drawn by the worker. */
    certificateDocumentId: uuid('certificate_document_id'),
  },
  (t) => [
    unique('learning_attempts_uq').on(t.orgId, t.assessmentId, t.personId, t.attemptNo),
    orgIsolation(t.orgId),
  ],
);

/** One row per reminder sent; the unique key is the claim, so a repeat run sends nothing. */
export const learningReminders = pgTable(
  'learning_reminders',
  {
    id: id(),
    orgId: orgRef(),
    subjectType: text('subject_type').notNull(),
    subjectId: uuid('subject_id').notNull(),
    /** Days before the date; 0 the day itself; negative numbers after it. */
    threshold: integer('threshold').notNull(),
    /** The expiry or due date it was about: a new date is chased again. */
    forDate: date('for_date').notNull(),
    sentOn: date('sent_on').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('learning_reminders_uq').on(t.orgId, t.subjectType, t.subjectId, t.threshold, t.forDate),
    check('learning_reminders_subject', sql`${t.subjectType} in (${list(REMINDER_SUBJECTS)})`),
    orgIsolation(t.orgId),
  ],
);
