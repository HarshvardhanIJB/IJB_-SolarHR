import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from '@solarhr/db/orm';
import { employments, exitCases, exitClearanceItems } from '@solarhr/db';
import { loadActor, withScope, type Actor, type ScopedSession } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import {
  registerSettlementGate,
  requireSettlementGates,
  settlementBlocks,
} from '@solarhr/module-settlements';
import { seedSettlementsForTest } from '@solarhr/module-settlements/testing';
import { CLEARANCE_GATE } from './constants';
import { clearanceBlocks } from './gate';
import { decideExit, overrideClearance, raiseExit, signOffItem } from './index';
import { CLEARANCE_PERMISSIONS } from './permissions';
import { addDays } from './pure/dates';
import { seedOffboardingForTest } from './testing';

/*
 * Rule 7 where it binds (review of WP-54): the settlement of an approved exit is blocked while a
 * clearance item is open, and goes on once every item is cleared or the override is recorded.
 */

const gate = await databaseTestGate();
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

describe.skipIf(!gate.available)('clearance holds the settlement (database)', () => {
  let t: SeededTestDatabase;
  let hrAdmin: Actor;
  let hrExec: Actor;
  const person = (code: string) => t.id(`person:${code}`);
  const as = <R>(actor: Actor, work: (s: ScopedSession) => Promise<R>) =>
    withScope(t.client.db, actor, work);
  const approvedExit = async (code: string) => {
    const { id } = await as(hrExec, (s) =>
      raiseExit(s, {
        personId: person(code),
        reason: 'end_of_contract',
        noticeStart: today,
        lastDay: addDays(today, 120),
        release: 'none',
      }),
    );
    const [row] = await t.client.db.select().from(exitCases).where(eq(exitCases.id, id));
    const { rows } = await t.client.pool.query<{ id: string }>(
      `select approver_id as id from approval_assignments
        where request_id = $1 and status = 'pending' limit 1`,
      [row!.approvalRequestId],
    );
    const approver = await loadActor(t.client.db, { orgId: t.orgId, userId: rows[0]!.id });
    await as(approver, (s) => decideExit(s, { caseId: id, action: 'approve' }));
    return id;
  };
  const blocks = async (code: string) => {
    const [job] = await t.client.db
      .select()
      .from(employments)
      .where(eq(employments.personId, person(code)));
    return as(hrAdmin, (s) =>
      settlementBlocks(s, { personId: person(code), employmentId: job!.id }),
    );
  };

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedSettlementsForTest(t);
    await seedOffboardingForTest(t);
    hrAdmin = await t.actor('hradmin');
    hrExec = await t.actor('hrexec');
  }, 900_000);
  afterAll(async () => {
    await t?.drop();
  });

  it('blocks while an item is open and opens when the last one is cleared', async () => {
    const id = await approvedExit('POS-0005');
    expect(await blocks('POS-0005')).toEqual([
      { code: 'CLEARANCE_PENDING', href: `/staff/people/exits/${id}` },
    ]);
    const items = await t.client.db
      .select()
      .from(exitClearanceItems)
      .where(eq(exitClearanceItems.caseId, id));
    expect(items.length).toBeGreaterThan(1);
    // One desk holding every clearance permission signs them in turn.
    const desk: Actor = {
      ...(await t.actor('interviewer')),
      grants: CLEARANCE_PERMISSIONS.map((permission) => ({
        permission,
        scopeType: 'all' as const,
        scopeRef: null,
        departmentIds: [],
        roleKey: 'test',
      })),
    };
    // A sign-off desk has its own queue, not the case's page: it is told, with no link to follow.
    const { rows: jobs } = await t.client.pool.query<{ id: string }>(
      `select id from employments where person_id = $1`,
      [person('POS-0005')],
    );
    expect(
      await as(desk, (s) =>
        settlementBlocks(s, { personId: person('POS-0005'), employmentId: jobs[0]!.id }),
      ),
    ).toEqual([{ code: 'CLEARANCE_PENDING', href: null }]);
    for (const [index, item] of items.entries()) {
      await as(desk, (s) => signOffItem(s, { itemId: item.id, status: 'cleared' }));
      expect((await blocks('POS-0005')).length).toBe(index === items.length - 1 ? 0 : 1);
    }
  });

  it('opens on a recorded override with items still open', async () => {
    const id = await approvedExit('POS-0007');
    expect(await blocks('POS-0007')).toHaveLength(1);
    await as(hrAdmin, (s) =>
      overrideClearance(s, { caseId: id, reason: 'Settle now, laptop follows by courier' }),
    );
    expect(await blocks('POS-0007')).toEqual([]);
    const open = await t.client.db
      .select()
      .from(exitClearanceItems)
      .where(and(eq(exitClearanceItems.caseId, id), eq(exitClearanceItems.status, 'pending')));
    expect(open.length).toBeGreaterThan(0);
  });

  it('refuses to start where the gate it needs is not registered', () => {
    // Taken away and put back: registering again replaces, and returns how to remove.
    registerSettlementGate(CLEARANCE_GATE, clearanceBlocks)();
    try {
      expect(() => requireSettlementGates([CLEARANCE_GATE])).toThrow(CLEARANCE_GATE);
    } finally {
      registerSettlementGate(CLEARANCE_GATE, clearanceBlocks);
    }
    expect(() => requireSettlementGates([CLEARANCE_GATE])).not.toThrow();
  });
});
