import { and, eq } from '@solarhr/db/orm';
import { people, timesheetWeeks, users } from '@solarhr/db';
import {
  addDays,
  myWeek,
  orgSettings,
  saveWeek,
  startCorrection,
  submitWeek,
  weekRange,
  type EntryInput,
  type WeekView,
} from '@solarhr/module-timesheets';
import type { StoryContext, Tally } from '../context';
import { DEMO_DOMAIN } from '../context';
import { part, type Chapter } from './shared';

/*
 * Timesheets: the weeks of the demo sign-ins who are asked to fill one (engineering), so their own
 * screen, the manager's team page and the hours report show how they look in use. Everything goes
 * through the module's services as the person named. The last five finished weeks are logged against
 * the two demo sites; the newest of the employee's and the manager's wait for a decision, and the
 * employee has one correction waiting where the week's days are still open.
 *
 * Closing an attendance period locks its days, so the time chapter calls `logWeeks` before it closes
 * one, and this chapter fills the weeks that are still open afterwards. A week that exists is left
 * as it is, apart from approving what has since stopped being the newest.
 */

/** Who fills a timesheet among the sign-ins, and who decides it. */
const WEEKS: readonly { who: string; approver: string; newestWaits: boolean }[] = [
  { who: 'employee', approver: 'manager', newestWaits: true },
  { who: 'interviewer', approver: 'manager', newestWaits: false },
  { who: 'manager', approver: 'director', newestWaits: true },
];
const BACK = 5;

const NOTES = [
  'Array layout and string sizing',
  'Cable schedule checked with the site team',
  'Drawings revised after the site survey',
];

/** The hours of a week that is not yet written: what was worked, or the shift where nothing says. */
function hoursFor(view: WeekView, shortDay: boolean): EntryInput[] {
  const open = view.days.filter((d) => d.editable && d.availableMinutes > 0);
  const entries: EntryInput[] = [];
  open.forEach((day, i) => {
    if (day.workedMinutes === 0) return;
    const base = day.workedMinutes ?? day.availableMinutes;
    let minutes = Math.round(Math.min(base, day.availableMinutes + 60) / 30) * 30;
    // One day short of attendance, so the flag shows.
    if (shortDay && i === 1) minutes = Math.max(60, minutes - 180);
    const main = view.projects.find((p) => p.code === (i % 3 === 2 ? 'SITE-BETA' : 'SITE-ALPHA'));
    const other = view.projects.find((p) => p.code !== main?.code && p.dates.includes(day.date));
    if (!main || !main.dates.includes(day.date) || minutes < 60) return;
    const second = other && i % 2 === 0 ? 90 : 0;
    const task = main.tasks[i % Math.max(1, main.tasks.length)];
    entries.push({
      date: day.date,
      projectCode: main.code,
      taskId: task?.id ?? null,
      minutes: minutes - second,
      note: i === 0 ? NOTES[minutes % NOTES.length]! : null,
    });
    if (other && second > 0) {
      entries.push({
        date: day.date,
        projectCode: other.code,
        taskId: null,
        minutes: second,
        note: null,
      });
    }
  });
  return entries;
}

/** The first day of each of the last finished weeks, newest first. */
async function finishedWeeks(ctx: StoryContext): Promise<{ from: string; to: string }[]> {
  const settings = await ctx.asSystem((s) => orgSettings(s));
  let week = weekRange(ctx.today, settings.weekStartDay);
  const out: { from: string; to: string }[] = [];
  for (let i = 0; i < BACK; i += 1) {
    week = weekRange(addDays(week.from, -1), settings.weekStartDay);
    out.push(week);
  }
  return out;
}

async function personOf(ctx: StoryContext, key: string): Promise<string | null> {
  const [row] = await ctx.db
    .select({ id: people.id })
    .from(people)
    .innerJoin(users, eq(users.id, people.userId))
    .where(and(eq(people.orgId, ctx.orgId), eq(users.email, `${key}@${DEMO_DOMAIN}`)));
  return row?.id ?? null;
}

/**
 * Writes the finished weeks that touch the days `from`..`to` and do not exist yet, and decides
 * them. Called before an attendance period closes, and again for the weeks still open.
 */
