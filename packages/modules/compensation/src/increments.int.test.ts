import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from '@solarhr/db/orm';
import { incrementItems, payAssignments, payRevisions } from '@solarhr/db';
import {
  AccessDeniedError,
  approveRequest,
  ConflictError,
  NotFoundError,
  withScope,
  type Actor,
} from '@solarhr/core';
import { createSeededTestDatabase, databaseTestGate } from '@solarhr/core/testing';
import type { SeededTestDatabase } from '@solarhr/core/testing';
import { registerOrgModule } from '@solarhr/module-org';
import { registerPeopleModule } from '@solarhr/module-people';
import {
  createCompStaff,
  createPayrollTeam,
  seedPayrollRunForTest,
  type PayrollTeam,
} from '@solarhr/module-payroll-run/testing';
import { zonedMs } from '@solarhr/module-attendance/client';
import {
  annualPayOf,
  closeCycle,
  createCycle,
  cycleDetail,
  decideIncrements,
  eligibleForCycle,
  listCycles,
  proposeIncrement,
  setCompensationClockOverride,
} from './index';

registerOrgModule();
registerPeopleModule();

/*
 * Increment cycle planning (WP-38, CMP-09). The clock is pinned to 28 September 2026 (tax year
 * 2026-27); the cycle takes effect on 1 October. Budget, worked by hand (annual pay in paise, a rise of
 * 10 % = 1,000 basis points):
 *   Asha  ₹7,20,000 → +₹72,000      Bala  ₹8,40,000 → +₹84,000      Chetan ₹9,60,000 → +₹38,400
 * The budget is ₹1,60,000: Asha and Bala (₹1,56,000) fit; Chetan is proposed 4 % (his pay stays
 * inside the L7 band) and on top (₹1,94,400) does not.
 */

const gate = await databaseTestGate();
const clock = new Date(zonedMs('2026-09-28', '10:00', 'Asia/Kolkata'));
const EFFECTIVE = '2026-10-01';
const BUDGET = '16000000';

