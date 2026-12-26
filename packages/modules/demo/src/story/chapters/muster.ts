import { and, desc, eq } from '@solarhr/db/orm';
import {
  attendanceCodeSets,
  periodClosePeriods,
  statutoryMusterFiles,
  statutoryMusterLayouts,
} from '@solarhr/db';
import { saveCodeSet, type DayCode } from '@solarhr/module-attendance';
import {
  MUSTER_FORMAT,
  listMusterPeriods,
  requestMuster,
  saveMusterLayout,
  type MusterColumn,
  type MusterLayout,
} from '@solarhr/module-statutory';
import { addDays } from '../clock';
import { timeline } from '../timeline';
import { realTimeStore } from './joiners';
import { HR, part, type Chapter } from './shared';
import type { StoryContext, Tally } from '../context';

/*
 * The demo company's own day codes and monthly muster, all invented: HR saves the codes, lays the
 * muster out and makes this cycle's Excel file for each company.
 */

const CODES: DayCode[] = (
  [
    ['present', 'P', 'Present'],
    ['work_from_home', 'WFH', 'Work from home'],
    ['on_duty', 'OD', 'On site duty'],
    ['half_day', 'HD', 'Half day'],
    ['half_day_leave', 'HV', 'Half day off'],
    ['absent', 'A', 'Absent'],
    ['weekly_off', 'WO', 'Weekly off'],
    ['holiday', 'HOL', 'Holiday'],
    ['optional_holiday', 'OH', 'Optional holiday'],
    ['comp_off', 'CO', 'Compensatory off'],
    ['leave', 'L', 'Leave'],
    ['leave_unpaid', 'LWP', 'Leave without pay'],
    ['leave:EL', 'EL', 'Earned leave'],
    ['leave:CL', 'CL', 'Casual leave'],
    ['leave:SL', 'SL', 'Sick leave'],
  ] as const
).map(([situation, code, name]) => ({ situation, code, name }));

const col = (
  source: MusterColumn['source'],
  heading: string,
  extra: Partial<MusterColumn> = {},
): MusterColumn => ({ source, heading, ...extra });
const total = (heading: string, ...codes: [string, number][]) =>
  col('total', heading, { codes: codes.map(([code, weight]) => ({ code, weight })) });

/**
 * The demo's leave with a balance. Every balance column names the same ones, so that across a row:
 * start + added - used - paid out + other changes = left.
 */
const BALANCE_TYPES = ['CL', 'EL', 'SL'];

const LAYOUT: MusterLayout = {
  format: MUSTER_FORMAT,
  titleLines: ['Who was in this cycle'],
  documentNumber: 'DEMO-ATT-01',
  revisionNumber: '1',
  paper: 'A3',
  parameters: [
    { source: 'cycle_start', label: 'From' },
    { source: 'month', label: 'Paid as' },
    { source: 'attendance_end', label: 'To' },
    { source: 'cycle_days', label: 'Calendar days' },
    { source: 'payroll_days', label: 'Day basis' },
  ],
  dateFormat: 'DD-MMM-YY',
  dayHeading: 'DD-MMM',
  monthFormat: 'MMM-YY',
  payrollDays: { basis: 'cycle' },
  legend: { heading: 'Key', codes: [] },
  statusWords: {
    live: 'Active',
    resigned: 'Resigning',
    contract_end: 'Term ending',
    left: 'Exited',
    not_joined: 'Due to join',
  },
  provisionalText: 'Provisional: the period is not closed',
  columns: [
    col('serial', 'Row'),
    col('employee_code', 'Code'),
    col('name', 'Name'),
    col('status', 'State'),
    col('join_date', 'Started'),
    col('exit_date', 'Ends'),
    col('division', 'Team group'),
    col('leave_opening', 'Leave at start', { leaveTypes: BALANCE_TYPES }),
    col('leave_credited', 'Leave added', { leaveTypes: BALANCE_TYPES }),
    col('leave_taken', 'Leave used', { leaveTypes: BALANCE_TYPES }),
    col('leave_encashment', 'Leave paid out', { leaveTypes: BALANCE_TYPES }),
    col('leave_other', 'Other changes', { leaveTypes: BALANCE_TYPES }),
    col('leave_closing', 'Leave left', { leaveTypes: BALANCE_TYPES }),
    col('present', 'Days worked'),
    col('absent_blank', 'Days missed'),
    col('leave_without_pay', 'Unpaid leave'),
    col('lop_payroll', 'Pay docked (days)'),
    col('days', ''),
    col('note', 'Comment', { field: 'remarks' }),
    col('note', 'Follows up', {
      field: 'owner',
      carry: true,
      fallback: 'reporting_manager',
    }),
    col('state_location', 'Where'),
    total('At work', ['P', 1]),
    total('On site', ['OD', 1]),
    total('Offs', ['WO', 1], ['HOL', 1]),
    total('On leave', ['EL', 1], ['CL', 1], ['SL', 1], ['L', 1], ['HV', 0.5]),
    col('payable', 'Days paid'),
  ],
};

