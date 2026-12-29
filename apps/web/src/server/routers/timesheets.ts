import { z } from 'zod';
import {
  discardCorrection,
  dueTimesheetWeek,
  exportHours,
  getSettings,
  listProjects,
  myWeek,
  openWeek,
  pickerOptions,
  productivity,
  saveProject,
  saveSettings,
  saveWeek,
  startCorrection,
  submitWeek,
  teamWeeks,
  waitingWeeks,
} from '@solarhr/module-timesheets';
import { JOINED_NOTE_MAX } from '@solarhr/module-timesheets/pure';
import { permissionProcedure, router } from '../trpc';

/*
 * Timesheets (WP-23). Every procedure goes through the module's services, which apply permission
 * and scope again; this file only validates the shape of the input. Deciding a week is the
 * approvals router's (`approvals.request.approve|sendBack`), like every other approval.
 */

const id = z.uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const mineProcedure = permissionProcedure('timesheets.week.submit');
const readProcedure = permissionProcedure('timesheets.week.read');
const projectRead = permissionProcedure('timesheets.project.read');
const projectManage = permissionProcedure('timesheets.project.manage');
const settingsManage = permissionProcedure('timesheets.settings.manage');

const entry = z.object({
  date,
  projectCode: z.string().min(1).max(32),
  taskId: id.nullable(),
  minutes: z.number().int().min(1).max(1440),
  // A day that can no longer be changed comes back as shown, with two notes joined; an open day's
  // note is held to the limit by the service, which says so.
  note: z.string().max(JOINED_NOTE_MAX).nullable(),
});
const range = z.object({ from: date.optional(), to: date.optional() }).optional();

const mine = router({
  /** The home's own row, asked for apart from the home itself. */
  home: mineProcedure.query(({ ctx }) => ctx.scope((s) => dueTimesheetWeek(s))),
  week: mineProcedure
    .input(z.object({ weekOf: date.optional() }).optional())
    .query(({ ctx, input }) => ctx.scope((s) => myWeek(s, input ?? {}))),
  save: mineProcedure
    .input(
      z.object({
        weekOf: date,
        entries: z.array(entry).max(200),
        breaks: z.array(z.object({ date, minutes: z.number().int().min(0).max(720) })).max(7),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => saveWeek(s, input))),
  submit: mineProcedure
    .input(z.object({ weekOf: date }))
    .mutation(({ ctx, input }) => ctx.scope((s) => submitWeek(s, input))),
  correct: mineProcedure
    .input(z.object({ weekId: id, reason: z.string().max(500) }))
    .mutation(({ ctx, input }) => ctx.scope((s) => startCorrection(s, input))),
  discard: mineProcedure
    .input(z.object({ weekId: id }))
    .mutation(({ ctx, input }) => ctx.scope((s) => discardCorrection(s, input))),
});

const team = router({
  waiting: readProcedure.query(({ ctx }) => ctx.scope((s) => waitingWeeks(s))),
  weeks: readProcedure
    .input(z.object({ weekOf: date.optional() }).optional())
    .query(({ ctx, input }) => ctx.scope((s) => teamWeeks(s, input ?? {}))),
  week: readProcedure
    .input(z.object({ id }))
    .query(({ ctx, input }) => ctx.scope((s) => openWeek(s, input))),
});

const reports = router({
  productivity: permissionProcedure('timesheets.report.read')
    .input(range)
    .query(({ ctx, input }) => ctx.scope((s) => productivity(s, input ?? {}))),
  export: permissionProcedure('timesheets.export.read')
    .input(range)
    .mutation(({ ctx, input }) => ctx.scope((s) => exportHours(s, input ?? {}))),
});

const projects = router({
  list: projectRead.query(({ ctx }) => ctx.scope((s) => listProjects(s))),
  options: projectManage.query(({ ctx }) => ctx.scope((s) => pickerOptions(s))),
  save: projectManage
    .input(
      z.object({
        code: z.string().min(1).max(32),
        isNew: z.boolean(),
        name: z.string().min(1).max(80),
        startsOn: date,
        endsOn: date.nullable(),
        legalEntityId: id.nullable(),
        clientName: z.string().max(120).nullable(),
        siteName: z.string().max(120).nullable(),
        access: z.enum(['everyone', 'teams', 'closed']),
        teamPositionIds: z.array(id).max(50),
        tasks: z
          .array(z.object({ id: id.optional(), name: z.string().max(80), active: z.boolean() }))
          .max(50),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => saveProject(s, input))),
});

const settings = router({
  get: settingsManage.query(({ ctx }) => ctx.scope((s) => getSettings(s))),
  save: settingsManage
    .input(
      z.object({
        weekStartDay: z.number().int(),
        maxDayMinutes: z.number().int(),
        toleranceMinutes: z.number().int(),
        remindAfterDays: z.number().int(),
        remindApproverAfterDays: z.number().int(),
        fillers: z
          .array(z.object({ kind: z.enum(['department', 'grade', 'position']), targetId: id }))
          .max(500),
      }),
    )
    .mutation(({ ctx, input }) => ctx.scope((s) => saveSettings(s, input))),
});

export const timesheets = router({ mine, team, reports, projects, settings });
