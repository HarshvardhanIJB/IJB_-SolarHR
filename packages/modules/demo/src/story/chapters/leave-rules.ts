import { and, eq } from '@solarhr/db/orm';
import {
  leaveRotationPostings,
  leaveYearStarts,
  locations,
  payrollAdjustmentTypes,
} from '@solarhr/db';
import {
  listEncashments,
  listLeaveTypes,
  listPostings,
  proposeYearEnd,
  readLeaveSettings,
  readTypeRules,
  requestEncashment,
  rulesKey,
  runRotationGrants,
  saveLeaveSettings,
  saveLeaveType,
  type SaveLeaveTypeInput,
  type TypeRules,
} from '@solarhr/module-leave';
import { registerLeavePayroll } from '@solarhr/module-leave-pay';
import { saveAdjustmentType } from '@solarhr/module-payroll-run';
import { addDays } from '../clock';
import { HR, part, personByName, type Chapter } from './shared';

/*
 * INVENTED leave rules for the invented company, so every rule has something to show: they belong to
 * no real company. They are written as seeded data (the system, so nothing waits on an approver),
 * after the story's own leave has been asked for, and never over rules someone has set since. The
 * values are chosen so that the story's later releases can still ask for leave (short requests need
 * little notice).
 */

/** In force from early in the demo's history, so the leave year that has ended has its rules. */
const RULES_FROM = '2026-01-02';
/** The demo's leave year has started in April since 2025, so a year has ended with balances in it. */
const YEAR_START = { effectiveFrom: '2025-04-01', startMonth: 4 };
const ABSENCE_DAYS = 7;
const PAY_COMPONENT = 'leave_paid';
/** How long ago the demo's posting began. */
const POSTED_DAYS = 100;

/*
 * The story's later releases ask for earned, casual and sick leave day after day, so those carry no
 * rule that would refuse or enlarge a short request; such rules sit on the types it never asks for.
 */
const DEMO_RULES: Record<string, TypeRules> = {
  EL: {
    notice: [
      { moreThanDays: 3, amount: 7, unit: 'days' },
      { moreThanDays: 5, amount: 15, unit: 'days' },
    ],
    yearEnd: { mode: 'carry', capDays: 30, excess: 'encash' },
    encashment: { onRequest: true, maxDaysPerYear: 10, keepDays: 2 },
    payComponent: PAY_COMPONENT,
  },
  CL: {
    notice: [{ moreThanDays: 2, amount: 48, unit: 'hours' }],
    notWith: ['MR'],
    yearEnd: { mode: 'lapse' },
  },
  SL: {
    emergency: { toldWithinHours: 2 },
    medicalWithinDays: 2,
    fitnessWithinDays: 3,
  },
  LOP: { sandwich: true, afterExhausted: ['CL', 'EL'], twoApprovals: true },
  CO: {
    compOff: {
      bands: [
        { fromHours: 8, toHours: null, day: 1 },
        { fromHours: 4, toHours: 8, day: 0.5 },
      ],
      validFrom: 'work_date',
    },
  },
  ML: { statutory: 'maternity', certificateAcrossRequests: true },
  PL: {
    maxOccasions: 2,
    daysPerOccasion: 5,
    eventWithinDays: 30,
    dayUnit: 'working',
  },
  BL: {
    stretchAcrossRequests: true,
    daysPerOccasion: 5,
    dayUnit: 'working',
    relations: ['Spouse', 'Child', 'Parent', 'Brother or sister', 'Parent-in-law'],
  },
};

const NEW_TYPES: Omit<SaveLeaveTypeInput, 'effectiveFrom'>[] = [
  {
    code: 'MR',
    name: 'Marriage leave',
    category: 'custom',
    sortOrder: 85,
    paid: true,
    halfDaysAllowed: false,
    documentAfterDays: null,
    accrues: false,
    eligibleGender: null,
    eligibleEmploymentTypes: [],
    rules: {
      confirmedOnly: true,
      maxOccasions: 1,
      daysPerOccasion: 3,
      notice: [{ moreThanDays: 0, amount: 15, unit: 'days' }],
    },
  },
  {
    code: 'WD',
    name: 'Leave by days worked',
    category: 'custom',
    sortOrder: 86,
    paid: true,
    halfDaysAllowed: true,
    documentAfterDays: null,
    accrues: true,
    eligibleGender: null,
    eligibleEmploymentTypes: [],
    rules: { daysWorked: { perDays: 20 }, pause: { lwpDays: 15, counting: 'stretch' } },
  },
  {
    code: 'RT',
    name: 'Site rotation leave',
    category: 'rotation',
    sortOrder: 87,
    paid: true,
    halfDaysAllowed: false,
    documentAfterDays: null,
    accrues: false,
    eligibleGender: null,
    eligibleEmploymentTypes: [],
    rules: {
      rotation: { distanceKm: 100, daysAtSite: 45, leaveDays: 3, count: 'calendar' },
    },
  },
];