/** The first day of the demo's company codes, on a site with nothing closed yet. */
const CODES_FROM = '2026-04-01';

/**
 * The company's day codes. The time chapter calls this before it closes its first period, so that
 * closed cycles carry them; on a site that has closed periods already they start after the last.
 */
export async function saveDemoCodes(ctx: StoryContext, tally: Tally): Promise<void> {
  await part(tally, 'the company’s day codes', async () => {
    const have = await ctx.db
      .select({ id: attendanceCodeSets.id })
      .from(attendanceCodeSets)
      .where(eq(attendanceCodeSets.orgId, ctx.orgId))
      .limit(1);
    if (have.length > 0) return;
    const [closed] = await ctx.db
      .select({ to: periodClosePeriods.toDate })
      .from(periodClosePeriods)
      .where(and(eq(periodClosePeriods.orgId, ctx.orgId), eq(periodClosePeriods.status, 'closed')))
      .orderBy(desc(periodClosePeriods.toDate))
      .limit(1);
    const effectiveFrom = closed && closed.to >= CODES_FROM ? addDays(closed.to, 1) : CODES_FROM;
    await ctx.as(HR, (s) => saveCodeSet(s, { effectiveFrom, codes: CODES }));
    tally.add('day codes saved');
  });
}

export const musterChapter: Chapter = {
  key: 'muster',
  statementBudget: 200,
  dependsOn: ['people', 'time'],
  order: ['muster layouts saved', 'musters made'],
  async run(ctx, tally) {
    const line = await timeline(ctx);
    // Normally saved by the time chapter already.
    await saveDemoCodes(ctx, tally);
    await part(tally, 'the muster layout', async () => {
      const have = await ctx.db
        .select({ id: statutoryMusterLayouts.id })
        .from(statutoryMusterLayouts)
        .where(eq(statutoryMusterLayouts.orgId, ctx.orgId))
        .limit(1);
      if (have.length > 0) return;
      await ctx.as(HR, (s) =>
        saveMusterLayout(s, { key: 'monthly', name: 'Monthly muster', definition: LAYOUT }),
      );
      tally.add('muster layouts saved');
    });
    for (const entity of line.entities) {
      await part(tally, `the muster of ${entity.code}`, async () => {
        const have = await ctx.db
          .select({ id: statutoryMusterFiles.id })
          .from(statutoryMusterFiles)
          .where(eq(statutoryMusterFiles.legalEntityId, entity.id))
          .limit(1);
        if (have.length > 0) return;
        const made = await ctx.as(HR, async (s) => {
          const periods = await listMusterPeriods(s, { legalEntityId: entity.id });
          const period = periods.find((p) => p.status === 'closed') ?? periods[0];
          if (!period) return false;
          await requestMuster(
            s,
            { legalEntityId: entity.id, periodId: period.id, layoutKey: 'monthly', format: 'xlsx' },
            { store: realTimeStore() },
          );
          return true;
        });
        if (made) tally.add('musters made');
      });
    }
  },
};
