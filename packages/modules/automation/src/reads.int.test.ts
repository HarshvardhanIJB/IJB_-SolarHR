import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq, sql } from '@solarhr/db/orm';
import {
  automationRules,
  automationRunActions,
  automationRuns,
  positions,
  positionVersions,
  rolePermissions,
} from '@solarhr/db';
import type * as Core from '@solarhr/core';
import { businessDate, withScope, type Actor, type ScopedSession } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import type * as Documents from '@solarhr/core/documents';
import { listDocuments } from '@solarhr/core/documents';
import type * as Joining from '@solarhr/module-joining';
import { listJoiners } from '@solarhr/module-joining';
import { seedPeopleRequests } from '@solarhr/module-people/seed';
import { addDays, runRule, saveRule, setRuleEnabled } from './index';
import { addPerson, seedAutomationForTest } from './testing';

/*
 * What the triggers ask of other modules, with those reads stood in for: a joiner (who takes four
 * modules to make), more waiting requests than one page holds, and more documents than one read.
 */

const requests = vi.hoisted(() => ({ pages: [] as unknown[][] }));

vi.mock('@solarhr/core', async (original) => {
  const real = await original<typeof Core>();
  return {
    ...real,
    searchRequests: vi.fn(async (_s: unknown, filter: { offset?: number; limit?: number }) => {
      return requests.pages[(filter.offset ?? 0) / (filter.limit ?? 1000)] ?? [];
    }),
  };
});
vi.mock('@solarhr/module-joining', async (original) => ({
  ...(await original<typeof Joining>()),
  listJoiners: vi.fn(),
}));
vi.mock('@solarhr/core/documents', async (original) => {
  const real = await original<typeof Documents>();
  return { ...real, listDocuments: vi.fn(real.listDocuments) };
});

const gate = await databaseTestGate();
const zone = 'Asia/Kolkata';
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);

describe.skipIf(!gate.available)('what rules read (database)', () => {
  let t: SeededTestDatabase;
  let hr: Actor;
  let manager: Awaited<ReturnType<typeof addPerson>>;
  const db = () => t.client.db;
  const as = <R>(actor: Actor, work: (s: ScopedSession) => Promise<R>) =>
    withScope(db(), actor, work);

  const save = async (name: string, trigger: Record<string, unknown>, to: unknown) => {
    const since = daysAgo(10);
    const saved = await as(hr, (s) =>
      saveRule(
        s,
        {
          name,
          definition: {
            trigger,
            conditions: [],
            actions: [{ kind: 'notify', to, title: 'x', message: '{{personName}}' }],
            hourlyCap: 50,
          },
        },
        since,
      ),
    );
    await as(hr, (s) => setRuleEnabled(s, { ruleId: saved.ruleId, on: true }, since));
    const [rule] = await db()
      .select()
      .from(automationRules)
      .where(eq(automationRules.id, saved.ruleId));
    return rule!;
  };
  const actionsOf = (ruleId: string) =>
    db()
      .select({
        outcome: automationRunActions.outcome,
        reason: automationRunActions.reasonCode,
        to: automationRunActions.recipientUserId,
      })
      .from(automationRunActions)
      .innerJoin(automationRuns, eq(automationRuns.id, automationRunActions.runId))
      .where(and(eq(automationRuns.ruleId, ruleId)));

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedPeopleRequests(db(), t.orgId);
    await seedAutomationForTest(t);
    // Leave's own reference data is not part of this package: the one grant these rules need.
    const role = await db().execute<{ id: string }>(
      sql`select id from roles where org_id = ${t.orgId}::uuid and key = 'hr_admin'`,
    );
    await db()
      .insert(rolePermissions)
      .values({ orgId: t.orgId, roleId: role.rows[0]!.id, permission: 'leave.request.read' })
      .onConflictDoNothing();
    hr = await t.actor('hradmin');
    manager = await addPerson(t, { name: 'Lata Demo-Lead' });
  }, 300_000);

  afterAll(() => t?.drop());

  it('tells the line manager of a joiner who is not in the directory yet', async () => {
    const [from] = await db()
      .select()
      .from(positionVersions)
      .where(eq(positionVersions.positionId, manager.positionId));
    const [seat] = await db()
      .insert(positions)
      .values({ orgId: t.orgId, code: 'AUT-VACANT' })
      .returning({ id: positions.id });
    await db()
      .insert(positionVersions)
      .values({
        ...from!,
        id: randomUUID(),
        positionId: seat!.id,
        reportsToPositionId: manager.positionId,
      });
    const today = businessDate(zone);
    vi.mocked(listJoiners).mockResolvedValue({
      today,
      joiners: [
        {
          id: randomUUID(),
          personId: randomUUID(),
          name: 'Nila Demo-Starter',
          positionTitle: 'Technician',
          departmentName: 'Projects',
          locationName: null,
          positionId: seat!.id,
          departmentId: manager.departmentId,
          gradeId: from!.gradeId,
          legalEntityId: null,
          locationId: null,
          joiningDate: addDays(today, 3),
          daysToJoining: 3,
          status: 'preparing',
        } as Awaited<ReturnType<typeof listJoiners>>['joiners'][number],
      ],
    });
    const rule = await save('Joiner soon', { key: 'joiner.due', days: 5 }, { type: 'manager' });
    expect((await runRule(db(), rule)).runs).toBe(1);
    expect(await actionsOf(rule.id)).toEqual([
      { outcome: 'done', reason: null, to: manager.actor.userId },
    ]);
  });

  it('reaches a request waiting beyond the first page', async () => {
    const request = (subjectId: string) => ({
      id: randomUUID(),
      subjectId,
      round: 1,
      submittedAt: daysAgo(9),
      decidedAt: null,
    });
    requests.pages = [
      Array.from({ length: 1000 }, () => request(randomUUID())),
      [request(manager.personId)],
    ];
    const rule = await save(
      'Waiting leave',
      { key: 'leave.waiting', days: 2 },
      { type: 'person', userId: hr.userId },
    );
    expect((await runRule(db(), rule)).runs).toBe(1);
  });

  it('asks for documents by their expiry date, and refuses a cut list', async () => {
    const rule = await save(
      'Papers running out',
      { key: 'person.document_expiring', days: 30 },
      { type: 'person', userId: hr.userId },
    );
    vi.mocked(listDocuments).mockClear();
    await runRule(db(), rule);
    const today = businessDate(zone);
    expect(vi.mocked(listDocuments).mock.calls[0]?.[1]).toMatchObject({
      expiresFrom: today,
      expiresTo: addDays(today, 30),
      complete: true,
    });
  });
});
