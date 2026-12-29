import { TRPCError } from '@trpc/server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from '@solarhr/db/orm';
import { orgs } from '@solarhr/db';
import { hasPermission } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { seedAutomationForTest } from '@solarhr/module-automation/testing';
import { appRouter } from './_app';
import { createCallerFactory, type Context, type SessionUser } from '../trpc';

/*
 * Every automation procedure against every seeded login: refused exactly when the login lacks the
 * procedure's permission. The inputs name nothing that exists, so an allowed call ends in "not found"
 * or "invalid", never "forbidden". The task procedures are every staff member's own.
 */

const gate = await databaseTestGate();
const createCaller = createCallerFactory(appRouter);
type Caller = ReturnType<typeof createCaller>;
const ID = '00000000-0000-4000-8000-000000000001';

const read = 'automation.rule.read';
const manage = 'automation.rule.manage';
const webhooks = 'automation.webhook.manage';

type Case = [string[] | 'own', (c: Caller['automation']) => Promise<unknown>];

const CASES: Record<string, Case> = {
  'rules.list': [[read], (c) => c.rules.list()],
  'rules.get': [[read], (c) => c.rules.get({ id: ID })],
  'rules.runs': [[read], (c) => c.rules.runs({ ruleId: ID })],
  'rules.options': [[manage], (c) => c.rules.options()],
  'rules.save': [[manage], (c) => c.rules.save({ name: 'x', definition: {} })],
  'rules.setEnabled': [[manage], (c) => c.rules.setEnabled({ ruleId: ID, on: true })],
  'rules.dryRun': [[manage], (c) => c.rules.dryRun({ definition: {} })],
  'rules.dismissTrouble': [[manage], (c) => c.rules.dismissTrouble({ ruleId: ID })],
  'rules.closeSentBack': [
    ['automation.rule.approve'],
    (c) => c.rules.closeSentBack({ ruleId: ID, reason: 'why' }),
  ],
  'webhooks.endpoints': [[read, webhooks], (c) => c.webhooks.endpoints()],
  'webhooks.deliveries': [[read, webhooks], (c) => c.webhooks.deliveries({})],
  'webhooks.create': [[webhooks], (c) => c.webhooks.create({ name: 'x', url: 'nonsense' })],
  'webhooks.setActive': [[webhooks], (c) => c.webhooks.setActive({ id: ID, active: false })],
  'webhooks.sendTest': [[webhooks], (c) => c.webhooks.sendTest({ id: ID })],
  'tasks.mine': ['own', (c) => c.tasks.mine({})],
  'tasks.complete': ['own', (c) => c.tasks.complete({ id: ID })],
  'tasks.setItem': ['own', (c) => c.tasks.setItem({ taskId: ID, index: 0, done: true })],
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
];

describe.skipIf(!gate.available)('automation router', () => {
  let t: SeededTestDatabase;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedAutomationForTest(t);
    await t.client.db.update(orgs).set({ requireStaffMfa: false }).where(eq(orgs.id, t.orgId));
  }, 300_000);

  afterAll(async () => {
    await t?.drop();
  });

  const callerFor = (key: string | null) => {
    const user: SessionUser | null = key
      ? {
          userId: t.userId(key),
          orgId: t.orgId,
          userType: key === 'candidate' ? 'candidate' : 'staff',
          twoFactorEnabled: true,
        }
      : null;
    const context: Context = {
      pingDb: async () => ({ latencyMs: 0 }),
      getDb: () => t.client.db,
      getSessionUser: async () => user,
      request: {},
    };
    return createCaller(context);
  };

  const outcome = async (promise: Promise<unknown>) => {
    try {
      await promise;
      return 'ok';
    } catch (error) {
      if (error instanceof TRPCError) return error.code;
      throw error;
    }
  };

  it('has a case for every automation procedure', () => {
    const names = Object.keys(appRouter._def.procedures)
      .filter((name) => name.startsWith('automation.'))
      .map((name) => name.replace('automation.', ''));
    expect(names.sort()).toEqual(Object.keys(CASES).sort());
  });

  it.each(LOGINS)('refuses %s exactly what they may not do', async (login) => {
    const actor = await t.actor(login);
    const caller = callerFor(login);
    for (const [name, [needs, call]] of Object.entries(CASES)) {
      const allowed = needs === 'own' || needs.some((p) => hasPermission(actor, p));
      const result = await outcome(call(caller.automation));
      expect({ name, forbidden: result === 'FORBIDDEN' }).toEqual({ name, forbidden: !allowed });
    }
  });

  it('gives the rule permissions to administrators and HR administrators only', async () => {
    for (const login of LOGINS) {
      const actor = await t.actor(login);
      expect(hasPermission(actor, manage)).toBe(login === 'admin' || login === 'hradmin');
      expect(hasPermission(actor, 'automation.rule.approve')).toBe(
        login === 'admin' || login === 'hradmin',
      );
      expect(hasPermission(actor, webhooks)).toBe(login === 'admin');
    }
  });

  it('refuses a candidate and a signed-out caller everything', async () => {
    for (const [, call] of Object.values(CASES)) {
      expect(await outcome(call(callerFor(null).automation))).toBe('UNAUTHORIZED');
      expect(['FORBIDDEN']).toContain(await outcome(call(callerFor('candidate').automation)));
    }
  });
});
