import { TRPCError } from '@trpc/server';
import { orgs } from '@solarhr/db';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { addDays, weekRange } from '@solarhr/module-timesheets/pure';
import { seedTimesheetsForTest } from '@solarhr/module-timesheets/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCallerFactory, type Context, type SessionUser } from '../trpc';
import { appRouter } from './_app';

/* Who may call what: one case per procedure of the timesheets router. */

const gate = await databaseTestGate();
const ID = '00000000-0000-4000-8000-000000000000';
const DAY = '2026-12-07';

const createCaller = createCallerFactory(appRouter);
type Caller = ReturnType<typeof createCaller>;
type Who = 'admin' | 'hradmin' | 'hrexec' | 'manager' | 'director' | 'payroll' | 'employee';

const EVERY: readonly Who[] = [
  'admin',
  'hradmin',
  'hrexec',
  'manager',
  'director',
  'payroll',
  'employee',
];
const REPORTS: readonly Who[] = ['admin', 'hradmin', 'hrexec', 'manager', 'director'];
const HR: readonly Who[] = ['admin', 'hradmin'];

const CASES: Record<string, { allowed: readonly Who[]; call: (c: Caller) => Promise<unknown> }> = {
  'timesheets.mine.home': { allowed: EVERY, call: (c) => c.timesheets.mine.home() },
  'timesheets.mine.week': { allowed: EVERY, call: (c) => c.timesheets.mine.week() },
  'timesheets.mine.save': {
    allowed: EVERY,
    call: (c) => c.timesheets.mine.save({ weekOf: DAY, entries: [], breaks: [] }),
  },
  'timesheets.mine.submit': {
    allowed: EVERY,
    call: (c) => c.timesheets.mine.submit({ weekOf: DAY }),
  },
  'timesheets.mine.correct': {
    allowed: EVERY,
    call: (c) => c.timesheets.mine.correct({ weekId: ID, reason: 'A reason' }),
  },
  'timesheets.mine.discard': {
    allowed: EVERY,
    call: (c) => c.timesheets.mine.discard({ weekId: ID }),
  },
  'timesheets.team.waiting': { allowed: EVERY, call: (c) => c.timesheets.team.waiting() },
  'timesheets.team.weeks': { allowed: EVERY, call: (c) => c.timesheets.team.weeks() },
  'timesheets.team.week': { allowed: EVERY, call: (c) => c.timesheets.team.week({ id: ID }) },
  'timesheets.reports.productivity': {
    allowed: REPORTS,
    call: (c) => c.timesheets.reports.productivity(),
  },
  'timesheets.reports.export': { allowed: REPORTS, call: (c) => c.timesheets.reports.export() },
  'timesheets.projects.list': {
    allowed: REPORTS,
    call: (c) => c.timesheets.projects.list(),
  },
  'timesheets.projects.options': {
    allowed: HR,
    call: (c) => c.timesheets.projects.options(),
  },
  'timesheets.projects.save': {
    allowed: HR,
    call: (c) =>
      c.timesheets.projects.save({
        code: 'SITE-ALPHA',
        isNew: true,
        name: 'Taken',
        startsOn: DAY,
        endsOn: null,
        legalEntityId: null,
        clientName: null,
        siteName: null,
        access: 'everyone',
        teamPositionIds: [],
        tasks: [],
      }),
  },
  'timesheets.settings.get': { allowed: HR, call: (c) => c.timesheets.settings.get() },
  'timesheets.settings.save': {
    allowed: HR,
    call: (c) =>
      c.timesheets.settings.save({
        weekStartDay: 9,
        maxDayMinutes: 960,
        toleranceMinutes: 60,
        remindAfterDays: 1,
        remindApproverAfterDays: 2,
        fillers: [],
      }),
  },
};

describe.skipIf(!gate.available)('timesheets router (database)', () => {
  let t: SeededTestDatabase;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await t.client.db.update(orgs).set({ requireStaffMfa: false });
    await seedTimesheetsForTest(t);
  }, 300_000);
  afterAll(() => t?.drop());

  const as = (key: Who) => {
    const session: SessionUser = {
      userId: t.userId(key),
      orgId: t.orgId,
      userType: 'staff',
      twoFactorEnabled: true,
    };
    const context: Context = {
      pingDb: () => t.client.ping(),
      getDb: () => t.client.db,
      getSessionUser: async () => session,
      request: { requestId: 'test-request', ipAddress: '10.1.1.1' },
    };
    return createCaller(context);
  };

  it('shows a manager their own line only, whoever else is asked', async () => {
    const call = as('hradmin');
    const settings = await call.timesheets.settings.get();
    const exec = settings.options.departments.find((d) => d.name === 'Executive Office')!;
    await call.timesheets.settings.save({
      weekStartDay: 1,
      maxDayMinutes: settings.maxDayMinutes,
      toleranceMinutes: settings.toleranceMinutes,
      remindAfterDays: settings.remindAfterDays,
      remindApproverAfterDays: settings.remindApproverAfterDays,
      fillers: [...settings.fillers, { kind: 'department', targetId: exec.id }],
    });
    // The director sits above the manager: outside the manager's team.
    const director = as('director');
    const current = await director.timesheets.mine.week();
    const lastWeek = weekRange(addDays(current.from, -1), 1);
    const saved = await director.timesheets.mine.save({
      weekOf: lastWeek.from,
      entries: [
        {
          date: lastWeek.from,
          projectCode: 'SITE-ALPHA',
          taskId: null,
          minutes: 60,
          note: null,
        },
      ],
      breaks: [],
    });
    const names = async (who: Who) =>
      (await as(who).timesheets.team.weeks({ weekOf: lastWeek.from })).rows.map(
        (r) => r.personName,
      );
    expect(await names('hradmin')).toContain(saved.personName);
    expect(await names('manager')).not.toContain(saved.personName);
    for (const who of ['manager', 'employee'] as const) {
      await expect(as(who).timesheets.team.week({ id: saved.weekId! })).rejects.toThrow(
        'errors.timesheets.notFound',
      );
    }
    const report = await as('manager').timesheets.reports.productivity({
      from: lastWeek.from,
      to: lastWeek.to,
    });
    expect(report.persons.map((p) => p.name)).not.toContain(saved.personName);
  });

  it('has a permission case for every procedure', () => {
    const procedures = Object.keys(appRouter._def.procedures).filter((k) =>
      k.startsWith('timesheets.'),
    );
    expect(procedures.sort()).toEqual(Object.keys(CASES).sort());
  });

  for (const [path, { allowed, call }] of Object.entries(CASES)) {
    it(`${path} refuses the roles without its permission`, async () => {
      for (const who of EVERY) {
        let code = 'OK';
        try {
          await call(as(who));
        } catch (error) {
          code = error instanceof TRPCError ? error.code : String(error);
        }
        if (allowed.includes(who)) expect(code, who).not.toBe('FORBIDDEN');
        else expect(code, who).toBe('FORBIDDEN');
      }
    });
  }
});
