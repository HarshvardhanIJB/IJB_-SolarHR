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
import { approvalRequests } from './approvals';
import { legalEntities, orgs } from './org';
import { people } from './org-structure';

/*
 * Timesheets (WP-23): hours against projects, one week per person, approved through the approval
 * engine. The list of projects is the expense register (`expense_dimensions`, kind `project`);
 * what timesheets need to know about each is kept here by its code. A week is submitted as a
 * version; a correction is the next version, and an approved version is never changed (guards in
 * the migration).
 */

const orgRef = () =>
  uuid('org_id')
    .notNull()
    .references(() => orgs.id);
const personRef = () =>
  uuid('person_id')
    .notNull()
    .references(() => people.id);

export const TIMESHEET_FILLER_KINDS = ['department', 'grade', 'position'] as const;
export const TIMESHEET_ACCESS_VALUES = ['everyone', 'teams', 'closed'] as const;
export const TIMESHEET_STATUS_VALUES = [
  'draft',
  'submitted',
  'sent_back',
  'rejected',
  'approved',
] as const;
export const TIMESHEET_VERSION_STATUS_VALUES = [...TIMESHEET_STATUS_VALUES, 'superseded'] as const;
export const TIMESHEET_REMINDER_KINDS = ['not_submitted', 'waiting', 'closed'] as const;

const list = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(', '));

/** One row per organisation: how a week is laid out and when reminders go. */
export const timesheetSettings = pgTable(
  'timesheet_settings',
  {
    id: id(),
    orgId: orgRef(),
    /** Monday = 1 … Sunday = 7. */
    weekStartDay: integer('week_start_day').notNull(),
    maxDayMinutes: integer('max_day_minutes').notNull(),
    toleranceMinutes: integer('tolerance_minutes').notNull(),
    /** Days after a week ends before someone who has not submitted it is reminded. */
    remindAfterDays: integer('remind_after_days').notNull(),
    /** Days a submitted week waits before its approver is reminded. */
    remindApproverAfterDays: integer('remind_approver_after_days').notNull(),
    /** When the reminder job last read the weeks a period had closed. Nothing depends on it. */
    closedSweptAt: timestamp('closed_swept_at', { withTimezone: true }),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('timesheet_settings_org_uq').on(t.orgId),
    check('timesheet_settings_day_ck', sql`${t.weekStartDay} between 1 and 7`),
    check('timesheet_settings_max_ck', sql`${t.maxDayMinutes} between 60 and 1440`),
    check('timesheet_settings_tolerance_ck', sql`${t.toleranceMinutes} between 0 and 1440`),
    check(
      'timesheet_settings_remind_ck',
      sql`${t.remindAfterDays} between 0 and 30 and ${t.remindApproverAfterDays} between 0 and 30`,
    ),
    orgIsolation(t.orgId),
  ],
);

