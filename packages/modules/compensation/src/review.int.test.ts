import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from '@solarhr/db/orm';
import { employments, incrementItems, payAssignments, payRevisions } from '@solarhr/db';
import {
  approveRequest,
  getRequestDetail,
  loadActor,
  NotFoundError,
  withScope,
  type Actor,
} from '@solarhr/core';
import { createSeededTestDatabase, databaseTestGate } from '@solarhr/core/testing';
import type { SeededTestDatabase } from '@solarhr/core/testing';
import { zonedMs } from '@solarhr/module-attendance/client';
import { registerOrgModule } from '@solarhr/module-org';
import { registerPeopleModule } from '@solarhr/module-people';
import {
  createCompStaff,
  createPayrollTeam,
  seedPayrollRunForTest,
  type PayrollTeam,
} from '@solarhr/module-payroll-run/testing';
import {
  createCycle,
  cycleDetail,
  decideIncrements,
  listAssignmentRows,
  listRevisions,
  payOverview,
  previewRevision,
  proposeIncrement,
  proposePayAssignment,
  proposeRevision,
  revealPayAssignment,
  setCompensationClockOverride,
} from './index';

registerOrgModule();
registerPeopleModule();

/*
 * What the independent review of WP-38 found, each as its own case against the services. The clock
 * is pinned to 28 September 2026; cycles take effect on 1 October. Team pay is invented: Asha
 * ₹7,20,000, Bala ₹8,40,000, Chetan ₹9,60,000 a year.
 */

const gate = await databaseTestGate();
const clock = new Date(zonedMs('2026-09-28', '10:00', 'Asia/Kolkata'));
const EFFECTIVE = '2026-10-01';

