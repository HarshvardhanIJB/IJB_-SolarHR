import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TRPCError } from '@trpc/server';
import { orgs } from '@solarhr/db';
import {
  databaseTestGate,
  createSeededTestDatabase,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { addLogin, grantRole, seedHelpdeskForTest } from '@solarhr/module-helpdesk/testing';
import { createCallerFactory, type Context, type SessionUser } from '../trpc';
import { appRouter } from './_app';

const createCaller = createCallerFactory(appRouter);
const gate = await databaseTestGate();

type Caller = ReturnType<typeof createCaller>;

const ID = '00000000-0000-4000-8000-000000000001';

/** One minimal, well-formed call per procedure. A new procedure without an entry fails the test below. */
const calls: Record<string, (c: Caller) => Promise<unknown>> = {
  'helpdesk.cases.mine': (c) => c.helpdesk.cases.mine(),
  'helpdesk.cases.queue': (c) => c.helpdesk.cases.queue(),
  'helpdesk.cases.get': (c) => c.helpdesk.cases.get({ id: ID }),
  'helpdesk.cases.raise': (c) =>
    c.helpdesk.cases.raise({ categoryId: ID, subject: 'Router test', body: 'Router test body' }),
  'helpdesk.cases.reply': (c) => c.helpdesk.cases.reply({ caseId: ID, body: 'Router test reply' }),
  'helpdesk.cases.note': (c) => c.helpdesk.cases.note({ caseId: ID, body: 'Router test note' }),
  'helpdesk.cases.resolve': (c) => c.helpdesk.cases.resolve({ caseId: ID }),
  'helpdesk.cases.reopen': (c) => c.helpdesk.cases.reopen({ caseId: ID, body: 'Router test' }),
  'helpdesk.cases.close': (c) => c.helpdesk.cases.close({ caseId: ID }),
  'helpdesk.cases.assign': (c) => c.helpdesk.cases.assign({ caseId: ID, ownerUserId: null }),
  'helpdesk.cases.work': (c) => c.helpdesk.cases.work(),
  'helpdesk.categories.list': (c) => c.helpdesk.categories.list(),
  'helpdesk.categories.save': (c) =>
    c.helpdesk.categories.save({
      key: 'router_test',
      name: 'Router test',
      ownerRoleKey: 'hr_executive',
      sensitive: false,
      active: true,
      targets: [],
    }),
  'helpdesk.faq.list': (c) => c.helpdesk.faq.list(),
  'helpdesk.faq.get': (c) => c.helpdesk.faq.get({ id: ID }),
  'helpdesk.faq.suggest': (c) => c.helpdesk.faq.suggest({ typed: 'payslip' }),
  'helpdesk.faq.save': (c) =>
    c.helpdesk.faq.save({ title: 'Router test', body: 'Router test body', published: false }),
  'helpdesk.confidential.matters.list': (c) => c.helpdesk.confidential.matters.list(),
  'helpdesk.confidential.matters.get': (c) => c.helpdesk.confidential.matters.get({ id: ID }),
  'helpdesk.confidential.matters.readers': (c) =>
    c.helpdesk.confidential.matters.readers({
      kind: 'posh',
      respondents: [],
      named: [],
      aboutManager: false,
    }),
  'helpdesk.confidential.matters.people': (c) =>
    c.helpdesk.confidential.matters.people({ q: 'Kav' }),
  'helpdesk.confidential.matters.raise': (c) =>
    c.helpdesk.confidential.matters.raise({
      kind: 'grievance',
      words: 'Router test words',
      respondents: [],
      named: [],
      aboutManager: false,
    }),
  'helpdesk.confidential.matters.entry': (c) =>
    c.helpdesk.confidential.matters.entry({ matterId: ID, kind: 'note', body: 'Router test' }),
  'helpdesk.confidential.matters.serve': (c) =>
    c.helpdesk.confidential.matters.serve({
      matterId: ID,
      respondentUserId: ID,
      notice: 'Router test',
    }),
  'helpdesk.confidential.matters.advance': (c) =>
    c.helpdesk.confidential.matters.advance({ matterId: ID, to: 'acknowledged' }),
  'helpdesk.confidential.matters.conciliation': (c) =>
    c.helpdesk.confidential.matters.conciliation({ matterId: ID }),
  'helpdesk.confidential.matters.withdraw': (c) =>
    c.helpdesk.confidential.matters.withdraw({ matterId: ID }),
  'helpdesk.confidential.matters.appeal': (c) =>
    c.helpdesk.confidential.matters.appeal({ matterId: ID, words: 'Router test' }),
  'helpdesk.confidential.matters.respondentAppeal': (c) =>
    c.helpdesk.confidential.matters.respondentAppeal({ matterId: ID, words: 'Router test' }),
  'helpdesk.confidential.matters.conflict': (c) =>
    c.helpdesk.confidential.matters.conflict({ matterId: ID, reason: 'Router test' }),
  'helpdesk.confidential.matters.openToMember': (c) =>
    c.helpdesk.confidential.matters.openToMember({
      matterId: ID,
      userId: ID,
      reason: 'Router test',
    }),
  'helpdesk.confidential.matters.attach': (c) =>
    c.helpdesk.confidential.matters.attach({
      matterId: ID,
      fileName: 'router.txt',
      base64: Buffer.from('router test').toString('base64'),
    }),
  'helpdesk.confidential.matters.attachment': (c) =>
    c.helpdesk.confidential.matters.attachment({ id: ID }),
  'helpdesk.confidential.matters.year': (c) =>
    c.helpdesk.confidential.matters.year({ kind: 'posh', year: 2026 }),
  'helpdesk.confidential.matters.today': (c) => c.helpdesk.confidential.matters.today(),
  'helpdesk.confidential.committee.list': (c) => c.helpdesk.confidential.committee.list(),
  'helpdesk.confidential.committee.changes': (c) => c.helpdesk.confidential.committee.changes(),
  'helpdesk.confidential.committee.staff': (c) =>
    c.helpdesk.confidential.committee.staff({ q: 'Kav' }),
  'helpdesk.confidential.committee.propose': (c) =>
    c.helpdesk.confidential.committee.propose({
      committee: 'posh',
      change: 'add',
      userId: ID,
      reason: 'Router test reason',
    }),
};

const desk = [
  'helpdesk.cases.queue',
  'helpdesk.cases.note',
  'helpdesk.cases.resolve',
  'helpdesk.cases.assign',
];
const categoryManage = ['helpdesk.categories.save'];
const faqManage = ['helpdesk.faq.save'];
const committeeManage = [
  'helpdesk.confidential.committee.changes',
  'helpdesk.confidential.committee.staff',
  'helpdesk.confidential.committee.propose',
];
/** What every staff login may call: ask HR, read the FAQ, raise a matter, open the area. */
const everyone = Object.keys(calls).filter(
  (k) => ![...desk, ...categoryManage, ...faqManage, ...committeeManage].includes(k),
);
/** The external committee member holds the area's one permission and nothing else. */
const external = Object.keys(calls).filter((k) =>
  [
    'matters.list',
    'matters.get',
    'matters.entry',
    'matters.serve',
    'matters.advance',
    'matters.conciliation',
    'matters.withdraw',
    'matters.appeal',
    'matters.respondentAppeal',
    'matters.conflict',
    'matters.openToMember',
    'matters.attach',
    'matters.attachment',
    'matters.year',
    'matters.today',
  ].some((m) => k === `helpdesk.confidential.${m}`),
);

const MAY: Record<string, string[]> = {
  employee: [],
  interviewer: [],
  manager: [],
  director: [],
  payroll: desk,
  hrexec: [...desk, ...faqManage],
  hradmin: [...desk, ...faqManage, ...categoryManage],
  // The administrator holds every permission; what matters of the confidential area they read is the database's to say.
  admin: [...desk, ...faqManage, ...categoryManage, ...committeeManage],
};

describe.skipIf(!gate.available)('helpdesk router permissions (database)', () => {
  let t: SeededTestDatabase;
  let externalUser = '';

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await t.client.db.update(orgs).set({ requireStaffMfa: false });
    await seedHelpdeskForTest(t);
    await grantRole(t, 'employee', 'employee');
    await grantRole(t, 'hrexec', 'hr_executive');
    await grantRole(t, 'payroll', 'payroll');
    await grantRole(t, 'hradmin', 'hr_admin');
    await grantRole(t, 'director', 'director');
    externalUser = (await addLogin(t, { name: 'Outside Demo-Member', roleKey: 'external_member' }))
      .userId!;
  }, 300_000);
  afterAll(() => t?.drop());

  const contextFor = (session: SessionUser | null): Context => ({
    pingDb: () => t.client.ping(),
    getDb: () => t.client.db,
    getSessionUser: async () => session,
    request: { requestId: 'test-request', ipAddress: '10.1.1.1' },
  });
  const callerFor = (userId: string, userType: 'staff' | 'candidate' = 'staff') =>
    createCaller(contextFor({ userId, orgId: t.orgId, userType, twoFactorEnabled: true }));
  const as = (key: string) => callerFor(t.userId(key), key === 'candidate' ? 'candidate' : 'staff');
  const code = async (promise: Promise<unknown>) => {
    try {
      await promise;
      return 'OK';
    } catch (error) {
      return error instanceof TRPCError ? error.code : String(error);
    }
  };
  const paths = () =>
    Object.keys(appRouter._def.procedures).filter((k) => k.startsWith('helpdesk.'));

  it('has a permission case for every procedure', () => {
    expect(paths().sort()).toEqual(Object.keys(calls).sort());
  });

  it('refuses signed-out callers on every procedure', async () => {
    const signedOut = createCaller(contextFor(null));
    for (const path of paths())
      expect(await code(calls[path]!(signedOut)), path).toBe('UNAUTHORIZED');
  });

  it('refuses a candidate everywhere', async () => {
    const caller = as('candidate');
    for (const path of paths()) expect(await code(calls[path]!(caller)), path).toBe('FORBIDDEN');
  });

  for (const who of Object.keys(MAY)) {
    it(`lets ${who} call what the role allows and nothing else`, async () => {
      const caller = as(who);
      const wrong: string[] = [];
      for (const path of paths()) {
        const result = await code(calls[path]!(caller));
        const allowed = everyone.includes(path) || MAY[who]!.includes(path);
        if (allowed === (result === 'FORBIDDEN')) wrong.push(`${path} -> ${result}`);
      }
      expect(wrong, who).toEqual([]);
    }, 120_000);
  }

  it('lets the external committee member open the area and nothing else', async () => {
    const caller = callerFor(externalUser);
    const wrong: string[] = [];
    for (const path of paths()) {
      const result = await code(calls[path]!(caller));
      const allowed = external.includes(path);
      if (allowed === (result === 'FORBIDDEN')) wrong.push(`${path} -> ${result}`);
    }
    expect(wrong).toEqual([]);
  }, 120_000);

  it('answers an id that is not a record with "not found", never "forbidden"', async () => {
    const caller = as('employee');
    expect(await code(caller.helpdesk.cases.get({ id: ID }))).toBe('NOT_FOUND');
    expect(await code(caller.helpdesk.confidential.matters.get({ id: ID }))).toBe('NOT_FOUND');
    expect(await code(caller.helpdesk.confidential.matters.attachment({ id: ID }))).toBe(
      'NOT_FOUND',
    );
    expect(
      await code(
        caller.helpdesk.confidential.matters.entry({ matterId: ID, kind: 'note', body: 'No.' }),
      ),
    ).toBe('NOT_FOUND');
    // Not even an administrator, HR or payroll finds a matter that is not theirs.
    for (const who of ['admin', 'hradmin', 'payroll']) {
      expect(await code(as(who).helpdesk.confidential.matters.get({ id: ID })), who).toBe(
        'NOT_FOUND',
      );
    }
  });
});