/** Who fills timesheets: a department, a grade or one seat. No row, nobody. */
export const timesheetFillers = pgTable(
  'timesheet_fillers',
  {
    id: id(),
    orgId: orgRef(),
    kind: text('kind').notNull(),
    targetId: uuid('target_id').notNull(),
    createdBy: uuid('created_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('timesheet_fillers_uq').on(t.orgId, t.kind, t.targetId),
    check('timesheet_fillers_kind_ck', sql`${t.kind} in (${list(TIMESHEET_FILLER_KINDS)})`),
    orgIsolation(t.orgId),
  ],
);

/** What timesheets know about a project of the expense register. No row: open to everyone. */
export const timesheetProjects = pgTable(
  'timesheet_projects',
  {
    id: id(),
    orgId: orgRef(),
    projectCode: text('project_code').notNull(),
    legalEntityId: uuid('legal_entity_id').references(() => legalEntities.id),
    clientName: text('client_name'),
    siteName: text('site_name'),
    access: text('access').notNull().default('everyone'),
    /** For `teams`: the seats whose holder and everyone below may log. */
    teamPositionIds: uuid('team_position_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('timesheet_projects_code_uq').on(t.orgId, t.projectCode),
    check('timesheet_projects_access_ck', sql`${t.access} in (${list(TIMESHEET_ACCESS_VALUES)})`),
    orgIsolation(t.orgId),
  ],
);

export const timesheetProjectTasks = pgTable(
  'timesheet_project_tasks',
  {
    id: id(),
    orgId: orgRef(),
    projectCode: text('project_code').notNull(),
    name: text('name').notNull(),
    active: boolean('active').notNull().default(true),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('timesheet_project_tasks_uq').on(t.orgId, t.projectCode, t.name),
    orgIsolation(t.orgId),
  ],
);

/** One person's week. The hours live in its versions. */
export const timesheetWeeks = pgTable(
  'timesheet_weeks',
  {
    id: id(),
    orgId: orgRef(),
    personId: personRef(),
    weekStart: date('week_start').notNull(),
    weekEnd: date('week_end').notNull(),
    /** Scope columns, copied from the seat held in the week. */
    legalEntityId: uuid('legal_entity_id'),
    departmentId: uuid('department_id'),
    /** The status of the latest version. */
    status: text('status').notNull().default('draft'),
    currentVersion: integer('current_version').notNull().default(1),
    /** The version that counts in reports; null until one is approved. */
    approvedVersion: integer('approved_version'),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('timesheet_weeks_person_week_uq').on(t.orgId, t.personId, t.weekStart),
    index('timesheet_weeks_start_idx').on(t.orgId, t.weekStart),
    check('timesheet_weeks_status_ck', sql`${t.status} in (${list(TIMESHEET_STATUS_VALUES)})`),
    check('timesheet_weeks_dates_ck', sql`${t.weekEnd} >= ${t.weekStart}`),
    orgIsolation(t.orgId),
  ],
);

export const timesheetVersions = pgTable(
  'timesheet_versions',
  {
    id: id(),
    orgId: orgRef(),
    weekId: uuid('week_id')
      .notNull()
      .references(() => timesheetWeeks.id),
    personId: personRef(),
    version: integer('version').notNull(),
    status: text('status').notNull().default('draft'),
    /** Why an approved week is being corrected (from version 2). */
    correctionReason: text('correction_reason'),
    approvalRequestId: uuid('approval_request_id').references(() => approvalRequests.id),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    /** The organisation's date of the submission. */
    submittedOn: date('submitted_on'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    decisionComment: text('decision_comment'),
    totalMinutes: integer('total_minutes').notNull().default(0),
    /** The lines and breaks as they were last sent: what a send-back keeps for days since closed. */
    sent: jsonb('sent').$type<{
      entries: {
        date: string;
        projectCode: string;
        taskId: string | null;
        minutes: number;
        note: string | null;
        leftOut: boolean;
      }[];
      breaks: { date: string; minutes: number }[];
      /** Hours typed on a day that closed before they were sent, beyond what was sent. */
      unsent?: {
        date: string;
        projectCode: string;
        taskId: string | null;
        minutes: number;
        note: string | null;
        leftOut: boolean;
      }[];
    }>(),
    ...makers(),
    ...timestamps(),
  },
  (t) => [
    unique('timesheet_versions_uq').on(t.weekId, t.version),
    uniqueIndex('timesheet_versions_open_uq')
      .on(t.weekId)
      .where(sql`status in ('draft', 'submitted', 'sent_back')`),
    check(
      'timesheet_versions_status_ck',
      sql`${t.status} in (${list(TIMESHEET_VERSION_STATUS_VALUES)})`,
    ),
    orgIsolation(t.orgId),
  ],
);

export const timesheetEntries = pgTable(
  'timesheet_entries',
  {
    id: id(),
    orgId: orgRef(),
    versionId: uuid('version_id')
      .notNull()
      .references(() => timesheetVersions.id),
    personId: personRef(),
    workDate: date('work_date').notNull(),
    projectCode: text('project_code').notNull(),
    taskId: uuid('task_id').references(() => timesheetProjectTasks.id),
    minutes: integer('minutes').notNull(),
    note: text('note'),
    /** Its day closed before the hours were sent: kept, shown, and counted nowhere. */
    leftOut: boolean('left_out').notNull().default(false),
  },
  (t) => [
    unique('timesheet_entries_line_uq')
      .on(t.versionId, t.workDate, t.projectCode, t.taskId)
      .nullsNotDistinct(),
    index('timesheet_entries_person_date_idx').on(t.orgId, t.personId, t.workDate),
    check('timesheet_entries_minutes_ck', sql`${t.minutes} between 1 and 1440`),
    orgIsolation(t.orgId),
  ],
);

export const timesheetBreaks = pgTable(
  'timesheet_breaks',
  {
    id: id(),
    orgId: orgRef(),
    versionId: uuid('version_id')
      .notNull()
      .references(() => timesheetVersions.id),
    personId: personRef(),
    workDate: date('work_date').notNull(),
    minutes: integer('minutes').notNull(),
  },
  (t) => [
    unique('timesheet_breaks_day_uq').on(t.versionId, t.workDate),
    check('timesheet_breaks_minutes_ck', sql`${t.minutes} between 0 and 720`),
    orgIsolation(t.orgId),
  ],
);

/** What the reminder job has already said, so it says each thing once. Insert-only. */
export const timesheetReminders = pgTable(
  'timesheet_reminders',
  {
    id: id(),
    orgId: orgRef(),
    kind: text('kind').notNull(),
    personId: personRef(),
    weekStart: date('week_start').notNull(),
    recipientUserId: uuid('recipient_user_id').notNull(),
    /** Tells apart two things to say about one week: for `waiting`, the version and when it was sent. */
    ref: text('ref').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('timesheet_reminders_uq').on(
      t.orgId,
      t.kind,
      t.personId,
      t.weekStart,
      t.recipientUserId,
      t.ref,
    ),
    check('timesheet_reminders_kind_ck', sql`${t.kind} in (${list(TIMESHEET_REMINDER_KINDS)})`),
    orgIsolation(t.orgId),
  ],
);