describe.skipIf(!gate.available)('increment cycles (database)', () => {
  let t: SeededTestDatabase;
  let team: PayrollTeam;
  let lead: Actor;
  let cycleId: string;
  const items = {} as Record<'asha' | 'bala' | 'chetan', { id: string; approvalRequestId: string }>;

  const db = () => t.client.db;
  const as = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(db(), actor, work);
  const propose = (key: 'asha' | 'bala' | 'chetan' | 'dev', by: Actor = lead) =>
    as(by, (s) =>
      proposeIncrement(s, cycleId, team.employments[key], {
        basisPoints: key === 'chetan' ? 400 : 1000,
      }),
    );
  const itemRows = () =>
    db().select().from(incrementItems).where(eq(incrementItems.cycleId, cycleId));

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedPayrollRunForTest(t);
    setCompensationClockOverride(() => clock);
    team = await createPayrollTeam(t, { prefix: 'WIN', joinerStart: '2026-08-10' });
    // The site lead manages Asha, Bala and Chetan; Dev reports to another seat.
    lead = team.managers.lead;
  }, 600_000);

  afterAll(async () => {
    setCompensationClockOverride(null);
    await t?.drop();
  });

  it('is opened and closed only by someone who manages cycles, and not in a closed year', async () => {
    const input = { name: 'October 2026', effectiveFrom: EFFECTIVE, budget: BUDGET };
    await expect(as(lead, (s) => createCycle(s, input))).rejects.toBeInstanceOf(AccessDeniedError);
    await expect(
      as(team.hr, (s) => createCycle(s, { ...input, effectiveFrom: '2026-03-01' })),
    ).rejects.toMatchObject({ code: 'errors.revisions.closedYear' });
    cycleId = (await as(team.hr, (s) => createCycle(s, input))).id;
    await expect(as(team.hr, (s) => createCycle(s, input))).rejects.toMatchObject({
      code: 'errors.increments.nameTaken',
    });
    await expect(as(lead, (s) => closeCycle(s, cycleId))).rejects.toBeInstanceOf(AccessDeniedError);
  });

  it('lets a manager propose for their own team only', async () => {
    for (const key of ['asha', 'bala', 'chetan'] as const) {
      const made = await propose(key);
      items[key] = { id: made.id, approvalRequestId: made.approvalRequestId };
    }
    // Dev is not on the lead’s team: not found, never "forbidden".
    await expect(propose('dev')).rejects.toBeInstanceOf(NotFoundError);
    // Nobody is proposed twice in one cycle.
    await expect(propose('asha')).rejects.toMatchObject({
      code: 'errors.increments.alreadyProposed',
    });
    const rows = await itemRows();
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => r.status === 'pending' && !r.outOfBand)).toBe(true);
    // Everyone of the team is taken; HR can still choose Dev.
    expect(await as(lead, (s) => eligibleForCycle(s, cycleId))).toEqual([]);
    const forHr = await as(team.hr, (s) => eligibleForCycle(s, cycleId));
    expect(forHr.map((p) => p.employmentId)).toContain(team.employments.dev);
    expect(forHr.map((p) => p.employmentId)).not.toContain(team.employments.asha);
  });

  it('shows the manager their team’s proposals as percentages, and never an amount or the budget', async () => {
    const detail = await as(lead, (s) => cycleDetail(s, cycleId));
    expect(detail.canManage).toBe(false);
    expect(detail.items.map((i) => i.personName).sort()).toEqual(
      [team.fx.names.asha, team.fx.names.bala, team.fx.names.chetan].sort(),
    );
    expect(detail.items.map((i) => i.basisPoints).sort((a, b) => a - b)).toEqual([400, 1000, 1000]);
    expect(detail.items.every((i) => i.status === 'pending')).toBe(true);
    expect(detail.cycle).toMatchObject({ budgetPaise: null, usedPaise: null, waitingPaise: null });
    const text = JSON.stringify(detail) + JSON.stringify(await as(lead, (s) => listCycles(s)));
    for (const figure of ['72000000', '84000000', '96000000', '79200000', BUDGET])
      expect(text).not.toContain(figure);
    // HR sees the whole cycle, with the budget and what is waiting, but items stay masked.
    const all = await as(team.hr, (s) => cycleDetail(s, cycleId));
    expect(all.items).toHaveLength(3);
    expect(all.cycle).toMatchObject({
      budgetPaise: BUDGET,
      usedPaise: '0',
      waitingPaise: '19440000',
    });
    expect(new Set(all.items.map((i) => i.amount)).size).toBe(1);
    expect(JSON.stringify(all.items)).not.toContain('79200000');
  });

  it('does not let the manager approve what they proposed', async () => {
    await expect(
      as(lead, (s) =>
        decideIncrements(s, { cycleId, itemIds: [items.asha.id], decision: 'approve' }),
      ),
    ).rejects.toBeInstanceOf(AccessDeniedError);
    // Not even through the approval engine itself: the maker is never the approver.
    await expect(
      as(lead, (s) => approveRequest(s, items.asha.approvalRequestId)),
    ).rejects.toThrow();
    expect((await itemRows()).every((r) => r.status === 'pending')).toBe(true);
  });

  it('will not close a cycle with proposals waiting', async () => {
    await expect(as(team.hr, (s) => closeCycle(s, cycleId))).rejects.toMatchObject({
      code: 'errors.increments.pendingItems',
    });
  });

  it('refuses the whole batch when one proposal would go over the budget, and changes nothing', async () => {
    const before = await db().select().from(payRevisions);
    await expect(
      as(team.reviewer, (s) =>
        decideIncrements(s, {
          cycleId,
          itemIds: [items.asha.id, items.bala.id, items.chetan.id],
          decision: 'approve',
        }),
      ),
    ).rejects.toMatchObject({ code: 'errors.increments.overBudget' });
    expect((await itemRows()).every((r) => r.status === 'pending')).toBe(true);
    expect(await db().select().from(payRevisions)).toHaveLength(before.length);
  });

  it('approves several at once: the revisions are made, queued for a letter and counted against the budget', async () => {
    const done = await as(team.reviewer, (s) =>
      decideIncrements(s, {
        cycleId,
        itemIds: [items.asha.id, items.bala.id],
        decision: 'approve',
      }),
    );
    expect(done).toEqual({ decided: 2 });
    const rows = await itemRows();
    expect(rows.filter((r) => r.status === 'applied')).toHaveLength(2);
    for (const key of ['asha', 'bala'] as const) {
      const [item] = rows.filter((r) => r.id === items[key].id);
      expect(item!.revisionId).not.toBeNull();
      const [revision] = await db()
        .select()
        .from(payRevisions)
        .where(eq(payRevisions.id, item!.revisionId!));
      expect(revision).toMatchObject({
        incrementItemId: items[key].id,
        letterStatus: 'queued',
        effectiveFrom: EFFECTIVE,
        employmentId: team.employments[key],
        // The proposer is the manager, not the person who approved.
        createdBy: lead.userId,
      });
      // The pay in force before ends the day before; the new one starts with the cycle.
      const pay = await db()
        .select()
        .from(payAssignments)
        .where(eq(payAssignments.employmentId, team.employments[key]));
      expect(pay.find((p) => p.effectiveFrom === EFFECTIVE)).toMatchObject({
        status: 'active',
        effectiveTo: null,
      });
      expect(pay.find((p) => p.effectiveTo === '2026-09-30')).toMatchObject({
        status: 'superseded',
      });
    }
    // 10 % on ₹7,20,000 and on ₹8,40,000, exact to the paisa.
    const amountOf = async (key: 'asha' | 'bala') => {
      const [row] = await db()
        .select()
        .from(payAssignments)
        .where(
          and(
            eq(payAssignments.employmentId, team.employments[key]),
            eq(payAssignments.effectiveFrom, EFFECTIVE),
          ),
        );
      return as(team.reviewer, (s) => annualPayOf(s, row!));
    };
    expect(await amountOf('asha')).toBe(79_200_000n);
    expect(await amountOf('bala')).toBe(92_400_000n);
    const cycles = await as(team.hr, (s) => listCycles(s));
    expect(cycles.find((c) => c.id === cycleId)).toMatchObject({
      counts: { pending: 1, applied: 2, rejected: 0, withdrawn: 0 },
      usedPaise: '15600000',
      waitingPaise: '3840000',
      budgetPaise: BUDGET,
    });
    // Approving again changes nothing: they are decided.
    await expect(
      as(team.reviewer, (s) =>
        decideIncrements(s, { cycleId, itemIds: [items.asha.id], decision: 'approve' }),
      ),
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it('rejects the one that does not fit, closes the cycle, and then takes no more proposals', async () => {
    const done = await as(team.reviewer, (s) =>
      decideIncrements(s, {
        cycleId,
        itemIds: [items.chetan.id],
        decision: 'reject',
        comment: 'Over the budget.',
      }),
    );
    expect(done).toEqual({ decided: 1 });
    expect((await itemRows()).find((r) => r.id === items.chetan.id)!.status).toBe('rejected');
    await as(team.hr, (s) => closeCycle(s, cycleId));
    expect((await as(team.hr, (s) => listCycles(s))).find((c) => c.id === cycleId)!.status).toBe(
      'closed',
    );
    await expect(propose('dev', team.hr)).rejects.toMatchObject({
      code: 'errors.increments.closed',
    });
  });

  it('keeps the people without a cycle role out of it altogether', async () => {
    const clerk = await (
      await createCompStaff(t, { name: 'Prema Demo-Cycle', roleKey: 'interviewer' })
    ).actor();
    await expect(as(clerk, (s) => listCycles(s))).rejects.toBeInstanceOf(AccessDeniedError);
    await expect(as(clerk, (s) => cycleDetail(s, cycleId))).rejects.toBeInstanceOf(
      AccessDeniedError,
    );
  });
});
