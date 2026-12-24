import { TRPCError } from '@trpc/server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { orgs } from '@solarhr/db';
import { hasPermission } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { engagementPermissions, type EngagementPermission } from '@solarhr/module-engagement';
import { createCrew, seedEngagementForTest, type Crew } from '@solarhr/module-engagement/testing';
import { appRouter } from './_app';
import { createCallerFactory, type Context, type SessionUser } from '../trpc';

/*
 * Every procedure of recognition, surveys and announcements against every seeded login: refused
 * exactly when the login lacks the procedure's permission. The inputs name nothing that exists, so
 * an allowed call ends in "not found" or "invalid", never "forbidden".
 */

const gate = await databaseTestGate();
const createCaller = createCallerFactory(appRouter);
type Caller = ReturnType<typeof createCaller>;
const ID = '00000000-0000-4000-8000-000000000001';

const nobody = { departmentIds: [], locationIds: [], gradeIds: [], legalEntityIds: [] };
const survey = {
  title: 'x',
  anonymous: true,
  audience: nobody,
  questions: [{ kind: 'scale' as const, prompt: 'x' }],
  opensOn: '2026-11-10',
  closesOn: '2026-11-12',
};
const announcement = { title: 'x', body: 'x', audience: nobody, publishOn: '2026-11-10' };
const named = { id: ID, name: 'x' };

type Case = [EngagementPermission | 'any', (c: Caller['engagement']) => Promise<unknown>];

