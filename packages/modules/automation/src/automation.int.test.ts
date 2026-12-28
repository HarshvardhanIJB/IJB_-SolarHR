import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, desc, eq, sql } from '@solarhr/db/orm';
import {
  auditLog,
  automationRules,
  automationRuleVersions,
  automationRunActions,
  automationRuns,
  automationTasks,
  automationWebhookDeliveries,
  automationWebhookEndpoints,
  departments,
  helpdeskCases,
  notifications,
  rolePermissions,
  users,
} from '@solarhr/db';
import {
  approveRequest,
  businessDate,
  withScope,
  type Actor,
  type ScopedSession,
} from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { listCategories, raiseCase } from '@solarhr/module-helpdesk';
import { seedHelpdeskForTest } from '@solarhr/module-helpdesk/testing';
import { seedPeopleRequests } from '@solarhr/module-people/seed';
import { z } from 'zod';
import {
  completeTask,
  createEndpoint,
  defineAutomationTrigger,
  dryRun,
  getRule,
  listDeliveries,
  listMyTasks,
  listRuns,
  MAX_ATTEMPTS,
  myTaskColumns,
  ruleTasks,
  runAutomationSweep,
  runRule,
  runWebhookDeliveries,
  saveRule,
  sendTest,
  setRuleEnabled,
  signBody,
  validateDefinition,
} from './index';
import { addPerson, seedAutomationForTest, startReceiver, type Receiver } from './testing';
import { publicNet } from './webhook/send';

/*
 * Automation end to end on a real database: rules and their second person, firing once, who is
 * told, task privacy, schedules, the author's reach, and signed webhooks against a local receiver.
 */

const gate = await databaseTestGate();
const DAY = 86_400_000;
const zone = 'Asia/Kolkata';
const daysAgo = (n: number) => new Date(Date.now() - n * DAY);
const dayAgo = (n: number) => businessDate(zone, daysAgo(n));