export async function logWeeks(
  ctx: StoryContext,
  tally: Tally,
  range: { from: string; to: string },
): Promise<void> {
  const weeks = await finishedWeeks(ctx);
  // Submitted on the Monday after the week, never later than the story's now.
  const sentAt = (end: string) => {
    const at = ctx.clock.at(addDays(end, 1), '10:00');
    return at < ctx.clock.now ? at : ctx.clock.now;
  };
  for (const { who, approver, newestWaits } of WEEKS) {
    if (!(await ctx.hasUser(who))) continue;
    const personId = await personOf(ctx, who);
    if (!personId) continue;
    for (const [index, week] of [...weeks.entries()].reverse()) {
      if (week.to < range.from || week.from > range.to) continue;
      await part(tally, `the timesheet of the ${who} for the week of ${week.from}`, async () => {
        const [have] = await ctx.db
          .select({ id: timesheetWeeks.id, status: timesheetWeeks.status })
          .from(timesheetWeeks)
          .where(
            and(
              eq(timesheetWeeks.orgId, ctx.orgId),
              eq(timesheetWeeks.personId, personId),
              eq(timesheetWeeks.weekStart, week.from),
            ),
          );
        const waits = newestWaits && index === 0;
        const at = sentAt(week.to);
        if (have) {
          tally.add('weeks kept');
          if (have.status !== 'submitted' || waits) return;
          const view = await ctx.as(who, (s) => myWeek(s, { weekOf: week.from }, { now: at }));
          // A correction stays waiting: it is there to be read.
          if (view.version === 1 && view.approvalRequestId) {
            await ctx.approve(view.approvalRequestId, approver, ctx.clock.now);
          }
          return;
        }
        const view = await ctx.as(who, (s) => myWeek(s, { weekOf: week.from }, { now: at }));
        const entries = hoursFor(view, who === 'employee' && index === 0);
        if (entries.length === 0) return;
        const breaks = [...new Set(entries.map((e) => e.date))].map((date) => ({
          date,
          minutes: 30,
        }));
        await ctx.as(who, (s) => saveWeek(s, { weekOf: week.from, entries, breaks }, { now: at }));
        const sent = await ctx.as(who, (s) => submitWeek(s, { weekOf: week.from }, { now: at }));
        tally.add('weeks added');
        if (!waits) await ctx.approve(sent.approvalRequestId!, approver, at);
      });
    }
  }
}

/** One correction by the employee, waiting for the manager, on a week whose days are still open. */
async function correction(ctx: StoryContext, tally: Tally): Promise<void> {
  if (!(await ctx.hasUser('employee'))) return;
  const personId = await personOf(ctx, 'employee');
  if (!personId) return;
  const rows = await ctx.db
    .select({ version: timesheetWeeks.currentVersion })
    .from(timesheetWeeks)
    .where(and(eq(timesheetWeeks.orgId, ctx.orgId), eq(timesheetWeeks.personId, personId)));
  if (rows.some((r) => r.version > 1)) return;
  const at = ctx.clock.now;
  for (const week of await finishedWeeks(ctx)) {
    const view = await ctx.as('employee', (s) => myWeek(s, { weekOf: week.from }, { now: at }));
    if (view.status !== 'approved' || !view.weekId || !view.canCorrect) continue;
    // An open day with enough on the first site to move two hours to the second.
    const line = view.entries.find(
      (e) =>
        e.projectCode === 'SITE-ALPHA' &&
        e.minutes > 120 &&
        view.days.some((d) => d.date === e.date && !d.locked),
    );
    if (!line) continue;
    const already = view.entries.find((e) => e.date === line.date && e.projectCode === 'SITE-BETA');
    const entries = [
      ...view.entries.filter((e) => e !== line && e !== already),
      { ...line, minutes: line.minutes - 120 },
      {
        date: line.date,
        projectCode: 'SITE-BETA',
        taskId: already?.taskId ?? null,
        minutes: (already?.minutes ?? 0) + 120,
        note: already?.note ?? null,
      },
    ];
    await ctx.as('employee', (s) =>
      startCorrection(
        s,
        { weekId: view.weekId!, reason: 'Two hours of one day were for the other site.' },
        { now: at },
      ),
    );
    await ctx.as('employee', (s) =>
      saveWeek(s, { weekOf: week.from, entries, breaks: view.breaks }, { now: at }),
    );
    await ctx.as('employee', (s) => submitWeek(s, { weekOf: week.from }, { now: at }));
    tally.add('corrections waiting');
    return;
  }
}

export const timesheetsChapter: Chapter = {
  key: 'timesheets',
  dependsOn: ['people', 'time'],
  order: ['weeks added', 'weeks kept', 'corrections waiting'],
  async run(ctx, tally) {
    const weeks = await finishedWeeks(ctx);
    await logWeeks(ctx, tally, { from: weeks[weeks.length - 1]!.from, to: weeks[0]!.to });
    await part(tally, 'the correction of an approved week', () => correction(ctx, tally));
  },
};