const CASES: Record<string, Case> = {
  me: ['any', (c) => c.me()],
  home: ['any', (c) => c.home()],
  'kudos.values': ['engagement.kudos.read', (c) => c.kudos.values()],
  'kudos.awardTypes': ['engagement.kudos.read', (c) => c.kudos.awardTypes()],
  'kudos.feed': ['engagement.kudos.read', (c) => c.kudos.feed()],
  'kudos.person': ['engagement.kudos.read', (c) => c.kudos.person({ personId: ID })],
  'kudos.colleagues': ['engagement.kudos.give', (c) => c.kudos.colleagues()],
  'kudos.give': [
    'engagement.kudos.give',
    (c) => c.kudos.give({ toPersonId: ID, valueId: ID, message: 'x' }),
  ],
  'kudos.hide': ['engagement.kudos.moderate', (c) => c.kudos.hide({ id: ID, reason: 'why' })],
  'kudos.saveValue': ['engagement.value.manage', (c) => c.kudos.saveValue(named)],
  'kudos.saveAwardType': ['engagement.value.manage', (c) => c.kudos.saveAwardType(named)],
  'awards.list': ['engagement.award.nominate', (c) => c.awards.list()],
  'awards.nominate': [
    'engagement.award.nominate',
    (c) => c.awards.nominate({ typeId: ID, personId: ID, citation: 'why' }),
  ],
  'surveys.mine': ['engagement.survey.answer', (c) => c.surveys.mine()],
  'surveys.form': ['engagement.survey.answer', (c) => c.surveys.form({ id: ID })],
  'surveys.submit': [
    'engagement.survey.answer',
    (c) => c.surveys.submit({ surveyId: ID, answers: {} }),
  ],
  'surveys.list': ['engagement.survey.manage', (c) => c.surveys.list()],
  'surveys.get': ['engagement.survey.manage', (c) => c.surveys.get({ id: ID })],
  'surveys.audienceOptions': ['engagement.survey.manage', (c) => c.surveys.audienceOptions()],
  'surveys.audienceSize': ['engagement.survey.manage', (c) => c.surveys.audienceSize(nobody)],
  'surveys.create': ['engagement.survey.manage', (c) => c.surveys.create(survey)],
  'surveys.update': ['engagement.survey.manage', (c) => c.surveys.update({ id: ID, survey })],
  'surveys.publish': ['engagement.survey.manage', (c) => c.surveys.publish({ id: ID })],
  'surveys.close': ['engagement.survey.manage', (c) => c.surveys.close({ id: ID })],
  'surveys.stopRepeating': ['engagement.survey.manage', (c) => c.surveys.stopRepeating({ id: ID })],
  'surveys.results': ['engagement.survey.results', (c) => c.surveys.results({ id: ID })],
  'surveys.trend': ['engagement.survey.results', (c) => c.surveys.trend()],
  'announcements.mine': ['engagement.announcement.read', (c) => c.announcements.mine()],
  'announcements.open': ['engagement.announcement.read', (c) => c.announcements.open({ id: ID })],
  'announcements.acknowledge': [
    'engagement.announcement.read',
    (c) => c.announcements.acknowledge({ id: ID }),
  ],
  'announcements.list': ['engagement.announcement.track', (c) => c.announcements.list()],
  'announcements.report': [
    'engagement.announcement.track',
    (c) => c.announcements.report({ id: ID }),
  ],
  'announcements.get': ['engagement.announcement.manage', (c) => c.announcements.get({ id: ID })],
  'announcements.audienceOptions': [
    'engagement.announcement.manage',
    (c) => c.announcements.audienceOptions(),
  ],
  'announcements.create': [
    'engagement.announcement.manage',
    (c) => c.announcements.create(announcement),
  ],
  'announcements.update': [
    'engagement.announcement.manage',
    (c) => c.announcements.update({ id: ID, announcement }),
  ],
  'announcements.publish': [
    'engagement.announcement.manage',
    (c) => c.announcements.publish({ id: ID }),
  ],
  'announcements.withdraw': [
    'engagement.announcement.manage',
    (c) => c.announcements.withdraw({ id: ID }),
  ],
  'announcements.pin': [
    'engagement.announcement.manage',
    (c) => c.announcements.pin({ id: ID, pinned: true }),
  ],
  'policies.list': ['engagement.policy.track', (c) => c.policies.list()],
  'policies.report': ['engagement.policy.track', (c) => c.policies.report({ key: 'x' })],
  'policies.audienceOptions': ['engagement.policy.publish', (c) => c.policies.audienceOptions()],
  'policies.publish': [
    'engagement.policy.publish',
    (c) => c.policies.publish({ policyKey: 'x', audience: nobody }),
  ],
  'policies.stop': ['engagement.policy.publish', (c) => c.policies.stop({ key: 'x' })],
  'settings.get': ['engagement.settings.manage', (c) => c.settings.get()],
  'settings.save': [
    'engagement.settings.manage',
    (c) => c.settings.save({ minGroupSize: 5, reminderEveryDays: 3 }),
  ],
};

const LOGINS = [
  'admin',
  'hradmin',
  'hrexec',
  'manager',
  'interviewer',
  'payroll',
  'director',
  'employee',
] as const;

