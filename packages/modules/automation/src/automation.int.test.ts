import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, asc, desc, eq, sql } from '@solarhr/db/orm';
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
  documents,
  documentTypes,
  helpdeskCases,
  notifications,
  roleAssignments,
  rolePermissions,
  roles,
  users,
} from '@solarhr/db';
import {
  approveRequest,
  businessDate,
  createDelegation,
  loadActor,
  sendBackRequest,
  withScope,
  type Actor,
  type ScopedSession,
} from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { listCategories, raiseCase, raiseCasePriority } from '@solarhr/module-helpdesk';
import { seedHelpdeskForTest } from '@solarhr/module-helpdesk/testing';
import { seedPeopleRequests } from '@solarhr/module-people/seed';
import { z } from 'zod';
import {
  addDays,
  closeSentBack,
  completeTask,
  createEndpoint,
  defineAutomationTrigger,
  dismissTrouble,
  dryRun,
  getRule,
  listDeliveries,
  listEndpoints,
  listMyTasks,
  listRules,
  listRuns,
  MAX_ATTEMPTS,
  myTaskColumns,
  ruleTasks,
  runAutomationSweep,
  runRule,
  runWebhookDeliveries,
  saveRule,
  sendTest,
  setEndpointActive,
  setRuleEnabled,
  signBody,
  spokenDate,
  validateDefinition,
  type WebhookNet,
} from './index';
import {
  addLogin,
  addPerson,
  seedAutomationForTest,
  startReceiver,
  type Receiver,
} from './testing';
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
    expect(alert?.body).toBe(`Jay Demo-Joiner joined on ${spokenDate(dayAgo(2))}.`);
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
    expect(await as(hr, (s) => ruleTasks(s, owned.id))).toHaveLength(1);
    // Another administrator who may read the rule is told of no task, and cannot close it.
    expect(await as(admin, (s) => ruleTasks(s, owned.id))).toEqual([]);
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
    const ends = {
      trigger: { key: 'person.contract_ending', days: 30 },
      conditions: [],
      hourlyCap: 50,
    };
    const message = '{{personName}}’s contract ends on {{date}}.';
    // A line manager's view of a profile holds no dates: the pairing is refused when saved.
    expect(
      await code(
        as(hr, (s) => validateDefinition(s, { ...ends, actions: [{ ...notifyManager, message }] })),
      ),
    ).toBe('errors.automation.managerNeverSees');
    const saved = await save('Contract ending', {
      ...ends,
      actions: [
        {
          kind: 'notify',
          to: { type: 'person', userId: hr.userId },
          title: 'Contract ending',
          message,
        },
      ],
    });
    expect((await run(saved.ruleId)).runs).toBe(1);
    expect((await actionsOf(saved.ruleId)).map((a) => a.outcome)).toEqual(['done']);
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
    const log = await runsOf(saved.ruleId);
    expect(
      log
        .filter((r) => r.status !== 'missed')
        .map((r) => r.occurrenceKey)
        .sort(),
    ).toEqual(['slot:2027-01-04T09:00', 'slot:2027-01-25T09:00']);
    // The two passed over are written down, on one line.
    expect(log.filter((r) => r.status === 'missed').map((r) => r.detail)).toEqual([
      { from: '2027-01-11', to: '2027-01-18', count: 2 },
    ]);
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
      'errors.automation.blockedText',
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
      keepsForDays: () => null,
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
      // Giving somebody the permission afterwards assigns them nothing: the screen must not say
      // they can approve it.
      const role = await db().execute<{ id: string }>(
        sql`select id from roles where org_id = ${t.orgId}::uuid and key = 'hr_admin'`,
      );
      await db().insert(rolePermissions).values({
        orgId: t.orgId,
        roleId: role.rows[0]!.id,
        permission: 'automation.rule.approve',
      });
      const later = await as(actor, (s) => getRule(s, saved.ruleId));
      expect(later.approval?.approverNames).toEqual([]);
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
    // Written as the system acting for the rule, not as the person who wrote the rule.
    const [written] = await db()
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.action, 'helpdesk.case.priority'), eq(auditLog.entityId, id)));
    expect(written).toMatchObject({
      actorType: 'system',
      actorUserId: null,
      metadata: { automationRuleId: saved.ruleId },
    });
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

  /* ── Recipients and words that could never work ─────────────────────────────────────────── */

  it('refuses, when saved, a recipient who could never be told', async () => {
    const check = (trigger: Record<string, unknown>, to: Record<string, unknown>) =>
      code(
        as(hr, (s) =>
          validateDefinition(s, {
            trigger,
            conditions: [],
            actions: [{ kind: 'notify', to, title: 'x', message: 'x' }],
            hourlyCap: 5,
          }),
        ),
      );
    const documents = { key: 'person.document_expiring', days: 30 };
    expect(await check({ key: 'help.waiting', days: 1 }, { type: 'manager' })).toBe(
      'errors.automation.managerNeverSees',
    );
    expect(await check(documents, { type: 'manager' })).toBe('errors.automation.managerNeverSees');
    expect(await check(documents, { type: 'role', roleKey: 'employee' })).toBe(
      'errors.automation.roleNeverSees',
    );
    expect(await check(documents, { type: 'person', userId: joiner.actor.userId })).toBe(
      'errors.automation.personNeverSees',
    );
    expect(await check(documents, { type: 'role', roleKey: 'hr_admin' })).toBeNull();
  });

  it('sends ordinary HR wording with a date, and refuses at save what would be refused', async () => {
    const saved = await save(
      'Police verification',
      joinedRule([
        {
          ...notifyManager,
          title: 'Police verification',
          message: 'Police verification for {{personName}} ends {{date}}',
        },
        {
          kind: 'task',
          to: { type: 'person', userId: hr.userId },
          title: 'Complete background verification',
          items: ['Verification code of conduct signed'],
          dueInDays: 3,
        },
      ]),
    );
    expect((await run(saved.ruleId)).runs).toBeGreaterThan(0);
    const done = await actionsOf(saved.ruleId);
    expect(done.filter((a) => a.outcome === 'failed')).toEqual([]);
    expect(done.some((a) => a.kind === 'task' && a.outcome === 'done')).toBe(true);
    const [alert] = await alertsOf(manager.actor.userId);
    expect(alert?.body).toContain(`ends ${spokenDate(dayAgo(2))}`);

    const tried = await as(hr, (s) =>
      dryRun(s, {
        trigger: { key: 'person.contract_ending', days: 200 },
        conditions: [],
        // To HR: a line manager may not be chosen for a contract's end at all.
        actions: [
          {
            ...notifyManager,
            to: { type: 'person', userId: hr.userId },
            message: 'Salary review in {{days}} days',
          },
        ],
        hourlyCap: 5,
      }),
    ).catch((error: unknown) => error as { code?: string; phrase?: string });
    expect(tried).toMatchObject({
      code: 'errors.automation.blockedText',
      phrase: 'Salary review in 200 days',
    });
  });

  /* ── What a run is called, and what is written down ─────────────────────────────────────── */

  it('says “nothing” of a run that told nobody, and marks the rule', async () => {
    // Nobody above them: “their manager” finds no one.
    const solo = await addPerson(t, { name: 'Sol Demo-Alone', startDate: dayAgo(1) });
    const saved = await save('Told nobody', joinedRule([notifyManager]));
    await run(saved.ruleId);
    const theirs = (await runsOf(saved.ruleId)).find((r) => r.personId === solo.personId);
    expect(theirs?.status).toBe('nothing');
    expect((await rule(saved.ruleId)).troubleCode).toBe('did_nothing');
  });

  it('tries again after a passing database fault, and marks a lasting one', async () => {
    const task = {
      kind: 'task',
      to: { type: 'person', userId: hr.userId },
      title: 'Check the desk',
      items: [],
      dueInDays: 1,
    };
    const fail = async (errcode: string) => {
      await db().execute(
        sql.raw(`
          create or replace function test_fail_tasks() returns trigger language plpgsql as
          $$ begin raise exception 'test fault' using errcode = '${errcode}'; end $$`),
      );
      await db().execute(
        sql.raw(`create trigger test_fail_tasks before insert on automation_tasks
                 for each row execute function test_fail_tasks()`),
      );
    };
    const mend = () => db().execute(sql.raw('drop trigger test_fail_tasks on automation_tasks'));

    const passing = await save('Passing fault', joinedRule([task]));
    await fail('40001');
    const lines: string[] = [];
    const first = await runRule(db(), await rule(passing.ruleId), {
      warn: (line) => lines.push(line),
    });
    await mend();
    expect(first.runs).toBe(0);
    expect(await runsOf(passing.ruleId)).toEqual([]);
    expect((await rule(passing.ruleId)).lastErrorCode).toBe('database.40001');
    expect(lines.join('\n')).toMatch(/rule=.* name=/);
    expect((await run(passing.ruleId)).runs).toBeGreaterThan(0);

    const lasting = await save('Lasting fault', joinedRule([task]));
    await fail('23514');
    await runRule(db(), await rule(lasting.ruleId), { warn: () => undefined });
    await mend();
    expect([...new Set((await runsOf(lasting.ruleId)).map((r) => r.status))]).toEqual(['failed']);
    expect((await rule(lasting.ruleId)).troubleCode).toBe('failed_actions');
  });

  it('keeps count of what the cap holds, and writes down what it drops', async () => {
    const today = businessDate(zone);
    const at = (time: string) => new Date(`${today}T${time}:00+05:30`);
    for (const name of ['Cap Demo-One', 'Cap Demo-Two']) {
      await addPerson(t, { name, contractEndDate: today });
    }
    const saved = await save('Ends today', {
      trigger: { key: 'person.contract_ending', days: 0 },
      conditions: [],
      actions: [{ ...notifyManager, to: { type: 'person', userId: hr.userId } }],
      hourlyCap: 1,
    });
    // (The rule also notes the days before today on which it was never checked.)
    const statuses = async () =>
      (await runsOf(saved.ruleId))
        .map((r) => r.status)
        .filter((status) => status !== 'missed')
        .sort();

    expect(await run(saved.ruleId, at('10:00'))).toMatchObject({ runs: 1, held: 1 });
    expect(await statuses()).toEqual(['done', 'dropped']);
    expect(await rule(saved.ruleId)).toMatchObject({ heldCount: 1 });
    expect((await rule(saved.ruleId)).cappedAt).not.toBeNull();
    // Room after all, the same day: it runs, and the line stops saying dropped.
    expect(await run(saved.ruleId, at('12:00'))).toMatchObject({ runs: 1, held: 0 });
    expect(await statuses()).toEqual(['done', 'done']);
    expect(await rule(saved.ruleId)).toMatchObject({ heldCount: 0, cappedAt: null });
  });

  it('writes down the days a rule was not checked', async () => {
    const saved = await save('Checked late', {
      trigger: { key: 'person.contract_ending', days: 0 },
      conditions: [],
      actions: [{ ...notifyManager, to: { type: 'person', userId: hr.userId } }],
      hourlyCap: 50,
    });
    await db()
      .update(automationRules)
      .set({ lastCheckedAt: daysAgo(6) })
      .where(eq(automationRules.id, saved.ruleId));
    await run(saved.ruleId);
    const missed = (await runsOf(saved.ruleId)).filter((r) => r.status === 'missed');
    expect(missed.map((r) => r.detail)).toEqual([{ from: dayAgo(5), to: dayAgo(1) }]);
    // A line about what was missed is not a run.
    const listed = (await as(hr, (s) => listRules(s))).find((r) => r.id === saved.ruleId);
    const ran = (await runsOf(saved.ruleId)).filter((r) => r.status !== 'missed');
    expect(listed?.runsLast30Days).toBe(ran.length);
  });

  it('carries on to the next rule when one rule cannot even be noted', async () => {
    const stuck = await save('Stuck', joinedRule([notifyManager]));
    const after = await save('After the stuck one', joinedRule([notifyManager]));
    await db().execute(
      sql.raw(`
        create or replace function test_stick() returns trigger language plpgsql as
        $$ begin
          if old.id = '${stuck.ruleId}' and new.last_checked_at is distinct from old.last_checked_at
             or old.id = '${stuck.ruleId}' and new.last_error_code is not null then
            raise exception 'test fault';
          end if;
          return new;
        end $$`),
    );
    await db().execute(
      sql.raw(`create trigger test_stick before update on automation_rules
               for each row execute function test_stick()`),
    );
    try {
      const lines: string[] = [];
      await runAutomationSweep(db(), { warn: (line) => lines.push(line) });
      expect(lines.join('\n')).toContain(`rule=${stuck.ruleId} not noted`);
      expect((await runsOf(after.ruleId)).length).toBeGreaterThan(0);
    } finally {
      await db().execute(sql.raw('drop trigger test_stick on automation_rules'));
    }
  });

  /* ── Webhooks that fail ─────────────────────────────────────────────────────────────────── */

  it('gives up on a failing webhook, even one that cannot be signed, and tells the owner', async () => {
    const hook = await endpoint('Broken secret');
    const saved = await as(admin, (s) =>
      saveRule(s, {
        name: 'Never arrives',
        definition: joinedRule([{ kind: 'webhook', endpointId: hook.id, include: [] }]),
      }),
    );
    await approveAndEnable(saved.ruleId, hr, admin);
    await db().execute(
      sql`update automation_webhook_deliveries set status = 'not_sent' where status = 'queued'`,
    );
    // Only the database's owner can do this: the app's role may not change a secret.
    await db()
      .update(automationWebhookEndpoints)
      .set({ secretEnc: 'not a sealed value' })
      .where(eq(automationWebhookEndpoints.id, hook.id));
    const start = new Date();
    expect((await run(saved.ruleId, start)).runs).toBeGreaterThan(0);
    const send = (after: number) =>
      runWebhookDeliveries(db(), {
        now: new Date(start.getTime() + after),
        net: receiver.net,
        warn: () => undefined,
      });
    await send(0);
    const mine = () => as(admin, (s) => listDeliveries(s, { ruleId: saved.ruleId }));
    expect((await mine())[0]).toMatchObject({
      status: 'queued',
      attempts: 1,
      lastError: 'send_failed',
    });
    for (let i = 1; i < MAX_ATTEMPTS; i += 1) await send(i * 7 * 3_600_000);
    expect([...new Set((await mine()).map((d) => d.status))]).toEqual(['failed']);
    expect((await rule(saved.ruleId)).troubleCode).toBe('webhook_failed');
    const notices = await db()
      .select()
      .from(notifications)
      .where(
        and(
          eq(notifications.userId, admin.userId!),
          eq(notifications.eventKey, 'automation.webhook.failed'),
        ),
      );
    expect(notices[0]?.body).toContain('Never arrives');
    // History says what became of the message, not only that it was queued.
    const [history] = await as(admin, (s) => listRuns(s, { ruleId: saved.ruleId }));
    expect(history?.actions[0]?.delivery).toEqual({ status: 'failed', lastError: 'send_failed' });
  });

  /* ── Reach, what an approver sees, and handing a rule over ──────────────────────────────── */

  /** A role made for one test: only the grants named. */
  const role = async (key: string, grants: [string, 'team' | null][]) => {
    const [made] = await db()
      .insert(roles)
      .values({ orgId: t.orgId, key, name: key })
      .returning({ id: roles.id });
    await db()
      .insert(rolePermissions)
      .values(
        grants.map(([permission, scopeLimit]) => ({
          orgId: t.orgId,
          roleId: made!.id,
          permission,
          scopeLimit,
        })),
      );
  };
  const webhookRule = async (name: string) => {
    const hook = await endpoint(`${name} address`);
    const definition = joinedRule([{ kind: 'webhook', endpointId: hook.id, include: [] }]);
    const saved = await as(admin, (s) => saveRule(s, { name, definition }));
    return { ...saved, definition };
  };

  it('checks each variable: a name may be told where its date may not', async () => {
    await role('basic_lead', [['people.profile.basic.read', 'team']]);
    const lead = await addPerson(t, { name: 'Bina Demo-Lead', roleKey: 'basic_lead' });
    await addPerson(t, {
      name: 'Ravi Demo-Report',
      reportsTo: lead.positionId,
      startDate: dayAgo(1),
    });
    const outcome = async (name: string, message: string) => {
      const saved = await save(name, joinedRule([{ ...notifyManager, message }]));
      await run(saved.ruleId);
      return (await actionsOf(saved.ruleId)).find((a) => a.to === lead.actor.userId);
    };
    expect(await outcome('Name only', '{{personName}} joined.')).toMatchObject({
      outcome: 'done',
    });
    expect(await outcome('With the date', '{{personName}} joined on {{date}}.')).toMatchObject({
      outcome: 'skipped',
      reason: 'recipient_may_not_see',
    });
  });

  it('names a person in the history only to someone who may see that about them', async () => {
    await role('basic_reader', [
      ['automation.rule.read', null],
      ['people.profile.basic.read', null],
    ]);
    const reader = await addLogin(t, { name: 'Bela Demo-Reader', roleKey: 'basic_reader' });
    const [contract] = await db()
      .select({ id: automationRules.id })
      .from(automationRules)
      .where(eq(automationRules.name, 'Contract ending'));
    const namesFor = async (actor: Actor) =>
      (await as(actor, (s) => listRuns(s, { ruleId: contract!.id }))).filter((r) => r.hasPerson);
    const theirs = await namesFor(reader);
    expect(theirs.length).toBeGreaterThan(0);
    expect(theirs.map((r) => r.personName)).toEqual(theirs.map(() => null));
    expect((await namesFor(hr)).map((r) => r.personName)).toContain('Faiz Demo-Contract');
  });

  it('shows an approver where it sends, and the address itself only to who manages them', async () => {
    const hook = await as(admin, (s) =>
      createEndpoint(s, {
        name: 'Token in the path',
        url: 'https://hooks.receiver.example/in/invented-token-1234?k=abc',
      }),
    );
    const saved = await as(admin, (s) =>
      saveRule(s, {
        name: 'Sends somewhere',
        definition: joinedRule([{ kind: 'webhook', endpointId: hook.id, include: [] }]),
      }),
    );
    const seen = await as(hr, (s) => getRule(s, saved.ruleId));
    expect(seen.names.endpoints).toEqual([
      { id: hook.id, name: 'Token in the path', host: 'hooks.receiver.example' },
    ]);
    const urlFor = async (actor: Actor) =>
      (await as(actor, (s) => listEndpoints(s))).find((e) => e.id === hook.id)?.url;
    expect(await urlFor(hr)).toBe('https://hooks.receiver.example');
    expect(await urlFor(admin)).toContain('invented-token-1234');
    const audit = await db().select({ after: auditLog.after }).from(auditLog);
    expect(JSON.stringify(audit)).not.toContain('invented-token');
    expect(JSON.stringify(seen)).not.toContain('invented-token');
  });

  it('lets a delegate decide for the maker on another’s rule, never on the maker’s own', async () => {
    await role('late_approver', [
      ['automation.rule.read', null],
      ['people.celebrations.read', null],
    ]);
    const helper = await addLogin(t, { name: 'Dev Demo-Helper', roleKey: 'late_approver' });
    // The administrator wrote one rule and is asked to approve one that HR wrote.
    const theirs = await webhookRule('Delegated, their own');
    const others = await as(hr, (s) =>
      saveRule(s, {
        name: 'Delegated, another’s',
        definition: {
          trigger: { key: 'help.waiting', days: 9 },
          conditions: [],
          actions: [{ kind: 'set_field', field: 'help.case.priority', value: 'high' }],
          hourlyCap: 5,
        },
      }),
    );
    const own = await requestFor(theirs.ruleId, hr);
    const another = await requestFor(others.ruleId, admin);
    // Given the permission after both were sent: assigned to neither, yet allowed to decide.
    const [late] = await db()
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.orgId, t.orgId), eq(roles.key, 'late_approver')));
    await db()
      .insert(rolePermissions)
      .values({ orgId: t.orgId, roleId: late!.id, permission: 'automation.rule.approve' });
    const today = businessDate(zone);
    const lasting = { startsOn: today, endsOn: businessDate(zone, new Date(Date.now() + DAY)) };
    await as(admin, (s) => createDelegation(s, { delegateId: helper.userId, ...lasting }));
    const actor = await loadActor(db(), { orgId: t.orgId, userId: helper.userId });
    const forAdmin = (requestId: string) =>
      code(as(actor, (s) => approveRequest(s, requestId, { onBehalfOf: admin.userId! })));

    // Through the delegation this login can decide…
    expect(await forAdmin(another)).toBeNull();
    // …and still not the delegator's own rule.
    expect(await forAdmin(own)).not.toBeNull();
    expect((await rule(theirs.ruleId)).activeVersionId).toBeNull();
    // Nor may the maker decide it as somebody else's delegate.
    await as(hr, (s) => createDelegation(s, { delegateId: admin.userId!, ...lasting }));
    expect(
      await code(as(admin, (s) => approveRequest(s, own, { onBehalfOf: hr.userId! }))),
    ).not.toBeNull();
  });

  it('lets an approver close a sent-back version whose author has gone', async () => {
    const saved = await webhookRule('Stranded');
    const requestId = await requestFor(saved.ruleId, hr);
    await as(hr, (s) => sendBackRequest(s, requestId, { comment: 'Say what it is for.' }));
    const again = () =>
      as(hr, (s) =>
        saveRule(s, {
          ruleId: saved.ruleId,
          name: 'Stranded',
          definition: joinedRule([notifyManager]),
        }),
      );
    expect(await code(again())).toBe('errors.automation.alreadyWaiting');
    expect((await as(hr, (s) => getRule(s, saved.ruleId))).approval?.canClose).toBe(true);
    await as(hr, (s) => closeSentBack(s, { ruleId: saved.ruleId, reason: 'Its author has left' }));
    // The author is told, with the reason: a withdrawal by the system sends nothing itself.
    const [told] = await noticesOf(admin.userId!, 'automation.rule.closed');
    expect(told?.body).toContain('Stranded');
    expect(told?.body).toContain('Its author has left');
    expect(await code(again())).toBeNull();
    const audit = await db()
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'automation.rule.close_sent_back'));
    expect(audit.map((a) => a.entityId)).toContain(saved.ruleId);
  });

  it('shows the tasks of a version only to whoever wrote it', async () => {
    const task = {
      kind: 'task',
      to: { type: 'manager' },
      title: 'Meet {{personName}}',
      items: [],
      dueInDays: 1,
    };
    const first = await save('Changes hands', joinedRule([task]));
    await run(first.ruleId);
    const seenBy = async (actor: Actor) => as(actor, (s) => ruleTasks(s, first.ruleId));
    expect((await seenBy(hr)).length).toBeGreaterThan(0);
    await as(admin, (s) =>
      saveRule(s, {
        ruleId: first.ruleId,
        name: 'Changes hands',
        definition: joinedRule([notifyManager]),
      }),
    );
    expect((await rule(first.ruleId)).ownerUserId).toBe(admin.userId);
    expect(await seenBy(admin)).toEqual([]);
    expect((await seenBy(hr)).length).toBeGreaterThan(0);
  });

  it('tells nobody outside what the author can see', async () => {
    const [here, there] = await db()
      .select({ id: departments.id })
      .from(departments)
      .where(eq(departments.orgId, t.orgId))
      .orderBy(asc(departments.code))
      .limit(2);
    const login = await addLogin(t, { name: 'Dia Demo-DeptHR', roleKey: 'hr_admin' });
    await db()
      .update(roleAssignments)
      .set({ scopeType: 'department', scopeRef: here!.id })
      .where(eq(roleAssignments.userId, login.userId));
    const author = await loadActor(db(), { orgId: t.orgId, userId: login.userId });
    const outside = await addPerson(t, {
      name: 'Omar Demo-Elsewhere',
      roleKey: 'director',
      departmentId: there!.id,
    });
    const saved = await save(
      'Department only',
      joinedRule([
        {
          kind: 'notify',
          to: { type: 'person', userId: outside.actor.userId },
          title: 'Joined',
          message: '{{personName}} joined.',
        },
      ]),
      author,
    );
    expect((await run(saved.ruleId)).runs).toBeGreaterThan(0);
    expect([...new Set((await actionsOf(saved.ruleId)).map((a) => a.reason))]).toEqual([
      'recipient_outside_author',
    ]);
  });

  it('signs each delivery at its own time, and bounds a batch', async () => {
    const hook = await endpoint('Slow batch');
    const clear = () =>
      db().execute(
        sql`update automation_webhook_deliveries set status = 'not_sent' where status in ('queued', 'sending')`,
      );
    await clear();
    const start = new Date();
    const queueTwo = async () => {
      await as(admin, (s) => sendTest(s, hook.id, start));
      await as(admin, (s) => sendTest(s, hook.id, start));
    };
    let ticks = 0;
    const clock = () => new Date(start.getTime() + 20_000 * ticks++);
    receiver.answer.status = 200;
    receiver.requests.length = 0;

    await queueTwo();
    await runWebhookDeliveries(db(), { clock, net: receiver.net, batchMs: 600_000 });
    const stamps = receiver.requests.map((r) => r.headers['x-solarhr-timestamp']);
    expect(new Set(stamps).size).toBe(2);

    await queueTwo();
    ticks = 0;
    expect(
      await runWebhookDeliveries(db(), { clock, net: receiver.net, batchMs: 30_000 }),
    ).toMatchObject({ delivered: 1 });

    // An address that does not answer is tried once in a batch, not once for each message.
    await clear();
    await queueTwo();
    const dead = await startReceiver();
    await dead.close();
    expect(
      await runWebhookDeliveries(db(), { now: start, net: dead.net, warn: () => undefined }),
    ).toMatchObject({ retried: 1, delivered: 0 });
  });

  it('never lowers a priority that was raised at the same moment', async () => {
    const categories = await as(joiner.actor, (s) => listCategories(s));
    const { id } = await as(joiner.actor, (s) =>
      raiseCase(s, {
        categoryId: categories.find((c) => c.key === 'leave')!.id,
        priority: 'low',
        subject: 'Another question',
        body: 'When is it paid?',
      }),
    );
    const client = await t.client.pool.connect();
    await client.query('begin');
    await client.query(`update helpdesk_cases set priority = 'urgent' where id = $1`, [id]);
    const raising = as(admin, (s) => raiseCasePriority(s, id, 'high'));
    await new Promise((resolve) => setTimeout(resolve, 400));
    await client.query('commit');
    client.release();
    expect(await raising).toBe('already');
    const [after] = await db().select().from(helpdeskCases).where(eq(helpdeskCases.id, id));
    expect(after?.priority).toBe('urgent');
  });

  /* ── One address must not hold up the rest, and no failure may go untold ────────────────── */

  const clearQueue = () =>
    db().execute(
      sql`update automation_webhook_deliveries set status = 'not_sent' where status in ('queued', 'sending')`,
    );
  /** Every name resolves to a private address: refused at once, so one try ends the message. */
  const refusing: WebhookNet = {
    ...publicNet,
    resolve: async () => [{ address: '10.0.0.9', family: 4 }],
  };
  /** A webhook rule of `owner`'s, approved by HR, with its messages for today's joiners queued. */
  const queuedRule = async (name: string, address: string, owner: Actor) => {
    const hook = await endpoint(address);
    const saved = await as(owner, (s) =>
      saveRule(s, {
        name,
        definition: joinedRule([{ kind: 'webhook', endpointId: hook.id, include: [] }]),
      }),
    );
    await approveAndEnable(saved.ruleId, hr, owner);
    await clearQueue();
    const start = new Date();
    expect((await run(saved.ruleId, start)).runs).toBeGreaterThan(0);
    return { ...saved, hook, start };
  };
  const noticesOf = (userId: string, eventKey: string) =>
    db()
      .select()
      .from(notifications)
      .where(and(eq(notifications.userId, userId), eq(notifications.eventKey, eventKey)));

  it('never lets a dead address hold back a healthy one', async () => {
    await clearQueue();
    const deadHook = await as(admin, (s) =>
      createEndpoint(s, { name: 'Dead end', url: 'https://dead.receiver.example/in' }),
    );
    const live = await endpoint('Still alive');
    const gone = await startReceiver();
    await gone.close();
    const net: WebhookNet = {
      ...receiver.net,
      request: (url, options, onResponse) =>
        (url.hostname.startsWith('dead') ? gone.net : receiver.net).request(
          url,
          options,
          onResponse,
        ),
    };
    const start = new Date();
    // More dead messages than a batch holds, every one older than the healthy one.
    await db()
      .insert(automationWebhookDeliveries)
      .values(
        Array.from({ length: 120 }, () => ({
          orgId: t.orgId,
          endpointId: deadHook.id,
          event: 'automation.test',
          payload: {},
          nextAttemptAt: new Date(start.getTime() - 60_000),
        })),
      );
    await as(admin, (s) => sendTest(s, live.id, start));
    receiver.answer.status = 200;
    const lines: string[] = [];
    expect(
      await runWebhookDeliveries(db(), { now: start, net, warn: (line) => lines.push(line) }),
    ).toMatchObject({ delivered: 1, retried: 1 });
    const dead = await db()
      .select()
      .from(automationWebhookDeliveries)
      .where(eq(automationWebhookDeliveries.endpointId, deadHook.id));
    // One try counted; the others stepped out of the queue's head without one.
    expect(dead.reduce((sum, d) => sum + d.attempts, 0)).toBe(1);
    expect(dead.filter((d) => d.nextAttemptAt <= start)).toEqual([]);
    expect(lines.join('\n')).toContain('silent, waiting=119');
  });

  it('keeps a webhook’s mark through a sweep that loaded the rule before it', async () => {
    const saved = await save('Marked while running', joinedRule([notifyManager]));
    const before = await rule(saved.ruleId);
    await db()
      .update(automationRules)
      .set({ troubleCode: 'webhook_failed', troubleAt: new Date() })
      .where(eq(automationRules.id, saved.ruleId));
    // This run has good outcomes and empty ones: neither may take the webhook's mark.
    expect((await runRule(db(), before)).runs).toBeGreaterThan(0);
    expect((await rule(saved.ruleId)).troubleCode).toBe('webhook_failed');
    await as(hr, (s) => dismissTrouble(s, saved.ruleId));
    expect((await rule(saved.ruleId)).troubleCode).toBeNull();
  });

  it('tells an administrator when the owner is no longer there to be told', async () => {
    const owner = await addLogin(t, { name: 'Gia Demo-Leaver', roleKey: 'admin' });
    const made = await queuedRule('Owner leaves', 'Leaver address', owner);
    await db().update(users).set({ status: 'disabled' }).where(eq(users.id, owner.userId));
    const before = (await noticesOf(admin.userId!, 'automation.webhook.failed')).length;
    const lines: string[] = [];
    await runWebhookDeliveries(db(), {
      now: made.start,
      net: refusing,
      warn: (line) => lines.push(line),
    });
    expect(lines.join('\n')).toContain('owner not told');
    expect((await noticesOf(admin.userId!, 'automation.webhook.failed')).length).toBeGreaterThan(
      before,
    );
  });

  it('says it in neutral words when the two names together read like a code', async () => {
    const made = await queuedRule('Visitor code', 'Gate 2041', admin);
    await runWebhookDeliveries(db(), { now: made.start, net: refusing, warn: () => undefined });
    const [notice] = await noticesOf(admin.userId!, 'automation.webhook.failed_plain');
    expect(notice?.body).toContain('A message of an automation rule could not be delivered');
    expect((await rule(made.ruleId)).troubleCode).toBe('webhook_failed');
  });

  it('marks the rule when the address is switched off with a message waiting', async () => {
    const made = await queuedRule('Switched off under it', 'Soon off', admin);
    await as(admin, (s) => setEndpointActive(s, { id: made.hook.id, active: false }));
    await runWebhookDeliveries(db(), { now: made.start, net: receiver.net });
    const [first] = await as(admin, (s) => listDeliveries(s, { ruleId: made.ruleId }));
    expect(first).toMatchObject({ status: 'not_sent', lastError: 'endpoint_off' });
    expect((await rule(made.ruleId)).troubleCode).toBe('webhook_failed');
  });

  it('takes a message up again when the mark on its rule could not be written', async () => {
    const made = await queuedRule('Mark fails once', 'Unlucky address', admin);
    await db().execute(
      sql.raw(`
        create or replace function test_no_mark() returns trigger language plpgsql as
        $$ begin
          if new.trouble_code = 'webhook_failed' then raise exception 'test fault'; end if;
          return new;
        end $$`),
    );
    await db().execute(
      sql.raw(`create trigger test_no_mark before update on automation_rules
               for each row execute function test_no_mark()`),
    );
    const send = (after: number) =>
      runWebhookDeliveries(db(), {
        now: new Date(made.start.getTime() + after),
        net: refusing,
        warn: () => undefined,
      });
    const mine = () => as(admin, (s) => listDeliveries(s, { ruleId: made.ruleId }));
    try {
      await send(0);
      // Not closed: closing it and marking the rule are one thing.
      expect((await mine()).map((d) => d.status)).not.toContain('failed');
    } finally {
      await db().execute(sql.raw('drop trigger test_no_mark on automation_rules'));
    }
    await send(2 * 60_000);
    expect([...new Set((await mine()).map((d) => d.status))]).toEqual(['failed']);
    expect((await rule(made.ruleId)).troubleCode).toBe('webhook_failed');
  });

  it('tells of a webhook’s failure once, and counts what fails after', async () => {
    const made = await queuedRule('One notice', 'Busy dead address', admin);
    const queued = (await as(admin, (s) => listDeliveries(s, { ruleId: made.ruleId }))).length;
    expect(queued).toBeGreaterThan(1);
    const notices = async () =>
      (await noticesOf(admin.userId!, 'automation.webhook.failed')).length;
    const before = await notices();
    await runWebhookDeliveries(db(), { now: made.start, net: refusing, warn: () => undefined });
    expect(await notices()).toBe(before + 1);
    expect(await rule(made.ruleId)).toMatchObject({
      troubleCode: 'webhook_failed',
      troubleCount: queued,
    });
  });

  it('names nobody whose document the viewer may not open', async () => {
    const [type] = await db()
      .insert(documentTypes)
      .values({
        orgId: t.orgId,
        key: 'test_fitness',
        name: 'Fitness certificate',
        allowedMediaTypes: ['application/pdf'],
        maxSizeBytes: 1024,
        expires: true,
        sensitive: true,
      })
      .returning({ id: documentTypes.id });
    await db()
      .insert(documents)
      .values({
        orgId: t.orgId,
        documentTypeId: type!.id,
        ownerEntityType: 'people.person',
        ownerEntityId: joiner.personId,
        subjectUserId: joiner.actor.userId,
        departmentId: joiner.departmentId,
        title: 'Fitness certificate',
        expiresOn: addDays(businessDate(zone), 5),
      });
    await role('plain_documents', [
      ['automation.rule.read', null],
      ['documents.document.read', null],
      ['people.profile.basic.read', null],
    ]);
    const viewer = await addLogin(t, { name: 'Ela Demo-Files', roleKey: 'plain_documents' });
    const saved = await save('Papers running out', {
      trigger: { key: 'person.document_expiring', days: 30 },
      conditions: [],
      actions: [
        {
          kind: 'notify',
          to: { type: 'person', userId: hr.userId },
          title: 'A paper is running out',
          message: '{{personName}}’s {{documentType}} runs out on {{date}}.',
        },
      ],
      hourlyCap: 50,
    });
    expect((await run(saved.ruleId)).runs).toBe(1);
    const namesFor = async (actor: Actor) =>
      (await as(actor, (s) => listRuns(s, { ruleId: saved.ruleId })))
        .filter((r) => r.hasPerson)
        .map((r) => r.personName);
    expect(await namesFor(viewer)).toEqual([null]);
    expect(await namesFor(hr)).toEqual([joiner.name]);
  });

  it('tries a waiting count of three figures beside “salary” before it saves', async () => {
    expect(
      await code(
        as(hr, (s) =>
          validateDefinition(s, {
            trigger: { key: 'help.waiting', days: 1 },
            conditions: [],
            actions: [
              {
                kind: 'notify',
                to: { type: 'person', userId: hr.userId },
                title: 'Help',
                message: 'Salary query open {{days}} days',
              },
            ],
            hourlyCap: 5,
          }),
        ),
      ),
    ).toBe('errors.automation.blockedText');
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
