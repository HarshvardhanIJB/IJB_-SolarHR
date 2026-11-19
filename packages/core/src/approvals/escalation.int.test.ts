import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, asc, eq, sql } from '@solarhr/db/orm';
import { approvalActions, approvalAssignments, notifications, type Database } from '@solarhr/db';
import { createSeededTestDatabase, databaseTestGate, type SeededTestDatabase } from '../testing';
import { approveRequest } from './engine';
import { runSlaSweep } from './escalation';
import { createClaimsTable, createClaimWorkflow, runner } from './test-fixture';

const gate = await databaseTestGate();
const HOUR = 3_600_000;

/** Own database: the sweep covers every overdue step, so it must not see other tests' requests. */
describe.skipIf(!gate.available)('approval SLA sweep (database)', () => {
  let t: SeededTestDatabase;
  let db: Database;
  let r: ReturnType<typeof runner>;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    db = t.client.db;
    r = runner(t);
    await createClaimsTable(db);
    await createClaimWorkflow(t);
  });
  afterAll(() => t?.drop());

  const trail = async (requestId: string) =>
    (
      await db
        .select({ action: approvalActions.action, metadata: approvalActions.metadata })
        .from(approvalActions)
        .where(eq(approvalActions.requestId, requestId))
        .orderBy(asc(approvalActions.seq))
    ).filter((row) => row.action === 'remind' || row.action === 'escalate');

  const inApp = async (requestId: string, eventKey: string) =>
    (
      await db
        .select({ userId: notifications.userId })
        .from(notifications)
        .where(
          and(
            eq(notifications.eventKey, eventKey),
            sql`${notifications.link}->>'entityId' = ${requestId}`,
          ),
        )
    ).map((row) => row.userId);

  it('reminds once after the SLA, escalates once after the grace period, and is idempotent', async () => {
    const t0 = new Date('2026-03-02T04:00:00Z');
    const at = (hours: number) => new Date(t0.getTime() + hours * HOUR);
    // Step 1 (Manager): SLA 24h, escalate to director 24h after the reminder.
    const { request } = await r.submitClaim('employee', { amountPaise: 100n }, { now: t0 });

    expect(await runSlaSweep(db, { now: at(23) })).toMatchObject({ reminded: 0, escalated: 0 });
    expect(await runSlaSweep(db, { now: at(25) })).toMatchObject({ reminded: 1, escalated: 0 });
    expect(await runSlaSweep(db, { now: at(25) })).toMatchObject({ reminded: 0, escalated: 0 });
    expect(await runSlaSweep(db, { now: at(48) })).toMatchObject({ reminded: 0, escalated: 0 });
    expect(await inApp(request.id, 'approvals.request.reminder')).toEqual([t.userId('manager')]);

    expect(await runSlaSweep(db, { now: at(49) })).toMatchObject({ reminded: 0, escalated: 1 });
    // Run it again, concurrently and later: nothing more happens.
    const again = await Promise.all([
      runSlaSweep(db, { now: at(49) }),
      runSlaSweep(db, { now: at(49) }),
      runSlaSweep(db, { now: at(200) }),
    ]);
    expect(again.map((result) => result.escalated + result.reminded)).toEqual([0, 0, 0]);

    expect((await trail(request.id)).map((row) => row.action)).toEqual(['remind', 'escalate']);
    expect(await inApp(request.id, 'approvals.request.escalated')).toEqual([t.userId('director')]);
    const pending = await db
      .select({ approverId: approvalAssignments.approverId, source: approvalAssignments.source })
      .from(approvalAssignments)
      .where(
        and(
          eq(approvalAssignments.requestId, request.id),
          eq(approvalAssignments.status, 'pending'),
        ),
      );
    expect(pending).toEqual(
      expect.arrayContaining([
        { approverId: t.userId('manager'), source: 'rule' },
        { approverId: t.userId('director'), source: 'escalation' },
      ]),
    );

    // The escalation target can decide; that completes the step.
    const done = await r.as('director', (s) => approveRequest(s, request.id, {}, { now: at(50) }));
    expect(done.status).toBe('approved');
  });

  it('does not remind or escalate a step that is already decided', async () => {
    const t0 = new Date('2026-04-01T04:00:00Z');
    const { request } = await r.submitClaim('employee', { amountPaise: 100n }, { now: t0 });
    await r.as('manager', (s) => approveRequest(s, request.id, {}, { now: t0 }));
    await runSlaSweep(db, { now: new Date(t0.getTime() + 100 * HOUR) });
    expect(await trail(request.id)).toEqual([]);
  });

  it('never escalates to the maker', async () => {
    const t0 = new Date('2026-05-04T04:00:00Z');
    // The director raises the claim: escalation (to director) resolves to nobody but them,
    // so it falls back to the fallback role.
    const { request } = await r.submitClaim('director', { amountPaise: 100n }, { now: t0 });
    await runSlaSweep(db, { now: new Date(t0.getTime() + 25 * HOUR) });
    await runSlaSweep(db, { now: new Date(t0.getTime() + 50 * HOUR) });
    const [escalation] = (await trail(request.id)).filter((row) => row.action === 'escalate');
    expect(escalation?.metadata).toEqual({ escalatedTo: [t.userId('hradmin')] });
  });
});