describe.skipIf(!gate.available)('engagement router (database)', () => {
  let t: SeededTestDatabase;
  let crew: Crew;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await t.client.db.update(orgs).set({ requireStaffMfa: false });
    await seedEngagementForTest(t);
    crew = await createCrew(t, 'WHO', { one: ['L7', 'L7', 'L7', 'L7', 'L7', 'L7'] });
  }, 300_000);
  afterAll(() => t?.drop());

  const as = (session: SessionUser | null) =>
    createCaller({
      pingDb: () => t.client.ping(),
      getDb: () => t.client.db,
      getSessionUser: async () => session,
      request: { requestId: 'test-request', ipAddress: '10.1.1.1' },
    } satisfies Context).engagement;
  const login = (key: string) =>
    as({
      userId: t.userId(key),
      orgId: t.orgId,
      userType: key === 'candidate' ? 'candidate' : 'staff',
      twoFactorEnabled: true,
    });
  const code = async (promise: Promise<unknown>) => {
    try {
      await promise;
      return 'OK';
    } catch (error) {
      return error instanceof TRPCError ? error.code : String(error);
    }
  };

  it('has a case for every procedure of the module', () => {
    const procedures = Object.keys(appRouter._def.procedures)
      .filter((k) => k.startsWith('engagement.'))
      .map((k) => k.slice('engagement.'.length));
    expect(procedures.sort()).toEqual(Object.keys(CASES).sort());
  });

  it('refuses signed-out callers and candidates on every procedure', async () => {
    for (const [path, [, call]] of Object.entries(CASES)) {
      expect(await code(call(as(null))), path).toBe('UNAUTHORIZED');
      expect(await code(call(login('candidate'))), path).toBe('FORBIDDEN');
    }
  }, 120_000);

  it('refuses exactly the logins that lack the permission', async () => {
    let refused = 0;
    let allowed = 0;
    for (const key of LOGINS) {
      const actor = await t.actor(key);
      const caller = login(key);
      for (const [path, [permission, call]] of Object.entries(CASES)) {
        const holds =
          permission === 'any'
            ? Object.keys(engagementPermissions).some((p) => hasPermission(actor, p))
            : hasPermission(actor, permission);
        const result = await code(call(caller));
        expect(result === 'FORBIDDEN', `${key} ${path}: ${result}`).toBe(!holds);
        if (holds) allowed += 1;
        else refused += 1;
      }
    }
    // Both sides are really tried.
    expect(refused).toBeGreaterThan(50);
    expect(allowed).toBeGreaterThan(100);
  }, 240_000);

  it('gives no desk or moderator power to a login without an HR role', async () => {
    for (const key of ['hrexec', 'payroll', 'interviewer', 'director', 'manager']) {
      const actor = await t.actor(key);
      for (const permission of [
        'engagement.kudos.moderate',
        'engagement.survey.manage',
        'engagement.survey.results',
        'engagement.announcement.manage',
        'engagement.policy.publish',
        'engagement.settings.manage',
      ]) {
        expect(hasPermission(actor, permission), `${key} ${permission}`).toBe(false);
      }
    }
  });

  it('tells no role who has answered an anonymous survey, while open or closed', async () => {
    const hr = login('hradmin');
    const day = (at: number) =>
      new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(at);
    const { id } = await hr.surveys.create({
      ...survey,
      title: 'Who answered',
      groupAttributes: ['department'],
      audience: { ...nobody, departmentIds: [crew.departments.one!] },
      questions: [{ id: 'q', kind: 'scale', prompt: 'x' }],
      opensOn: day(Date.now()),
      closesOn: day(Date.now() + 7 * 86_400_000),
    });
    await hr.surveys.publish({ id });
    const answered = crew.members.one!.slice(0, 3);
    for (const person of answered) {
      await as({
        userId: person.actor.userId!,
        orgId: t.orgId,
        userType: 'staff',
        twoFactorEnabled: true,
      }).surveys.submit({ surveyId: id, answers: { q: 4 } });
    }
    const names = answered.flatMap((p) => [p.personId, p.actor.userId!, p.name]);
    const reads = async (caller: ReturnType<typeof login>) => {
      const got: unknown[] = [];
      for (const read of [
        () => caller.me(),
        () => caller.home(),
        () => caller.surveys.list(),
        () => caller.surveys.get({ id }),
        () => caller.surveys.results({ id }),
        () => caller.surveys.trend(),
        () => caller.surveys.mine(),
        () => caller.surveys.form({ id }),
        () => caller.surveys.audienceOptions(),
      ]) {
        try {
          got.push(await read());
        } catch (error) {
          got.push(String(error));
        }
      }
      return JSON.stringify(got);
    };
    const check = async () => {
      for (const key of LOGINS) {
        const said = await reads(login(key));
        for (const name of names) expect(said, `${key} is told ${name}`).not.toContain(name);
      }
    };
    await check();
    // The number is told, and only the number.
    expect((await hr.surveys.list()).find((x) => x.id === id)!.answered).toBe(3);
    await hr.surveys.close({ id });
    await check();
    expect((await hr.surveys.results({ id })).answered).toBe(3);
  }, 180_000);
});
