import { and, eq } from '@solarhr/db/orm';
import { locations } from '@solarhr/db';
import {
  listBaseLocations,
  listEncashments,
  listLeaveTypes,
  proposeYearEnd,
  readLeaveSettings,
  readTypeRules,
  requestEncashment,
  rulesKey,
  saveBaseLocation,
  saveLeaveSettings,
  saveLeaveType,
  type SaveLeaveTypeInput,
  type TypeRules,
} from '@solarhr/module-leave';
import { registerLeavePayroll } from '@solarhr/module-leave-pay';
import { HR, part, personByName, type Chapter } from './shared';

/*
 * INVENTED leave rules for the invented company, so every rule has something to show: they belong to
 * no real company. They start on the day the story first runs, after the story's own leave has been
 * asked for, and are never written over rules someone has set since. The values are chosen so that
 * the story's later releases can still ask for leave (short requests need little notice).
 */

/** The demo's leave year starts in April, so a year has already ended for the year-end screen. */
const YEAR_START_MONTH = 4;
const ABSENCE_DAYS = 7;

const DEMO_RULES: Record<string, TypeRules> = {
  EL: {
    notice: [
      { moreThanDays: 3, amount: 7, unit: 'days' },
      { moreThanDays: 5, amount: 15, unit: 'days' },
    ],
    sandwich: true,
    yearEnd: { mode: 'carry', capDays: 30, excess: 'encash' },
    encashment: { onRequest: true, maxDaysPerYear: 10, keepDays: 2 },
    pause: { lwpDays: 15, counting: 'stretch' },
  },
  CL: {
    notice: [{ moreThanDays: 2, amount: 48, unit: 'hours' }],
    stretchAcrossRequests: true,
    notWith: ['EL'],
    yearEnd: { mode: 'lapse' },
  },
  SL: {
    emergency: { toldWithinHours: 2 },
    certificates: ['Medical certificate', 'Fitness certificate'],
    certificateAcrossRequests: true,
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
  ML: { statutory: 'maternity' },
  PL: {
    maxOccasions: 2,
    daysPerOccasion: 5,
    eventWithinDays: 30,
    dayUnit: 'working',
  },
  BL: {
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
    rules: { daysWorked: { perDays: 20 } },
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
    rules: { rotation: { distanceKm: 100, daysAtSite: 45, leaveDays: 3 } },
  },
];

export const leaveRulesChapter: Chapter = {
  key: 'leave-rules',
  dependsOn: ['time'],
  async run(ctx, tally) {
    registerLeavePayroll();
    const now = ctx.clock.now;

    await part(tally, 'the leave settings', async () => {
      const settings = await ctx.asSystem((s) => readLeaveSettings(s));
      if (settings.yearStartMonth !== 1 || settings.absenceAlertDays !== null) return;
      await ctx.as(HR, (s) =>
        saveLeaveSettings(s, {
          yearStartMonth: YEAR_START_MONTH,
          absenceAlertDays: ABSENCE_DAYS,
        }),
      );
      tally.add('leave settings saved');
    });

    const types = await ctx.as(HR, (s) =>
      listLeaveTypes(s, { asOf: ctx.today, includeInactive: true }),
    );
    for (const spec of NEW_TYPES) {
      if (types.some((x) => x.code === spec.code)) continue;
      await part(tally, `the leave type ${spec.code}`, async () => {
        await ctx.as(HR, (s) => saveLeaveType(s, { ...spec, effectiveFrom: ctx.today }));
        tally.add('leave types added');
      });
    }
    for (const type of types) {
      const rules = DEMO_RULES[type.code];
      const version = type.version;
      // Only where no rule was ever set, and only after the version in force began.
      if (!rules || !version || rulesKey(readTypeRules(version.rules)) !== '{}') continue;
      if (version.effectiveFrom >= ctx.today) continue;
      await part(tally, `the rules of ${type.code}`, async () => {
        await ctx.as(HR, (s) =>
          saveLeaveType(s, {
            id: type.id,
            code: type.code,
            name: type.name,
            category: type.category as SaveLeaveTypeInput['category'],
            effectiveFrom: ctx.today,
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

    // Where two of the demo people are based.
    const [home] = await ctx.db
      .select({ id: locations.id })
      .from(locations)
      .where(and(eq(locations.orgId, ctx.orgId), eq(locations.kind, 'head_office')))
      .limit(1);
    const based = await ctx.as(HR, (s) => listBaseLocations(s));
    for (const name of ['Sameer Demo-Patil', 'Lakshmi Demo-Menon']) {
      const person = await personByName(ctx, name);
      if (!home || !person || based.some((b) => b.personId === person.personId)) continue;
      await part(tally, `the base of ${name}`, async () => {
        await ctx.as(HR, (s) =>
          saveBaseLocation(s, {
            personId: person.personId,
            locationId: home.id,
            effectiveFrom: person.startDate,
          }),
        );
        tally.add('base locations set');
      });
    }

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