export const leaveRulesChapter: Chapter = {
  key: 'leave-rules',
  statementBudget: 1010,
  dependsOn: ['time', 'pay'],
  async run(ctx, tally) {
    registerLeavePayroll();
    const now = ctx.clock.now;

    await part(tally, 'the leave settings', async () => {
      const settings = await ctx.asSystem((s) => readLeaveSettings(s));
      if (settings.absenceAlertDays === null) {
        await ctx.as(HR, (s) => saveLeaveSettings(s, { absenceAlertDays: ABSENCE_DAYS }));
        tally.add('leave settings saved');
      }
      const [set] = await ctx.db
        .select({ id: leaveYearStarts.id })
        .from(leaveYearStarts)
        .where(eq(leaveYearStarts.orgId, ctx.orgId))
        .limit(1);
      if (set) return;
      // Seeded as history: a company changes this on the settings screen, with a second approver.
      await ctx.db
        .insert(leaveYearStarts)
        .values({ orgId: ctx.orgId, ...YEAR_START, status: 'approved' });
      tally.add('leave year starts set');
    });

    await part(tally, 'the pay component of leave paid', async () => {
      const [have] = await ctx.db
        .select({ id: payrollAdjustmentTypes.id })
        .from(payrollAdjustmentTypes)
        .where(
          and(
            eq(payrollAdjustmentTypes.orgId, ctx.orgId),
            eq(payrollAdjustmentTypes.key, PAY_COMPONENT),
          ),
        );
      if (have) return;
      await ctx.asSystem((s) =>
        saveAdjustmentType(s, {
          key: PAY_COMPONENT,
          label: 'Leave paid instead of taken',
          kind: 'earning',
          category: 'other_excluded',
          taxable: true,
        }),
      );
      tally.add('pay components added');
    });

    const types = await ctx.asSystem((s) =>
      listLeaveTypes(s, { asOf: ctx.today, includeInactive: true }),
    );
    for (const spec of NEW_TYPES) {
      if (types.some((x) => x.code === spec.code)) continue;
      await part(tally, `the leave type ${spec.code}`, async () => {
        await ctx.asSystem((s) => saveLeaveType(s, { ...spec, effectiveFrom: RULES_FROM }));
        tally.add('leave types added');
      });
    }
    for (const type of types) {
      const rules = DEMO_RULES[type.code];
      const version = type.version;
      // Only where no rule was ever set, and only over the version the seed made.
      if (!rules || !version || rulesKey(readTypeRules(version.rules)) !== '{}') continue;
      if (version.effectiveFrom >= RULES_FROM) continue;
      await part(tally, `the rules of ${type.code}`, async () => {
        await ctx.asSystem((s) =>
          saveLeaveType(s, {
            id: type.id,
            code: type.code,
            name: type.name,
            category: type.category as SaveLeaveTypeInput['category'],
            effectiveFrom: RULES_FROM,
            paid: version.paid,
            halfDaysAllowed: version.halfDaysAllowed,
            documentAfterDays: version.documentAfterDays,
            accrues: version.accrues,
            eligibleGender: version.eligibleGender as 'female' | 'male' | null,
            eligibleEmploymentTypes: version.eligibleEmploymentTypes,
            rules,
          }),
        );
        tally.add('leave types given rules');
      });
    }

    // One person posted to a project site, so the rotation record and its leave have something to show.
    const places = await ctx.db
      .select({ id: locations.id, kind: locations.kind })
      .from(locations)
      .where(eq(locations.orgId, ctx.orgId));
    const home = places.find((x) => x.kind === 'head_office') ?? places[0];
    const site = places.find((x) => x.kind === 'project_site' && x.id !== home?.id);
    const posted = await ctx.as(HR, (s) => listPostings(s, { now }));
    const person = await personByName(ctx, 'Lakshmi Demo-Menon');
    if (home && site && person && posted.length === 0) {
      await part(tally, 'a posting away from base', async () => {
        const start = addDays(ctx.today, -POSTED_DAYS);
        // Seeded as history, approved as it is written: on the settings screen it takes two people.
        await ctx.db.insert(leaveRotationPostings).values({
          orgId: ctx.orgId,
          personId: person.personId,
          siteLocationId: site.id,
          baseLocationId: home.id,
          fromDate: start > person.startDate ? start : person.startDate,
          toDate: null,
          status: 'approved',
        });
        tally.add('postings recorded');
      });
    }
    await part(tally, 'the rotation leave earned so far', async () => {
      const { granted } = await ctx.asSystem((s) => runRotationGrants(s, { now }));
      if (granted > 0) tally.add('rotation blocks credited', granted);
    });

    await part(tally, 'the year-end proposal', async () => {
      // Left as a draft for a visitor to read and send on.
      const proposal = await ctx.as(HR, (s) => proposeYearEnd(s, { now }));
      if (proposal.lines > 0) tally.add('year-end lines proposed', proposal.lines);
    });

    // One request to be paid for leave, waiting for HR.
    const asked = await ctx.as('employee', (s) => listEncashments(s));
    if (asked.length === 0) {
      await part(tally, 'the request to be paid for leave', async () => {
        const [earned] = types.filter((x) => x.code === 'EL');
        if (!earned) return;
        await ctx.as('employee', (s) =>
          requestEncashment(s, { leaveTypeId: earned.id, milliDays: 1000 }, { now }),
        );
        tally.add('leave encashment requests added');
      });
    }
  },
};