describe.skipIf(!gate.available)('review findings: revisions and increments (database)', () => {
  let t: SeededTestDatabase;
  let team: PayrollTeam;

  const db = () => t.client.db;
  const as = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(db(), actor, work);
  const decide = (actor: Actor, requestId: string) =>
    as(actor, (s) => approveRequest(s, requestId));
  const cycle = async (name: string) =>
    (
      await as(team.hr, (s) =>
        createCycle(s, { name, effectiveFrom: EFFECTIVE, budget: '100000000' }),
      )
    ).id;
  const propose = (cycleId: string, key: keyof PayrollTeam['employments'], basisPoints = 800) =>
    as(team.managers.lead, (s) =>
      proposeIncrement(s, cycleId, team.employments[key], { basisPoints }),
    );
  const bulk = (cycleId: string, itemIds: string[]) =>
    as(team.reviewer, (s) => decideIncrements(s, { cycleId, itemIds, decision: 'approve' }));
  /** The site lead's login, given the HR administrator's role too: they can read pay. */
  async function ownPayLogin(): Promise<Actor> {
    await t.client.pool.query(
      `insert into role_assignments (org_id, user_id, role_id, scope_type, effective_from)
       select $1, $2, r.id, 'all', '2024-04-01' from roles r where r.org_id = $1 and r.key = 'hr_admin'
       on conflict do nothing`,
      [t.orgId, team.managers.lead.userId],
    );
    return loadActor(db(), { orgId: t.orgId, userId: team.managers.lead.userId! });
  }
  let second: Awaited<ReturnType<typeof createCompStaff>> | null = null;
  const payrollReviewer = async () =>
    (second ??= await createCompStaff(t, {
      name: 'Farhan Finance Demo-Review',
      roleKey: 'payroll',
    }));
  const payRows = (key: keyof PayrollTeam['employments']) =>
    db()
      .select()
      .from(payAssignments)
      .where(eq(payAssignments.employmentId, team.employments[key]));

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedPayrollRunForTest(t);
    setCompensationClockOverride(() => clock);
    team = await createPayrollTeam(t, { prefix: 'WRV2', joinerStart: '2026-08-10' });
  }, 600_000);

  afterAll(async () => {
    setCompensationClockOverride(null);
    await t?.drop();
  });

  it('1: never applies a percentage worked on pay that has since changed, and never lowers pay', async () => {
    const cycleId = await cycle('Finding one');
    await expect(propose(cycleId, 'asha', -100)).rejects.toMatchObject({
      code: 'errors.increments.invalid',
    });
    const item = await propose(cycleId, 'asha');
    // A promotion to ₹12,00,000 is approved before the cycle's date.
    const promotion = await as(team.hr, (s) =>
      proposePayAssignment(s, team.employments.asha, {
        annualPay: '120000000',
        effectiveFrom: '2026-09-01',
        reason: 'promotion',
      }),
    );
    await decide(team.reviewer, promotion.approvalRequestId);
    const before = await payRows('asha');
    await expect(bulk(cycleId, [item.id])).rejects.toMatchObject({
      code: 'errors.increments.payChanged',
    });
    // Nothing was written: the promoted pay stands.
    expect(await payRows('asha')).toHaveLength(before.length);
    const [row] = await db().select().from(incrementItems).where(eq(incrementItems.id, item.id));
    expect(row!.status).toBe('pending');
    expect(
      await db()
        .select()
        .from(payRevisions)
        .where(
          and(
            eq(payRevisions.incrementItemId, item.id),
            eq(payRevisions.employmentId, team.employments.asha),
          ),
        ),
    ).toEqual([]);
  });

  it('4: refuses pay that starts after someone has left, or beside a revision that is waiting', async () => {
    const cycleId = await cycle('Finding four');
    // Proposed while employed, then gone before the cycle starts.
    const item = await propose(cycleId, 'bala');
    await db()
      .update(employments)
      .set({ endDate: '2026-09-30' })
      .where(eq(employments.id, team.employments.bala));
    const before = await payRows('bala');
    await expect(bulk(cycleId, [item.id])).rejects.toMatchObject({
      code: 'errors.compensation.afterEnd',
    });
    expect(await payRows('bala')).toHaveLength(before.length);
    // A revision waits for Chetan: no increment is proposed beside it, nor approved beside it.
    const waiting = await propose(cycleId, 'chetan', 200);
    await as(team.hr, (s) =>
      proposePayAssignment(s, team.employments.chetan, {
        annualPay: '100000000',
        effectiveFrom: '2026-09-01',
        reason: 'revision',
      }),
    );
    await expect(bulk(cycleId, [waiting.id])).rejects.toMatchObject({
      code: 'errors.compensation.changePending',
    });
    const later = await cycle('Finding four again');
    await expect(propose(later, 'chetan', 200)).rejects.toMatchObject({
      code: 'errors.compensation.changePending',
    });
  });

  it('2: does not show a person their own pay change while it waits, through any read', async () => {
    const own = await ownPayLogin();
    const made = await as(team.hr, (s) =>
      proposeRevision(s, team.employments.lead, {
        annualPay: '200000000',
        effectiveFrom: '2026-09-01',
        reason: 'revision',
        exceptionNote: 'Retention of the site lead.',
      }),
    );
    expect(
      (await as(own, (s) => listRevisions(s, { employmentId: team.employments.lead }))).map(
        (r) => r.id,
      ),
    ).not.toContain(made.id);
    const overview = await as(own, (s) => payOverview(s, team.employments.lead));
    expect(overview.pending).toBeNull();
    expect(overview.history.map((h) => h.id)).not.toContain(made.assignmentId);
    const row = (await as(own, (s) => listAssignmentRows(s))).find(
      (r) => r.employmentId === team.employments.lead,
    );
    expect(row!.pending).toBeNull();
    await expect(
      as(own, (s) => revealPayAssignment(s, made.assignmentId, 'Checking my own pay.')),
    ).rejects.toThrow();
    await expect(
      as(own, (s) => getRequestDetail(s, made.approvalRequestId)),
    ).rejects.toBeInstanceOf(NotFoundError);
    // HR, who proposed it, sees it.
    expect((await as(team.hr, (s) => payOverview(s, team.employments.lead))).pending?.id).toBe(
      made.assignmentId,
    );
  });

  it('13: will not preview a revision of one’s own pay', async () => {
    const own = await ownPayLogin();
    await expect(
      as(own, (s) =>
        previewRevision(s, team.employments.lead, {
          annualPay: '200000000',
          effectiveFrom: '2026-10-01',
        }),
      ),
    ).rejects.toMatchObject({ code: 'errors.revisions.own' });
  });

  it('8: shows a director departments’ totals and no one’s percentage', async () => {
    const cycleId = await cycle('Finding eight');
    await as(team.managers.lead, (s) =>
      proposeIncrement(s, cycleId, team.employments.asha, {
        basisPoints: 700,
        exceptionNote: 'Keeping the site engineer on the project.',
      }),
    );
    const director = await createCompStaff(t, {
      name: 'Divya Director Demo-Review',
      roleKey: 'director',
    });
    const detail = await as(await director.actor(), (s) => cycleDetail(s, cycleId));
    expect(detail.items).toEqual([]);
    expect(detail.units).toEqual([expect.objectContaining({ proposals: 1, risePaise: null })]);
    expect(JSON.stringify(detail)).not.toContain('700');
    // The manager still sees what they typed; HR, who sees pay, sees the person.
    for (const who of [team.managers.lead, team.hr])
      expect(
        (await as(who, (s) => cycleDetail(s, cycleId))).items.map((i) => i.basisPoints),
      ).toEqual([700]);
  });

  it('3: takes a typed reason and a second person for pay outside its band, one at a time', async () => {
    const cycleId = await cycle('Finding three');
    // Asha's promoted pay is already above the L7 band (₹2,50,000 to ₹10,00,000).
    await expect(propose(cycleId, 'asha', 1000)).rejects.toMatchObject({
      code: 'errors.increments.needsException',
    });
    const inBand = await as(team.hr, (s) =>
      proposeIncrement(s, cycleId, team.employments.dev, { basisPoints: 100 }),
    );
    const item = await as(team.managers.lead, (s) =>
      proposeIncrement(s, cycleId, team.employments.asha, {
        basisPoints: 1000,
        exceptionNote: 'Counter offer for the only site engineer.',
      }),
    );
    await expect(bulk(cycleId, [item.id, inBand.id])).rejects.toMatchObject({
      code: 'errors.increments.outOfBandOneByOne',
    });
    // One approval is not enough: the second step is a different role, held before the first one.
    const finance = await payrollReviewer();
    await bulk(cycleId, [item.id]);
    const waiting = await db().select().from(incrementItems).where(eq(incrementItems.id, item.id));
    expect(waiting[0]).toMatchObject({ status: 'pending', outOfBand: true });
    await decide(await finance.actor(), item.approvalRequestId);
    const [done] = await db().select().from(incrementItems).where(eq(incrementItems.id, item.id));
    expect(done!.status).toBe('applied');
    const [revision] = await db()
      .select()
      .from(payRevisions)
      .where(eq(payRevisions.id, done!.revisionId!));
    expect(revision).toMatchObject({
      bandState: 'above',
      exceptionNote: 'Counter offer for the only site engineer.',
    });
  });
});