describe.skipIf(!gate.available)('automation (database)', () => {
  let t: SeededTestDatabase;
  let receiver: Receiver;
  let admin: Actor;
  let hr: Actor;
  let exec: Actor;
  let manager: Awaited<ReturnType<typeof addPerson>>;
  let joiner: Awaited<ReturnType<typeof addPerson>>;
  const db = () => t.client.db;
  const as = <R>(actor: Actor, work: (s: ScopedSession) => Promise<R>) =>
    withScope(db(), actor, work);
  const code = async (promise: PromiseLike<unknown>): Promise<string | null> => {
    try {
      await promise;
      return null;
    } catch (error) {
      return (error as { code?: string }).code ?? (error as Error).message;
    }
  };

  const rule = async (id: string) => {
    const [row] = await db().select().from(automationRules).where(eq(automationRules.id, id));
    return row!;
  };
  const run = async (id: string, now = new Date()) => runRule(db(), await rule(id), { now });
  const runsOf = (ruleId: string) =>
    db().select().from(automationRuns).where(eq(automationRuns.ruleId, ruleId));
  const actionsOf = (ruleId: string) =>
    db()
      .select({
        kind: automationRunActions.kind,
        outcome: automationRunActions.outcome,
        reason: automationRunActions.reasonCode,
        to: automationRunActions.recipientUserId,
      })
      .from(automationRunActions)
      .innerJoin(automationRuns, eq(automationRuns.id, automationRunActions.runId))
      .where(eq(automationRuns.ruleId, ruleId));
  const alertsOf = (userId: string) =>
    db()
      .select()
      .from(notifications)
      .where(
        and(eq(notifications.userId, userId), eq(notifications.eventKey, 'automation.rule.alert')),
      )
      .orderBy(desc(notifications.createdAt));

  const notifyManager = {
    kind: 'notify',
    to: { type: 'manager' },
    title: 'A new colleague',
    message: '{{personName}} joined on {{date}}.',
  };
  const joinedRule = (actions: unknown[], extra: Record<string, unknown> = {}) => ({
    trigger: { key: 'person.joined' },
    conditions: [],
    actions,
    hourlyCap: 50,
    ...extra,
  });
  /** Saved and switched on ten days ago, so the joiner of two days ago is news to it. */
  const save = async (name: string, definition: unknown, by: Actor = hr) => {
    const since = daysAgo(10);
    const saved = await as(by, (s) => saveRule(s, { name, definition }, since));
    if (!saved.waiting) {
      await as(by, (s) => setRuleEnabled(s, { ruleId: saved.ruleId, on: true }, since));
    }
    return saved;
  };
  const requestFor = async (ruleId: string, by: Actor) =>
    (await as(by, (s) => getRule(s, ruleId))).approval!.requestId;
  const approveAndEnable = async (ruleId: string, by: Actor, owner: Actor) => {
    const requestId = await requestFor(ruleId, by);
    await as(by, (s) => approveRequest(s, requestId));
    await as(owner, (s) => setRuleEnabled(s, { ruleId, on: true }, daysAgo(10)));
  };
  const endpoint = (name: string) =>
    as(admin, (s) => createEndpoint(s, { name, url: 'https://hooks.receiver.example/in' }));

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedPeopleRequests(db(), t.orgId);
    await seedHelpdeskForTest(t);
    await seedAutomationForTest(t);
    receiver = await startReceiver();
    admin = await t.actor('admin');
    hr = await t.actor('hradmin');
    exec = await t.actor('hrexec');
    manager = await addPerson(t, { name: 'Mina Demo-Lead' });
    joiner = await addPerson(t, {
      name: 'Jay Demo-Joiner',
      reportsTo: manager.positionId,
      startDate: dayAgo(2),
    });
  }, 300_000);

  afterAll(async () => {
    await receiver?.close();
    await t?.drop();
  });

  it('fires an alert and a task, once, however often the same thing is seen', async () => {
    const saved = await save(
      'Welcome alert',
      joinedRule([
        notifyManager,
        {
          kind: 'task',
          to: { type: 'person', userId: hr.userId },
          title: 'Welcome {{personName}}',
          items: ['Show the site', 'Hand over a laptop'],
          dueInDays: 3,
        },
      ]),
    );
    expect(saved.waiting).toBe(false);

    // Two sweeps at once, then a third: the run log lets one through.
    const both = await Promise.all([run(saved.ruleId), run(saved.ruleId)]);
    expect(both[0].runs + both[1].runs).toBe(1);
    expect((await run(saved.ruleId)).runs).toBe(0);
    expect(await runsOf(saved.ruleId)).toHaveLength(1);

    const [alert] = await alertsOf(manager.actor.userId);
    expect(alert?.body).toBe(`Jay Demo-Joiner joined on ${dayAgo(2)}.`);
    const { tasks } = await as(hr, (s) => listMyTasks(s));
    expect(tasks.map((task) => task.title)).toContain('Welcome Jay Demo-Joiner');
    expect((await actionsOf(saved.ruleId)).map((a) => a.outcome)).toEqual(['done', 'done']);

    const audit = await db().select().from(auditLog).where(eq(auditLog.entityId, saved.ruleId));
    expect(audit.map((a) => a.action)).toEqual(
      expect.arrayContaining(['automation.rule.create', 'automation.rule.run']),
    );
  });

  it('shows a task to its assignee and the rule’s owner only', async () => {
    const [made] = await db()
      .select()
      .from(automationTasks)
      .where(eq(automationTasks.assigneeUserId, hr.userId!));
    const owned = await rule(made!.ruleId);
    expect(await as(hr, (s) => ruleTasks(s, owned))).toHaveLength(1);
    // Another administrator who may read the rule is told of no task, and cannot close it.
    expect(await as(admin, (s) => ruleTasks(s, owned))).toEqual([]);
    expect((await as(admin, (s) => listMyTasks(s))).tasks).toEqual([]);
    expect(await code(as(admin, (s) => completeTask(s, made!.id)))).toBe(
      'errors.automation.taskNotFound',
    );
    // What the home reads with the person's name.
    const counted = async () => {
      const [row] = await as(hr, (s) =>
        s.tx
          .select(myTaskColumns(t.orgId, hr.userId!, businessDate(zone)))
          .from(users)
          .where(eq(users.id, hr.userId!)),
      );
      return row;
    };
    expect(await counted()).toMatchObject({
      tasksOpen: 1,
      tasksOverdue: 0,
      tasksNextDue: made!.dueDate,
    });
    await as(hr, (s) => completeTask(s, made!.id));
    expect(await counted()).toMatchObject({ tasksOpen: 0, tasksNextDue: null });
    expect(await code(as(hr, (s) => completeTask(s, made!.id)))).toBe('errors.automation.taskDone');
  });

  it('tells nobody what they could not see themselves', async () => {
    const fixed = await addPerson(t, {
      name: 'Faiz Demo-Contract',
      reportsTo: manager.positionId,
      contractEndDate: businessDate(zone, new Date(Date.now() + 5 * DAY)),
    });
    const saved = await save('Contract ending', {
      trigger: { key: 'person.contract_ending', days: 30 },
      conditions: [],
      actions: [
        { ...notifyManager, message: '{{personName}}’s contract ends on {{date}}.' },
        {
          kind: 'notify',
          to: { type: 'person', userId: hr.userId },
          title: 'Contract ending',
          message: '{{personName}}’s contract ends on {{date}}.',
        },
      ],
      hourlyCap: 50,
    });
    expect((await run(saved.ruleId)).runs).toBe(1);
    const actions = await actionsOf(saved.ruleId);
    // The line manager holds no right to another person's profile; HR does.
    expect(actions.find((a) => a.to === manager.actor.userId)).toMatchObject({
      outcome: 'skipped',
      reason: 'recipient_may_not_see',
    });
    expect(actions.find((a) => a.to === hr.userId)).toMatchObject({ outcome: 'done' });
    const [run1] = await runsOf(saved.ruleId);
    expect(run1?.personId).toBe(fixed.personId);
  });

  it('keeps to its conditions, its cap and its author’s access', async () => {
    const [other] = await db()
      .select({ id: departments.id })
      .from(departments)
      .where(sql`${departments.id} <> ${joiner.departmentId}`)
      .limit(1);
    const elsewhere = await save(
      'Elsewhere only',
      joinedRule([notifyManager], {
        conditions: [{ field: 'departmentId', op: 'in', values: [other!.id] }],
      }),
    );
    expect((await run(elsewhere.ruleId)).runs).toBe(0);

    await addPerson(t, { name: 'Kiran Demo-Joiner', startDate: dayAgo(1) });
    const capped = await save('One an hour', joinedRule([notifyManager], { hourlyCap: 1 }));
    expect(await run(capped.ruleId)).toMatchObject({ runs: 1, held: 1 });
    // Held, not lost: it runs in the next hour.
    expect(await run(capped.ruleId, new Date(Date.now() + 2 * 3_600_000))).toMatchObject({
      runs: 1,
      held: 0,
    });

    const orphan = await save('Orphaned', joinedRule([notifyManager]));
    await db()
      .update(automationRules)
      .set({ ownerUserId: joiner.actor.userId })
      .where(eq(automationRules.id, orphan.ruleId));
    const lines: string[] = [];
    const sweep = await runAutomationSweep(db(), { warn: (line) => lines.push(line) });
    expect(sweep.errors).toBe(1);
    expect(sweep.rules).toBeGreaterThan(1);
    expect((await rule(orphan.ruleId)).lastErrorCode).toBe('errors.automation.ownerLostAccess');
    expect(lines.join('\n')).toContain(`org=${t.orgId}`);
    expect(await runsOf(orphan.ruleId)).toHaveLength(0);
  });

  it('runs a schedule once per slot, and only the latest of those missed', async () => {
    const at = (date: string, time: string) => new Date(`${date}T${time}:00+05:30`);
    // Saved on Friday 1 January 2027; Mondays at nine.
    const saved = await as(hr, (s) =>
      saveRule(
        s,
        {
          name: 'Monday reminder',
          enable: true,
          definition: {
            trigger: { key: 'schedule', every: 'week', weekday: 1, time: '09:00' },
            conditions: [],
            actions: [
              {
                kind: 'notify',
                to: { type: 'role', roleKey: 'hr_admin' },
                title: 'Monday',
                message: 'Look at the week.',
              },
            ],
            hourlyCap: 10,
          },
        },
        at('2027-01-01', '12:00'),
      ),
    );
    expect((await run(saved.ruleId, at('2027-01-04', '08:00'))).runs).toBe(0);
    expect((await run(saved.ruleId, at('2027-01-04', '09:02'))).runs).toBe(1);
    expect((await run(saved.ruleId, at('2027-01-04', '23:00'))).runs).toBe(0);
    // Three Mondays later: one run, for the latest.
    expect((await run(saved.ruleId, at('2027-01-27', '10:00'))).runs).toBe(1);
    const keys = (await runsOf(saved.ruleId)).map((r) => r.occurrenceKey).sort();
    expect(keys).toEqual(['slot:2027-01-04T09:00', 'slot:2027-01-25T09:00']);
  });

  it('shows who would be reached without doing anything', async () => {
    const before = await db().select().from(notifications);
    const result = await as(hr, (s) => dryRun(s, joinedRule([notifyManager])));
    expect(result.total).toBeGreaterThan(0);
    expect(result.matches.map((m) => m.personName)).toContain('Jay Demo-Joiner');
    expect(await db().select().from(notifications)).toHaveLength(before.length);
  });

  it('refuses what a rule may not say or do', async () => {
    const check = (definition: unknown) => code(as(hr, (s) => validateDefinition(s, definition)));
    expect(await check(joinedRule([{ ...notifyManager, message: '{{salary}}' }]))).toBe(
      'errors.automation.variable',
    );
    expect(await check(joinedRule([{ ...notifyManager, message: 'Salary 45000' }]))).toBe(
      'errors.notifications.sensitiveContent',
    );
    expect(await check(joinedRule([{ kind: 'set_field', field: 'people.bank', value: 'x' }]))).toBe(
      'errors.automation.field',
    );
    expect(
      await check(
        joinedRule([{ kind: 'set_field', field: 'help.case.priority', value: 'urgent' }]),
      ),
    ).toBe('errors.automation.fieldNotHere');

    defineAutomationTrigger({
      key: 'test.watches_priority',
      subject: 'person',
      conditionFields: [],
      variables: [],
      audience: ['helpdesk.case.work'],
      record: 'helpdesk.case',
      reads: ['help.case.priority'],
      params: z.strictObject({}),
      find: async () => [],
    });
    expect(
      await check({
        trigger: { key: 'test.watches_priority' },
        conditions: [],
        actions: [{ kind: 'set_field', field: 'help.case.priority', value: 'high' }],
        hourlyCap: 5,
      }),
    ).toBe('errors.automation.fieldLoops');
    expect(await code(as(exec, (s) => saveRule(s, { name: 'x', definition: {} })))).toBe(
      'errors.core.accessDenied',
    );
  });

  it('waits for a second person before a webhook or a field, keeping the old version', async () => {
    const hook = await endpoint('Accounts');
    const first = await save('Join feed', joinedRule([notifyManager]), admin);
    const changed = await as(admin, (s) =>
      saveRule(s, {
        ruleId: first.ruleId,
        name: 'Join feed',
        definition: joinedRule([{ kind: 'webhook', endpointId: hook.id, include: [] }]),
      }),
    );
    expect(changed.waiting).toBe(true);
    expect((await rule(first.ruleId)).activeVersionId).toBe(first.versionId);

    const requestId = await requestFor(first.ruleId, admin);
    // Its maker cannot approve it, and nor can someone without the permission.
    expect(await code(as(admin, (s) => approveRequest(s, requestId)))).not.toBeNull();
    expect(await code(as(exec, (s) => approveRequest(s, requestId)))).not.toBeNull();
    expect((await rule(first.ruleId)).activeVersionId).toBe(first.versionId);

    await as(hr, (s) => approveRequest(s, requestId));
    expect((await rule(first.ruleId)).activeVersionId).toBe(changed.versionId);

    // What was approved cannot be rewritten, nor where it sends.
    expect(
      await code(
        as(admin, (s) =>
          s.tx
            .update(automationRuleVersions)
            .set({ definition: {} })
            .where(eq(automationRuleVersions.id, changed.versionId)),
        ),
      ),
    ).not.toBeNull();
    expect(
      await code(
        as(admin, (s) =>
          s.tx
            .update(automationWebhookEndpoints)
            .set({ url: 'https://elsewhere.example/x' })
            .where(eq(automationWebhookEndpoints.id, hook.id)),
        ),
      ),
    ).not.toBeNull();
  });

  it('cannot be switched on unapproved, and says when nobody else may approve', async () => {
    const hook = await endpoint('Nobody to approve');
    await db()
      .delete(rolePermissions)
      .where(eq(rolePermissions.permission, 'automation.rule.approve'));
    try {
      // Only the maker's own role keeps it.
      const [adminRole] = await db()
        .execute<{ id: string }>(
          sql`select id from roles where org_id = ${t.orgId}::uuid and key = 'admin'`,
        )
        .then((r) => r.rows);
      await db().insert(rolePermissions).values({
        orgId: t.orgId,
        roleId: adminRole!.id,
        permission: 'automation.rule.approve',
      });
      const actor = await t.actor('admin');
      const saved = await as(actor, (s) =>
        saveRule(s, {
          name: 'Waits',
          definition: joinedRule([{ kind: 'webhook', endpointId: hook.id, include: [] }]),
        }),
      );
      const detail = await as(actor, (s) => getRule(s, saved.ruleId));
      expect(detail.approval).toMatchObject({ canDecide: false, approverNames: [] });
      expect(
        await code(as(actor, (s) => setRuleEnabled(s, { ruleId: saved.ruleId, on: true }))),
      ).toBe('errors.automation.notApproved');
    } finally {
      const hrAdminRole = await db().execute<{ id: string }>(
        sql`select id from roles where org_id = ${t.orgId}::uuid and key = 'hr_admin'`,
      );
      await db()
        .insert(rolePermissions)
        .values({
          orgId: t.orgId,
          roleId: hrAdminRole.rows[0]!.id,
          permission: 'automation.rule.approve',
        })
        .onConflictDoNothing();
      hr = await t.actor('hradmin');
      admin = await t.actor('admin');
    }
  });

  it('raises a help request’s priority through an approved rule, and only upward', async () => {
    const categories = await as(joiner.actor, (s) => listCategories(s));
    const { id } = await as(joiner.actor, (s) =>
      raiseCase(s, {
        categoryId: categories.find((c) => c.key === 'leave')!.id,
        priority: 'low',
        subject: 'A question about leave',
        body: 'How many days do I have?',
      }),
    );
    const saved = await as(admin, (s) =>
      saveRule(s, {
        name: 'Raise waiting help',
        definition: {
          trigger: { key: 'help.waiting', days: 0 },
          conditions: [],
          actions: [{ kind: 'set_field', field: 'help.case.priority', value: 'high' }],
          hourlyCap: 20,
        },
      }),
    );
    await approveAndEnable(saved.ruleId, hr, admin);
    expect((await run(saved.ruleId, new Date(Date.now() + 60_000))).runs).toBe(1);
    const [after] = await db().select().from(helpdeskCases).where(eq(helpdeskCases.id, id));
    expect(after?.priority).toBe('high');
    const history = await as(admin, (s) => listRuns(s, { ruleId: saved.ruleId }));
    expect(history[0]?.actions[0]).toMatchObject({ kind: 'set_field', outcome: 'done' });
  });

  it('signs a webhook, logs each try, retries with a longer wait and gives up', async () => {
    const hook = await endpoint('Receiver');
    const [stored] = await db()
      .select()
      .from(automationWebhookEndpoints)
      .where(eq(automationWebhookEndpoints.id, hook.id));
    expect(stored?.secretEnc).not.toContain(hook.secret);

    const saved = await as(admin, (s) =>
      saveRule(s, {
        name: 'Tell accounts',
        definition: joinedRule([{ kind: 'webhook', endpointId: hook.id, include: ['personName'] }]),
      }),
    );
    await approveAndEnable(saved.ruleId, hr, admin);
    // Nothing else is waiting to be sent while this delivery is watched.
    await db().execute(
      sql`update automation_webhook_deliveries set status = 'not_sent' where status = 'queued'`,
    );
    const start = new Date();
    expect((await run(saved.ruleId, start)).runs).toBeGreaterThan(0);
    const mine = () => as(admin, (s) => listDeliveries(s, { ruleId: saved.ruleId }));
    const queued = (await mine()).length;
    receiver.requests.length = 0;

    receiver.answer.status = 500;
    const send = (after: number) =>
      runWebhookDeliveries(db(), {
        now: new Date(start.getTime() + after),
        net: receiver.net,
        warn: () => undefined,
      });
    expect(await send(0)).toMatchObject({ retried: queued, delivered: 0 });
    expect((await mine())[0]).toMatchObject({
      status: 'queued',
      attempts: 1,
      responseStatus: 500,
      lastError: 'http_error',
    });
    expect(await send(30_000)).toMatchObject({ retried: 0, delivered: 0 });

    receiver.answer.status = 200;
    expect(await send(61_000)).toMatchObject({ delivered: queued });
    expect((await mine())[0]).toMatchObject({ status: 'delivered', attempts: 2, lastError: null });

    const last = receiver.requests[receiver.requests.length - 1]!;
    expect(last.headers['x-solarhr-signature']).toBe(
      signBody(hook.secret, last.headers['x-solarhr-timestamp'] as string, last.body),
    );
    const body = JSON.parse(last.body) as Record<string, unknown>;
    expect(body).toMatchObject({ event: 'automation.person.joined' });
    // Only what was ticked: a name, no email, no code.
    expect(Object.keys(body.person as object)).toEqual(['personName']);
    expect(JSON.stringify(body)).not.toContain('@demo');

    // The secret is in no audit row.
    const audit = await db().select().from(auditLog);
    // The rows carry a BigInt sequence number, which plain JSON cannot write.
    const written = JSON.stringify(audit, (_key, value: unknown) =>
      typeof value === 'bigint' ? String(value) : value,
    );
    expect(written).toContain('automation.webhook');
    expect(written).not.toContain(hook.secret);

    receiver.answer.status = 500;
    const { deliveryId } = await as(admin, (s) => sendTest(s, hook.id, start));
    for (let i = 1; i <= MAX_ATTEMPTS; i += 1) await send(i * 7 * 3_600_000);
    const [given] = await db()
      .select()
      .from(automationWebhookDeliveries)
      .where(eq(automationWebhookDeliveries.id, deliveryId));
    expect(given).toMatchObject({ status: 'failed', attempts: MAX_ATTEMPTS });
  });

  it('sends nothing to a private address and nothing from a demo', async () => {
    const hook = await endpoint('Rebound');
    const private_ = await as(admin, (s) => sendTest(s, hook.id));
    receiver.requests.length = 0;
    await runWebhookDeliveries(db(), {
      net: { ...publicNet, resolve: async () => [{ address: '10.0.0.9', family: 4 }] },
      warn: () => undefined,
    });
    const row = async (id: string) =>
      (
        await db()
          .select()
          .from(automationWebhookDeliveries)
          .where(eq(automationWebhookDeliveries.id, id))
      )[0];
    expect(await row(private_.deliveryId)).toMatchObject({
      status: 'failed',
      attempts: 1,
      lastError: 'address_refused',
    });

    const demo = await as(admin, (s) => sendTest(s, hook.id));
    await runWebhookDeliveries(db(), { demo: true, net: receiver.net });
    expect(await row(demo.deliveryId)).toMatchObject({
      status: 'not_sent',
      lastError: 'demo_site',
    });
    expect(receiver.requests).toHaveLength(0);
  });

  it('refuses a private or unencrypted address when it is added', async () => {
    const add = (url: string) => code(as(admin, (s) => createEndpoint(s, { name: 'x', url })));
    expect(await add('https://10.0.0.5/x')).toBe('errors.automation.url.address');
    expect(await add('http://hooks.receiver.example')).toBe('errors.automation.url.not_https');
    expect(await add('https://hooks.receiver.example:8443')).toBe('errors.automation.url.port');
    // Adding an address is not part of managing rules.
    expect(
      await code(as(hr, (s) => createEndpoint(s, { name: 'x', url: 'https://a.example' }))),
    ).toBe('errors.core.accessDenied');
  });
});
