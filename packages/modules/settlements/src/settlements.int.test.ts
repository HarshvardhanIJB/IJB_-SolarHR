import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, like, ne, sql } from '@solarhr/db/orm';
import {
  auditLog,
  departments,
  documentVersions,
  employmentDetails,
  employments,
  orgs,
  people,
  personOvertimeClasses,
  settlementRecoveries,
  settlements,
} from '@solarhr/db';
import {
  AccessDeniedError,
  NotFoundError,
  approveRequest,
  getRequestDetail,
  loadActor,
  proposeBrandingChange,
  reassignApproval,
  sendBackRequest,
  systemActor,
  withScope,
  type Actor,
} from '@solarhr/core';
import {
  databaseTestGate,
  createSeededTestDatabase,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import { createChromiumPdfRenderer } from '@solarhr/core/pdf';
import { proposeLayout } from '@solarhr/module-payroll-outputs';
import {
  inWords,
  money,
  sheetExample,
  type SettlementLayout,
} from '@solarhr/module-payroll-outputs/pure';
import { pdfImages, pdfPages, pdfText, testPng } from '@solarhr/module-payroll-outputs/testing-pdf';
import { seedPeopleRequests } from '@solarhr/module-people/seed';
import {
  createPayGroup,
  payGroupsOfPeople,
  approveRun,
  createRun,
  getVariance,
  lockRun,
  markReviewed,
  queueCompute,
  heldPayOf,
  recordPayment,
  runChecks,
  runComputeSweep,
  sendBackRun,
  sendForVerification as sendRun,
  verifyRun,
  wageHistory,
} from '@solarhr/module-payroll-run';
import { delegated, unsealText } from './context';
import { recoverySeal } from './constants';
import { getJournal } from '@solarhr/module-payroll-outputs';
import type { SettlementResult } from '@solarhr/payroll';
import {
  addRecovery,
  approveBonusRun,
  approveSettlement,
  cancelSettlement,
  computeAccrual,
  createBonusRun,
  downloadStatement,
  exportBonusRegister,
  fullStatement,
  fullStatementOffered,
  readStatementFile,
  requestStatement,
  getBonusRun,
  getSettlement,
  getSettlementFigures,
  gratuityOverview,
  listSettlements,
  myStatements,
  recomputeSettlement,
  removeRecovery,
  renderQueuedStatements,
  reopenSettlement,
  sendBackSettlement,
  serviceOf,
  sendBonusRun,
  sendForVerification,
  setHold,
  settlementCandidates,
  settlementWork,
  startSettlement,
  verifySettlement,
} from './index';
import { payGroupForLeaving } from './facts';
import { moveSeat } from '@solarhr/module-org';
import {
  addBank,
  as,
  at,
  closeAttendancePeriod,
  createCompStaff,
  creditLeave,
  decide,
  grantDepartmentRole,
  lockAugust,
  pinAllClocks,
  runOutputsSweep,
  seedSettlementsForTest,
  startStory,
  type Story,
} from './testing';

/*
 * The settlement told as one story on the invented payroll team: August is locked; Chetan resigns
 * on 18 Sep 2026 with 30 of 60 days' notice served; the settlement is computed, goes stale when his
 * leave changes, is recomputed, verified and approved by three different people; the September run
 * cannot lock while another leaver's settlement is still a draft, then locks with Chetan's figures
 * equal to the approved ones, is paid, and pays the settlement; the statement is made and Chetan
 * opens it. Gratuity eligibility, the September provision and a bonus run follow. Every date is
 * fixed and the clocks are pinned.
 */

const gate = await databaseTestGate();
const refusal = async (promise: PromiseLike<unknown>) => {
  try {
    await promise;
    return 'NOT REFUSED';
  } catch (error) {
    const e = error as { code?: string; message: string; cause?: { message?: string } };
    return `${e.code ?? ''} ${e.message} ${e.cause?.message ?? ''}`;
  }
};
const fakeRenderer = {
  fontCss: '',
  render: async () => Buffer.from('%PDF-1.4\n% invented test statement\n%%EOF\n'),
};

describe.skipIf(!gate.available)('settlements (database)', () => {
  let t: SeededTestDatabase;
  let store: TestObjectStore;
  let st: Story;
  let chetanId: string;
  let settlementId: string;
  let otherDept: Actor;
  let employee: Actor;
  const db = () => t.client.db;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    store = await createTestObjectStore();
    await seedSettlementsForTest(t);
    // The colleague read every staff role holds: an approval is moved to a colleague only, and the
    // verifier it is moved to below is a login with a role and no employment.
    await seedPeopleRequests(t.client.db, t.orgId);
    st = await startStory(t, { prefix: 'FNF' });
    await lockAugust(st);
    chetanId = st.team.fx.persons.chetan;
    const [dept] = await db()
      .select({ code: departments.code })
      .from(departments)
      .where(and(eq(departments.orgId, t.orgId), ne(departments.id, st.team.fx.departmentId)))
      .limit(1);
    otherDept = await (
      await createCompStaff(t, {
        name: 'Dina Deptonly Fnf',
        roleKey: 'payroll',
        scope: { department: dept!.code },
      })
    ).actor();
    employee = st.employees.asha;
    pinAllClocks(at('2026-09-20'));
  }, 900_000);

  afterAll(async () => {
    pinAllClocks(null);
    await store?.cleanup();
    await t?.drop();
  });

  it('seeds the demo settlement policy as seeded data, so a reset to the seed keeps it', async () => {
    // The rules browser tests reset rule versions to the seed (`origin <> 'seed'` deleted): a demo
    // policy saved as an ordinary edit vanished and every later settlement had no policy.
    const { rows } = await t.client.pool.query<{ origin: string }>(
      `select origin from rule_versions where org_id = $1 and pack_key = 'settlement_policy'`,
      [t.orgId],
    );
    expect(rows.map((r) => r.origin)).toEqual(['seed']);
  });

  it('opens a settlement: ends the employment, sets the deadline from the pack and computes it', async () => {
    // Another pay group of the entity, first by its code, which does not take the leaver in.
    const [elsewhere] = await db()
      .select({ id: departments.id })
      .from(departments)
      .where(and(eq(departments.orgId, t.orgId), ne(departments.id, st.team.fx.departmentId)))
      .limit(1);
    await as(st, st.team.hr, (s) =>
      createPayGroup(s, {
        legalEntityId: st.team.fx.entityId,
        code: 'AAA-OTHER',
        name: 'Another department payroll',
        settings: {
          effectiveFrom: '2026-04-01',
          payDate: { kind: 'last_day' },
          attendanceRule: 'period_ending_in_month',
          narrowing: { departmentIds: [elsewhere!.id] },
        },
      }),
    );
    const row = await as(st, st.preparer, (s) =>
      startSettlement(
        s,
        {
          personId: chetanId,
          lastWorkingDay: '2026-09-18',
          reason: 'resignation',
          noticeServedDays: 30,
          noticeRequiredDays: 60,
        },
        { now: at('2026-09-20') },
      ),
    );
    settlementId = row.id;
    expect(row.status).toBe('draft');
    expect(row.payGroupId).toBe(st.team.payGroupId);
    // Friday 18 Sep + two working days (Sunday is the weekly off): Saturday 19, Monday 21.
    expect(row.dueOn).toBe('2026-09-21');
    expect(row.dueRule).toBe('wage_payment');
    expect(row.resultStatus).toBe('ok');
    const [job] = await db()
      .select({ end: employments.endDate })
      .from(employments)
      .where(eq(employments.id, row.employmentId));
    expect(job!.end).toBe('2026-09-18');
    expect(row.endedEmployment).toBe(true);
    // A second settlement for the same employment is refused.
    expect(
      await refusal(
        as(st, st.preparer, (s) =>
          startSettlement(s, {
            personId: chetanId,
            lastWorkingDay: '2026-09-18',
            reason: 'resignation',
            noticeServedDays: 0,
          }),
        ),
      ),
    ).toMatch(/noEmployment|alreadyOpen/);
  });

  it('gives the figures with an explanation, and logs every opening', async () => {
    const { result } = await as(st, st.preparer, (s) =>
      getSettlementFigures(s, { id: settlementId, reason: 'Settlement test check' }),
    );
    expect(result).not.toBeNull();
    const r = result as SettlementResult;
    expect(r.notice).toMatchObject({ shortfallDays: 30, treatment: 'recover' });
    expect(r.items.map((i) => i.code)).toContain('notice_recovery');
    // The final month is prorated to the 18th by the engine.
    expect(r.engine.facts.time?.employedTo).toBe('2026-09-18');
    expect(r.lines.some((l) => l.code === 'earning.basic')).toBe(true);
    const notice = r.lines.find((l) => l.code === 'recovery.src.settlement.notice_recovery');
    expect(notice?.explain.map((b) => b.title)).toContain('settlement.explain.notice');
    expect(r.totals.payable - r.totals.recoverable).toBe(r.totals.net);
    const opened = await db()
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.entityId, settlementId),
          eq(auditLog.action, 'settlements.settlement.figures_opened'),
        ),
      );
    expect(opened.length).toBe(1);
    // Review 11: the opening carries the reader's reason; no reason, no figures.
    expect(opened[0]!.metadata).toMatchObject({ reason: 'Settlement test check' });
    expect(
      await refusal(
        as(st, st.preparer, (s) => getSettlementFigures(s, { id: settlementId, reason: ' ' })),
      ),
    ).toMatch(/revealReason/);
    // The page itself lists recoveries without amounts.
    const page = await as(st, st.preparer, (s) => getSettlement(s, { id: settlementId }));
    for (const r of page.recoveries ?? []) expect(r).not.toHaveProperty('amount');
    // Someone without the figures right sees the stage but no figure.
    const viewer = await (
      await createCompStaff(t, { name: 'Hema Executive Fnf', roleKey: 'hr_executive' })
    ).actor();
    const view = await as(st, viewer, (s) => getSettlement(s, { id: settlementId }));
    expect(view.can.seeFigures).toBe(false);
    expect(view.recoveries).toBeNull();
    expect(
      await refusal(
        as(st, viewer, (s) =>
          getSettlementFigures(s, { id: settlementId, reason: 'Settlement test check' }),
        ),
      ),
    ).toMatch(/accessDenied|AccessDenied|FORBIDDEN|errors\.core/i);
  });

  it('is marked stale when the leave balance changes, and recomputes', async () => {
    await creditLeave(st, chetanId, 'EL', 6000, '2026-09-01', 'chetan-el-6');
    const stale = await as(st, st.preparer, (s) => getSettlement(s, { id: settlementId }));
    expect(stale.stale).toContain('leave_changed');
    expect(
      await refusal(as(st, st.preparer, (s) => sendForVerification(s, { id: settlementId }))),
    ).toMatch(/errors\.settlements\.stale/);
    await as(st, st.preparer, (s) => recomputeSettlement(s, { id: settlementId }));
    const fresh = await as(st, st.preparer, (s) => getSettlement(s, { id: settlementId }));
    expect(fresh.stale).toEqual([]);
    const { result } = await as(st, st.preparer, (s) =>
      getSettlementFigures(s, { id: settlementId, reason: 'Settlement test check' }),
    );
    expect(result!.encashment.find((e) => e.code === 'EL')?.days).toBe('6');
    expect(result!.items.some((i) => i.group === 'encashment')).toBe(true);
    // As if opened when no group would take him: the next computation asks again, and comes to the
    // same rupees with the group it finds.
    await db()
      .update(settlements)
      .set({ payGroupId: null })
      .where(eq(settlements.id, settlementId));
    // With no group no run can be made for him, and the screen says so.
    const stuck = await as(st, st.preparer, (s) => getSettlement(s, { id: settlementId }));
    expect(stuck.noPayRun).toBe(true);
    const again = await as(st, st.preparer, (s) => recomputeSettlement(s, { id: settlementId }));
    expect(again.payGroupId).toBe(st.team.payGroupId);
    const found = await db()
      .select({ after: auditLog.after })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.entityId, settlementId),
          eq(auditLog.action, 'settlements.settlement.pay_group_found'),
        ),
      );
    expect(found).toEqual([{ after: { payGroupId: st.team.payGroupId } }]);
    const redone = await as(st, st.preparer, (s) =>
      getSettlementFigures(s, { id: settlementId, reason: 'Settlement test check' }),
    );
    expect(redone.result!.totals).toEqual(result!.totals);
    expect(redone.result!.totals.payable).toBeGreaterThan(0n);
    // Chetan has no overtime class: nothing is held back, and nothing says it is.
    expect(
      await db()
        .select()
        .from(personOvertimeClasses)
        .where(eq(personOvertimeClasses.personId, chetanId)),
    ).toEqual([]);
    expect(fresh.warnings).not.toContain('COMP_OFF_EXEMPT_NOT_PAID');
    // A recovery typed by payroll recomputes it too.
    await as(st, st.preparer, (s) =>
      addRecovery(s, {
        id: settlementId,
        label: 'Site laptop not returned',
        amountPaise: 2500000n,
        type: 'asset',
      }),
    );
    // Review 11: the amount is sealed at rest; no plain paise anywhere in the row.
    const [stored] = await db()
      .select()
      .from(settlementRecoveries)
      .where(eq(settlementRecoveries.settlementId, settlementId));
    expect(JSON.stringify(stored)).not.toContain('2500000');
    // Sealed for its own row: the envelope does not open as another row's amount.
    expect(
      await refusal(
        withScope(db(), systemActor(t.orgId), (s) =>
          unsealText(s, recoverySeal('00000000-0000-4000-8000-000000000000'), stored!.amountEnc),
        ),
      ),
    ).not.toBe('NOT REFUSED');
    // Only a positive amount is a recovery.
    expect(
      await refusal(
        as(st, st.preparer, (s) =>
          addRecovery(s, { id: settlementId, label: 'Nothing', amountPaise: 0n, type: 'other' }),
        ),
      ),
    ).toMatch(/badAmount/);
    // Review 7: add r2, remove r1, add again: a free code (r3), never a clash with r2.
    const spare = await as(st, st.preparer, (s) =>
      addRecovery(s, { id: settlementId, label: 'Spare item', amountPaise: 10000n, type: 'other' }),
    );
    void spare;
    const codes = async () =>
      (
        await db()
          .select({
            id: settlementRecoveries.id,
            code: settlementRecoveries.code,
            label: settlementRecoveries.label,
          })
          .from(settlementRecoveries)
          .where(eq(settlementRecoveries.settlementId, settlementId))
      ).sort((a, b) => a.code.localeCompare(b.code));
    const first = (await codes()).find((c) => c.code === 'r1')!;
    await as(st, st.preparer, (s) => removeRecovery(s, { id: settlementId, recoveryId: first.id }));
    await as(st, st.preparer, (s) =>
      addRecovery(s, {
        id: settlementId,
        label: 'Site laptop not returned',
        amountPaise: 2500000n,
        type: 'asset',
      }),
    );
    expect((await codes()).map((c) => c.code)).toEqual(['r2', 'r3']);
    const spareRow = (await codes()).find((c) => c.code === 'r2')!;
    await as(st, st.preparer, (s) =>
      removeRecovery(s, { id: settlementId, recoveryId: spareRow.id }),
    );
    const after = await as(st, st.preparer, (s) =>
      getSettlementFigures(s, { id: settlementId, reason: 'Settlement test check' }),
    );
    expect(after.result!.items.some((i) => i.code === 'rec_r3')).toBe(true);
    expect(after.recoveries.map((r) => r.amount)).toEqual(['2500000']);
  });

  it('does not leave draft on unverified rules where the organisation requires verified rules (a real site)', async () => {
    await db().update(orgs).set({ requireVerifiedRules: true }).where(eq(orgs.id, t.orgId));
    try {
      expect(
        await refusal(as(st, st.preparer, (s) => sendForVerification(s, { id: settlementId }))),
      ).toMatch(/Rules not verified yet: \S/);
      const still = await as(st, st.preparer, (s) => getSettlement(s, { id: settlementId }));
      expect(still.status).toBe('draft');
    } finally {
      await db().update(orgs).set({ requireVerifiedRules: false }).where(eq(orgs.id, t.orgId));
    }
  });

  it('names the leaver as the subject of each stage, and shows when no one else can act (subject rule)', async () => {
    const leaverUser = st.employees.chetan.userId!;
    const request = async () => {
      const { rows } = await t.client.pool.query<{
        id: string;
        subject_id: string | null;
        status: string;
      }>(
        `select id, subject_id, status from approval_requests
          where org_id = $1 and entity_type = $2 and entity_id = $3
          order by created_at desc limit 1`,
        [t.orgId, 'settlements.settlement_verification', settlementId],
      );
      return rows[0]!;
    };
    const view = () => as(st, st.preparer, (s) => getSettlement(s, { id: settlementId }));
    await as(st, st.preparer, (s) => sendForVerification(s, { id: settlementId }));
    const first = await request();
    expect(first.subject_id).toBe(chetanId);
    const { rows: assigned } = await t.client.pool.query<{ approver_id: string }>(
      `select approver_id from approval_assignments where org_id = $1 and request_id = $2`,
      [t.orgId, first.id],
    );
    expect(assigned.length).toBeGreaterThan(0);
    expect(assigned.map((a) => a.approver_id)).not.toContain(leaverUser);
    // The page reads the engine's own detail for the waiting stage's request (WP-55 follow-up).
    const stateOf = async () => {
      const id = (await view()).approvalRequestId;
      return id
        ? (await as(st, st.preparer, (s) => getRequestDetail(s, id))).noOtherApprover
        : null;
    };
    expect((await view()).approvalRequestId).toBe(first.id);
    expect(await stateOf()).toBe(false);

    // A request sent back from the inbox before the subject rule existed has no subject: sending
    // the settlement again (the resubmit path) gives it the leaver.
    await as(st, st.verifier, (s) =>
      sendBackRequest(s, first.id, { comment: 'Sent back from the inbox.' }),
    );
    expect((await view()).status).toBe('draft');
    await t.client.pool.query(`update approval_requests set subject_id = null where id = $1`, [
      first.id,
    ]);
    await as(st, st.preparer, (s) => sendForVerification(s, { id: settlementId }));
    const again = await request();
    expect(again.id).toBe(first.id);
    expect(again.subject_id).toBe(chetanId);

    // The engine's "no one else can approve this" state, written as the engine writes it when the
    // leaver was the only candidate: the step's assignments gone, `step_unassigned` with its reason.
    await t.client.pool.query(
      `update approval_assignments set status = 'reassigned'
        where org_id = $1 and request_id = $2 and status = 'pending'`,
      [t.orgId, again.id],
    );
    await t.client.pool.query(
      `insert into approval_actions (org_id, request_id, round, step_order, action, metadata, occurred_at)
       select r.org_id, r.id, r.round, st.step_order, 'step_unassigned', $2::jsonb, now()
         from approval_requests r
         join approval_request_steps st
           on st.request_id = r.id and st.round = r.round and st.status = 'active'
        where r.id = $1`,
      [again.id, JSON.stringify({ fallbackRoleKey: null, reason: 'noOtherApprover' })],
    );
    // The preparer on the settlement page sees the engine's state, as an administrator does.
    expect(await stateOf()).toBe(true);
    // A reader with no tie to the request (a payroll person who neither made, submitted nor holds
    // it) sees the stage waiting and the same engine state: the engine shows a request to anyone
    // holding its entity's read permission, and both settlement stages declare
    // `settlements.settlement.read`. Every reader of the settlement sees the banner, as before.
    const reader = await (
      await createCompStaff(t, { name: 'Rita Reader Fnf', roleKey: 'payroll' })
    ).actor();
    const seen = await as(st, reader, (s) => getSettlement(s, { id: settlementId }));
    expect(seen).toMatchObject({ status: 'verifying', nextAction: 'verify' });
    expect(seen.approvalRequestId).toBe(again.id);
    expect((await as(st, reader, (s) => getRequestDetail(s, again.id))).noOtherApprover).toBe(true);
    const detail = await as(st, st.approver, (s) => getRequestDetail(s, again.id));
    expect(detail.noOtherApprover).toBe(true);
    // What the banner tells the user to do clears it: someone who manages approvals reassigns it.
    expect(
      await refusal(
        as(st, st.approver, (s) =>
          reassignApproval(s, { requestId: again.id, toUserId: leaverUser }),
        ),
      ),
    ).toMatch(/subjectChecker/);
    await as(st, st.approver, (s) =>
      reassignApproval(s, { requestId: again.id, toUserId: st.verifier.userId! }),
    );
    expect(await stateOf()).toBe(false);
    // Back to draft for the next test, which goes through the stages from the start.
    await as(st, st.verifier, (s) =>
      sendBackSettlement(s, { id: settlementId, comment: 'Start the stages again.' }),
    );
    expect((await view()).status).toBe('draft');
  });

  it('goes through verification and approval by three different people, never the leaver', async () => {
    await as(st, st.preparer, (s) => sendForVerification(s, { id: settlementId }));
    // The preparer cannot verify their own settlement.
    expect(
      await refusal(as(st, st.preparer, (s) => verifySettlement(s, { id: settlementId }))),
    ).toMatch(/verifierIsPreparer/);
    // The verifier sends it back with a comment; the preparer sends it again.
    await as(st, st.verifier, (s) =>
      sendBackSettlement(s, { id: settlementId, comment: 'Check the notice days.' }),
    );
    expect((await as(st, st.preparer, (s) => getSettlement(s, { id: settlementId }))).status).toBe(
      'draft',
    );
    await as(st, st.preparer, (s) => sendForVerification(s, { id: settlementId }));
    await as(st, st.verifier, (s) => verifySettlement(s, { id: settlementId }));
    // The verifier holds no approve right; the approver approves.
    expect(
      await refusal(as(st, st.verifier, (s) => approveSettlement(s, { id: settlementId }))),
    ).toMatch(/AccessDenied|accessDenied|errors\.core/i);
    await as(st, st.approver, (s) => approveSettlement(s, { id: settlementId }));
    const view = await as(st, st.preparer, (s) => getSettlement(s, { id: settlementId }));
    expect(view.status).toBe('approved');
    expect(view.actors.preparedBy).toBeTruthy();
    expect(view.actors.verifiedBy).toBeTruthy();
    expect(view.actors.approvedBy).toBeTruthy();
    expect(
      new Set([view.actors.preparedBy, view.actors.verifiedBy, view.actors.approvedBy]).size,
    ).toBe(3);
    // The trail is in order.
    expect(view.trail.map((e) => e.action)).toEqual(
      expect.arrayContaining([
        'opened',
        'computed',
        'sent_for_verification',
        'sent_back',
        'verified',
        'approved',
      ]),
    );
  });

  it('keeps the figures fixed after approval', async () => {
    expect(
      await refusal(
        db()
          .update(settlements)
          .set({ resultEnc: 'tampered' })
          .where(eq(settlements.id, settlementId)),
      ),
    ).toMatch(/change only in draft/);
    expect(
      await refusal(
        db()
          .update(settlements)
          .set({ status: 'verified' })
          .where(eq(settlements.id, settlementId)),
      ),
    ).toMatch(/cannot move from approved to verified/);
    expect(
      await refusal(as(st, st.preparer, (s) => recomputeSettlement(s, { id: settlementId }))),
    ).toMatch(/notDraft/);
    expect(
      await refusal(
        as(st, st.preparer, (s) =>
          addRecovery(s, { id: settlementId, label: 'More', amountPaise: 100n, type: 'other' }),
        ),
      ),
    ).toMatch(/notDraft/);
  });

  it('reopens an approved settlement with a reason, for a fresh check and approval (review 1)', async () => {
    // A statement drawn of the approved figures goes with them.
    await as(st, st.preparer, (s) => requestStatement(s, { id: settlementId }));
    expect(
      await renderQueuedStatements(db(), t.orgId, { renderer: fakeRenderer, store: store.store }),
    ).toEqual({ rendered: 1, failed: 0 });
    expect(
      await refusal(
        as(st, st.preparer, (s) => reopenSettlement(s, { id: settlementId, reason: '' })),
      ),
    ).toMatch(/reasonRequired/);
    // The race: the settlement is reopened while the statement is being drawn again. The drawing
    // finishes afterwards and must write nothing.
    const stored = async () =>
      (await db().select().from(settlements).where(eq(settlements.id, settlementId)))[0]!;
    const versions = async () =>
      (
        await db()
          .select({ id: documentVersions.id })
          .from(documentVersions)
          .where(eq(documentVersions.documentId, (await stored()).statementDocumentId!))
      ).length;
    const drawnBefore = await versions();
    await as(st, st.preparer, (s) => requestStatement(s, { id: settlementId }));
    let reopenedMidway: Awaited<ReturnType<typeof reopenSettlement>> | undefined;
    const interrupted = {
      fontCss: '',
      render: async () => {
        reopenedMidway = await as(st, st.preparer, (s) =>
          reopenSettlement(s, { id: settlementId, reason: 'Attendance corrected after approval.' }),
        );
        return fakeRenderer.render();
      },
    };
    expect(
      await renderQueuedStatements(db(), t.orgId, { renderer: interrupted, store: store.store }),
    ).toEqual({ rendered: 0, failed: 0 });
    const reopened = reopenedMidway!;
    expect(await versions()).toBe(drawnBefore);
    // Nothing is queued or ready, and staff get no file of the figures reopened.
    expect((await stored()).statementState).toBe('none');
    expect(
      await refusal(
        as(st, st.preparer, (s) =>
          downloadStatement(s, { id: settlementId, reason: 'Checking' }, { store: store.store }),
        ),
      ),
    ).toMatch(/statementNotReady/);
    expect(reopened.status).toBe('draft');
    expect(reopened.approvedBy).toBeNull();
    expect(reopened.verifiedBy).toBeNull();
    expect(reopened.approvedDigest).toBeNull();
    // The statement drawn before is no longer of the figures: no full copy of a draft.
    expect(
      await refusal(
        as(st, st.preparer, (s) =>
          fullStatement(s, { id: settlementId, reason: 'Checking' }, { store: store.store }),
        ),
      ),
    ).toMatch(/statementNotReady/);
    expect(await as(st, st.preparer, (s) => fullStatementOffered(s, { id: settlementId }))).toBe(
      false,
    );
    const view = await as(st, st.preparer, (s) => getSettlement(s, { id: settlementId }));
    expect(view.trail.map((e) => e.action)).toContain('reopened');
    // The usual three different people again.
    await as(st, st.preparer, (s) => sendForVerification(s, { id: settlementId }));
    expect(
      await refusal(as(st, st.preparer, (s) => verifySettlement(s, { id: settlementId }))),
    ).toMatch(/verifierIsPreparer/);
    await as(st, st.verifier, (s) => verifySettlement(s, { id: settlementId }));
    await as(st, st.approver, (s) => approveSettlement(s, { id: settlementId }));
    expect((await as(st, st.preparer, (s) => getSettlement(s, { id: settlementId }))).status).toBe(
      'approved',
    );
  });

  it('scopes every action by the permission exercised, not the read grant (review 6)', async () => {
    // Read everywhere (hr_executive, organisation-wide) plus prepare in another department only.
    const split = await createCompStaff(t, {
      name: 'Rohit Splitscope Fnf',
      roleKey: 'hr_executive',
    });
    const [dept] = await db()
      .select({ id: departments.id })
      .from(departments)
      .where(and(eq(departments.orgId, t.orgId), ne(departments.id, st.team.fx.departmentId)))
      .limit(1);
    const before = await split.actor();
    await grantDepartmentRole(t, before, 'payroll', dept!.id);
    const actor = await loadActor(db(), { orgId: t.orgId, userId: split.id });
    // Reads Chetan's settlement, but cannot act on it or open its figures.
    await as(st, actor, (s) => getSettlement(s, { id: settlementId }));
    expect(
      await refusal(
        as(st, actor, (s) => setHold(s, { id: settlementId, onHold: true, reason: 'Scope test.' })),
      ),
    ).toMatch(/notFound|NotFound|NOT_FOUND/);
    expect(
      await refusal(
        as(st, actor, (s) =>
          getSettlementFigures(s, { id: settlementId, reason: 'Settlement test check' }),
        ),
      ),
    ).toMatch(/notFound|NotFound|accessDenied|AccessDenied|errors\.core/i);
    // Candidates under the caller's own opening scope: none of the team's department.
    const candidates = await as(st, otherDept, (s) =>
      settlementCandidates(s, { asOf: '2026-09-20' }),
    );
    expect(candidates.some((c) => c.personId === st.team.fx.persons.asha)).toBe(false);
    const all = await as(st, st.preparer, (s) => settlementCandidates(s, { asOf: '2026-09-20' }));
    expect(all.some((c) => c.personId === st.team.fx.persons.asha)).toBe(true);
    // A provision for an entity outside the caller's grant is refused.
    expect(
      await refusal(
        as(st, otherDept, (s) =>
          computeAccrual(s, { legalEntityId: st.team.fx.entityId, month: '2026-08-01' }),
        ),
      ),
    ).toMatch(/AccessDenied|accessDenied|errors\.core/i);
  });

  it('confines a department-scoped user to their own department', async () => {
    const list = await as(st, otherDept, (s) => listSettlements(s));
    expect(list.rows.find((r) => r.id === settlementId)).toBeUndefined();
    expect(await refusal(as(st, otherDept, (s) => getSettlement(s, { id: settlementId })))).toMatch(
      /notFound|NotFound|NOT_FOUND|errors\.core/i,
    );
    expect(
      await refusal(
        as(st, otherDept, (s) =>
          startSettlement(s, {
            personId: st.team.fx.persons.asha,
            lastWorkingDay: '2026-09-25',
            reason: 'resignation',
            noticeServedDays: 0,
          }),
        ),
      ),
    ).not.toBe('NOT REFUSED');
    // An employee holds no settlement right at all.
    expect(await refusal(as(st, employee, (s) => listSettlements(s)))).toMatch(
      /AccessDenied|accessDenied|errors\.core/i,
    );
  });

  it('shows on the home of whoever acts next', async () => {
    const work = await as(st, st.preparer, (s) => settlementWork(s, { now: at('2026-09-22') }));
    expect(work.pay).toMatchObject({ count: 1, overdue: true });
  });

  it('is paid by the September run, which must match the approved figures', async () => {
    pinAllClocks(at('2026-09-28'));
    // Bala also leaves on 25 Sep; his settlement stays a draft for now.
    const bala = await as(st, st.preparer, (s) =>
      startSettlement(s, {
        personId: st.team.fx.persons.bala,
        lastWorkingDay: '2026-09-25',
        reason: 'resignation',
        noticeServedDays: 30,
        noticeRequiredDays: 30,
      }),
    );
    st.periods.sep = await closeAttendancePeriod(st.t, st.team, {
      from: '2026-08-26',
      to: '2026-09-25',
      now: at('2026-09-28'),
    });
    await addBank(
      st,
      'dev',
      7,
      [...st.prefix].reduce((a, c) => a + c.charCodeAt(0), 0),
    );
    const run = await as(st, st.preparer, (s) =>
      createRun(s, { payGroupId: st.team.payGroupId, kind: 'regular', month: '2026-09' }),
    );
    st.runs.sep = run.id;
    await as(st, st.preparer, (s) => queueCompute(s, { runId: run.id }, { now: at('2026-09-28') }));
    expect((await runComputeSweep(db(), { now: at('2026-09-28') })).failed).toBe(0);
    const checks = await as(st, st.preparer, (s) => runChecks(s, { runId: run.id }));
    if (!checks.canSend)
      console.error(
        JSON.stringify(checks, (_k, v) => (typeof v === 'bigint' ? v.toString() : v), 1),
      );
    await as(st, st.preparer, (s) => sendRun(s, { runId: run.id }));
    const variance = await as(st, st.verifier, (s) => getVariance(s, { runId: run.id }));
    const flagged = variance.people.filter((p) => p.flagged).map((p) => p.personId);
    if (flagged.length)
      await as(st, st.verifier, (s) => markReviewed(s, { runId: run.id, personIds: flagged }));
    await as(st, st.verifier, (s) => verifyRun(s, { runId: run.id }));
    await as(st, st.approver, (s) => approveRun(s, { runId: run.id }));
    // Bala's settlement is still a draft and the run pays him in full: no lock.
    expect(await refusal(as(st, st.preparer, (s) => lockRun(s, { runId: run.id })))).toMatch(
      /errors\.settlements\.openForRun/,
    );
    await as(st, st.preparer, (s) =>
      cancelSettlement(s, { id: bala.id, reason: 'Opened to test the lock.' }),
    );
    // Cancelling put Bala's employment back (no exit date): the computed run is stale and must be
    // computed and approved again before it can lock.
    expect(await refusal(as(st, st.preparer, (s) => lockRun(s, { runId: run.id })))).toMatch(
      /errors\.payrollRun\.stale/,
    );
    await as(st, st.preparer, (s) =>
      sendBackRun(s, { runId: run.id, comment: 'Bala stays: compute again.' }),
    );
    await as(st, st.preparer, (s) => queueCompute(s, { runId: run.id }, { now: at('2026-09-28') }));
    expect((await runComputeSweep(db(), { now: at('2026-09-28') })).failed).toBe(0);
    await as(st, st.preparer, (s) => sendRun(s, { runId: run.id }));
    const again = await as(st, st.verifier, (s) => getVariance(s, { runId: run.id }));
    const flaggedAgain = again.people.filter((p) => p.flagged).map((p) => p.personId);
    if (flaggedAgain.length)
      await as(st, st.verifier, (s) => markReviewed(s, { runId: run.id, personIds: flaggedAgain }));
    await as(st, st.verifier, (s) => verifyRun(s, { runId: run.id }));
    await as(st, st.approver, (s) => approveRun(s, { runId: run.id }));
    await as(st, st.preparer, (s) => lockRun(s, { runId: run.id }));
    const matched = await db()
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.entityId, settlementId),
          eq(auditLog.action, 'settlements.settlement.run_matched'),
        ),
      );
    expect(matched.length).toBe(1);
    await as(st, st.verifier, (s) =>
      recordPayment(
        s,
        { runId: run.id, paidOn: '2026-09-28', bankReference: 'FNF-TEST-001' },
        { now: at('2026-09-28') },
      ),
    );
    const paid = await as(st, st.preparer, (s) =>
      getSettlement(s, { id: settlementId }, { now: at('2026-09-28') }),
    );
    expect(paid.status).toBe('paid');
    expect(paid.paidOn).toBe('2026-09-30');
    // Paid after the 21st: late.
    expect(paid.deadline).toBe('paid_late');
    expect(paid.statementState).toBe('queued');
  });

  it('makes the statement and lets the leaver alone open it (logged)', async () => {
    const r = await renderQueuedStatements(db(), t.orgId, {
      renderer: fakeRenderer,
      store: store.store,
    });
    expect(r).toEqual({ rendered: 1, failed: 0 });
    const chetan = st.employees.chetan;
    const mine = await as(st, chetan, (s) => myStatements(s));
    expect(mine).toEqual([expect.objectContaining({ id: settlementId, ready: true })]);
    const link = await as(st, chetan, (s) =>
      downloadStatement(s, { id: settlementId }, { store: store.store }),
    );
    expect(link.fileName).toMatch(/final-settlement-2026-09-18\.pdf/);
    expect(
      await refusal(as(st, st.employees.asha, (s) => downloadStatement(s, { id: settlementId }))),
    ).toMatch(/AccessDenied|accessDenied|NotFound|notFound|errors\.core/i);
    const downloads = await db()
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.entityId, settlementId),
          eq(auditLog.action, 'settlements.statement.downloaded'),
        ),
      );
    expect(downloads.length).toBe(1);
  });

  describe('in a company’s own settlement sheet', () => {
    const renderer = createChromiumPdfRenderer();
    afterAll(() => renderer.close());
    // Every page handed to the renderer: a stored file is drawn from one of them and nothing else.
    const drawn: string[] = [];
    const spy = {
      fontCss: renderer.fontCss,
      render: (input: Parameters<typeof renderer.render>[0]) => {
        drawn.push(input.html);
        return renderer.render(input);
      },
    };
    const PAN = /ZZZY[A-Z]\d{4}[A-Z]/;
    const flat = (pages: string[]) => pages.join(' ').replace(/\s+/g, ' ');
    const inOrder = (text: string, words: string[]) => {
      let at = 0;
      for (const word of words) {
        const found = text.indexOf(word, at);
        expect(found, `"${word}" after position ${at}`).toBeGreaterThanOrEqual(0);
        at = found + word.length;
      }
    };
    /** A settlement layout sent by the maker, approved by another, and the statement drawn in it. */
    const drawIn = async (layout: SettlementLayout) => {
      const { id } = await as(st, st.preparer, (s) =>
        proposeLayout(s, {
          document: 'settlement',
          legalEntityId: null,
          effectiveFrom: '2026-08-01',
          layout,
        }),
      );
      await decide(st, st.approver, 'payroll.document_layout_change', id);
      await as(st, st.preparer, (s) => requestStatement(s, { id: settlementId }));
      expect(
        await renderQueuedStatements(db(), t.orgId, { renderer: spy, store: store.store }),
      ).toEqual({ rendered: 1, failed: 0 });
      return as(st, st.employees.chetan, (s) =>
        readStatementFile(s, { id: settlementId }, { store: store.store }),
      );
    };
    const staff = async (name: string, roleKey: string) =>
      (await createCompStaff(t, { name, roleKey })).actor();

    it('prints the fields, rows, totals and signatures of the real settlement, under the logo', async () => {
      const hr = await staff('Hema Branding Fnf', 'hr_admin');
      const admin = await staff('Adi Branding Fnf', 'admin');
      const sent = await as(st, hr, (s) =>
        proposeBrandingChange(
          s,
          {
            entityId: st.team.fx.entityId,
            logo: { fileName: 'logo.png', mediaType: 'image/png', bytes: testPng(120, 40) },
          },
          { store: store.store },
        ),
      );
      await as(st, admin, (s) =>
        approveRequest(s, sent.approvalRequestId, { comment: null }, { now: st.clock }),
      );

      const sheet = sheetExample();
      const bytes = await drawIn({
        ...sheet,
        header: [
          ...sheet.header,
          [{ source: 'finalPeriodDays', label: 'Days in the final period', empty: '' }],
        ],
      });
      const { result } = await as(st, st.preparer, (s) =>
        getSettlementFigures(s, { id: settlementId, reason: 'Checking the sheet' }),
      );
      const net = result!.totals.gross - result!.totals.deductions;
      // The days the settlement itself worked the last month on, never a count of its own.
      const time = result!.engine.facts.time!;
      expect(Number(time.payableDays)).toBeGreaterThan(0);
      inOrder(flat(await pdfText(bytes)), [
        'SETTLEMENT ON LEAVING',
        'Name',
        'Home address',
        'Joined',
        'Role',
        'Left',
        '18 Sep 2026',
        'Staff code',
        'Why',
        `Days paid in the last month ${Number(time.payableDays)}`,
        'Notice recovered',
        'Earned leave left',
        `Days in the final period ${Number(time.employedDays)}`,
        'Owed to you',
        'Owed by you',
        'Basic pay',
        'Provident fund',
        'Gratuity',
        `Earned (A) ${money(result!.totals.gross, 0, false)}`,
        `Taken (B) ${money(result!.totals.deductions, 0, false)}`,
        `To be paid (A less B) ${money(net, 0, false)}`,
        `Amount in words: ${inWords(net, 'rupees_last', 0)}`,
        // Something is owed, so what payroll pays is said under the table.
        `Paid to you by payroll ${money(result!.totals.payable, 0, false)}`,
        `Due from you separately (not deducted) ${money(result!.totals.recoverable, 0, false)}`,
        'Made by',
        'Checked by',
        'Received by',
      ]);
      // One page, and no text of the sheet's within 10 mm of an edge.
      const pages = await pdfPages(bytes);
      expect(pages).toHaveLength(1);
      const { clear } = pages[0]!;
      for (const side of ['left', 'right', 'top', 'bottom'] as const)
        expect(clear[side], `${side} ${JSON.stringify(clear)}`).toBeGreaterThanOrEqual(10);
      // The logo, top left, and no other picture.
      const [first] = await pdfImages(bytes);
      expect(first!.images).toHaveLength(1);
      const [logo] = first!.images;
      expect(logo!.left).toBeLessThan(90);
      expect(logo!.top).toBeLessThan(90);
      expect(logo!.width / logo!.height).toBeCloseTo(3, 0);
    });

    it('draws identifiers in full only on request, for whoever may see them', async () => {
      const sheet = sheetExample();
      const layout: SettlementLayout = {
        ...sheet,
        header: [...sheet.header, [{ source: 'pan', label: 'Tax number', empty: '' }]],
        fullIdentifiers: ['pan'],
      };
      drawn.length = 0;
      const stored = flat(await pdfText(await drawIn(layout)));
      expect(stored).toContain('Tax number');
      expect(stored).not.toMatch(PAN);
      expect(drawn.join(' ')).not.toMatch(PAN);

      const chetan = st.employees.chetan;
      const id = settlementId;
      expect(await as(st, chetan, (s) => fullStatementOffered(s, { id }))).toBe(true);
      const own = await as(st, chetan, (s) => fullStatement(s, { id }, { store: store.store }));
      expect(own.html).toMatch(PAN);
      expect(own.html).toContain("font-family: 'Inter'");
      expect(own.html).toContain('personal details shown are today’s');
      const payroll = await as(st, st.preparer, (s) =>
        fullStatement(s, { id, reason: 'The bank asked for it' }, { store: store.store }),
      );
      expect(payroll.html).toMatch(PAN);
      // The system administrator may open the settlement, but holds no right to reveal a PAN.
      const admin = await staff('Ari Files Fnf', 'admin');
      expect(await as(st, admin, (s) => fullStatementOffered(s, { id }))).toBe(false);
      expect(
        await refusal(
          as(st, admin, (s) =>
            fullStatement(s, { id, reason: 'Only looking' }, { store: store.store }),
          ),
        ),
      ).toMatch(/AccessDenied|accessDenied|errors\.core/i);
      // Nor anybody who is neither the leaver nor allowed the figures.
      expect(
        await refusal(
          as(st, st.employees.asha, (s) => fullStatement(s, { id }, { store: store.store })),
        ),
      ).toMatch(/AccessDenied|accessDenied|NotFound|notFound|errors\.core/i);

      // A statement drawn of another approval's figures gets no full copy until it is drawn again.
      const drawnOf = (statementDigest: string | null) =>
        db().update(settlements).set({ statementDigest }).where(eq(settlements.id, id));
      const [row] = await db().select().from(settlements).where(eq(settlements.id, id));
      expect(row!.statementDigest).toBe(row!.approvedDigest);
      await drawnOf('another approval');
      expect(
        await refusal(as(st, chetan, (s) => fullStatement(s, { id }, { store: store.store }))),
      ).toMatch(/statementNotReady/);
      // Nor the stored file: it shows other figures than the ones approved.
      expect(
        await refusal(as(st, chetan, (s) => downloadStatement(s, { id }, { store: store.store }))),
      ).toMatch(/statementNotReady/);
      await drawnOf(row!.statementDigest);

      const audits = await db()
        .select()
        .from(auditLog)
        .where(
          and(
            eq(auditLog.entityId, id),
            eq(auditLog.action, 'settlements.statement.downloaded_in_full'),
          ),
        );
      expect(audits).toHaveLength(2);
      // Who opened it, and whose it is.
      expect(audits.map((a) => a.actorUserId).sort()).toEqual(
        [chetan.userId, st.preparer.userId].sort(),
      );
      expect(audits.map((a) => (a.metadata as { personId?: string }).personId)).toEqual([
        chetanId,
        chetanId,
      ]);
      expect(JSON.stringify(audits.map((a) => a.metadata))).not.toMatch(PAN);
    });
  });

  it('gives a sign-in no longer linked to the leaver nothing of their statement', async () => {
    const chetan = st.employees.chetan;
    const link = (userId: string | null) =>
      db().update(people).set({ userId }).where(eq(people.id, chetanId));
    expect(await as(st, chetan, (s) => myStatements(s))).toHaveLength(1);
    await link(null);
    try {
      // The settlement still names the old sign-in; the person's record does not.
      expect(await as(st, chetan, (s) => myStatements(s))).toEqual([]);
      for (const open of [
        () => as(st, chetan, (s) => fullStatement(s, { id: settlementId }, { store: store.store })),
        () =>
          as(st, chetan, (s) => downloadStatement(s, { id: settlementId }, { store: store.store })),
        () => as(st, chetan, (s) => fullStatementOffered(s, { id: settlementId })),
      ])
        expect(await refusal(open())).toMatch(
          /AccessDenied|accessDenied|NotFound|notFound|errors\.core/i,
        );
    } finally {
      await link(chetan.userId);
    }
  });

  it('never writes an amount into the audit trail', async () => {
    const { result } = await as(st, st.preparer, (s) =>
      getSettlementFigures(s, { id: settlementId, reason: 'Settlement test check' }),
    );
    const net = (
      result!.totals.paidNow > 0n ? result!.totals.paidNow : result!.totals.recoverable
    ).toString();
    expect(net.length).toBeGreaterThan(4);
    const rows = await db()
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.orgId, t.orgId), like(auditLog.action, 'settlements.%')));
    for (const row of rows)
      expect(
        JSON.stringify(row, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)),
      ).not.toContain(net);
  });

  it('blocks a settlement whose leaving month a locked run already paid in full', async () => {
    const late = await as(st, st.preparer, (s) =>
      startSettlement(s, {
        personId: st.team.fx.persons.asha,
        lastWorkingDay: '2026-09-24',
        reason: 'resignation',
        noticeServedDays: 30,
        noticeRequiredDays: 30,
      }),
    );
    expect(late.resultStatus).toBe('blocked');
    const view = await as(st, st.preparer, (s) => getSettlement(s, { id: late.id }));
    expect(view.problems).toContain('FINAL_MONTH_LOCKED');
    expect(view.can.send).toBe(false);
    // Asha holds payroll rights herself: never on her own settlement (smaller items, review 12).
    await grantDepartmentRole(t, employee, 'payroll', st.team.fx.departmentId);
    const asha = await loadActor(db(), { orgId: t.orgId, userId: employee.userId! });
    expect(
      await refusal(
        as(st, asha, (s) => cancelSettlement(s, { id: late.id, reason: 'My own settlement.' })),
      ),
    ).toMatch(/ownSettlement/);
    // Hers is the only open settlement: her preparer queue stays empty.
    const queue = await as(st, asha, (s) => settlementWork(s, { now: at('2026-09-28') }));
    expect(queue.prepare).toBeNull();
    await t.client.pool.query(
      `delete from role_assignments where org_id = $1 and user_id = $2
          and role_id = (select id from roles where org_id = $1 and key = 'payroll')`,
      [t.orgId, employee.userId],
    );
    // Cancelling undoes exactly what opening did: the end date and reason it wrote, audited.
    const [ended] = await db()
      .select()
      .from(employments)
      .where(eq(employments.id, late.employmentId));
    expect(ended!.endDate).toBe('2026-09-24');
    await as(st, st.preparer, (s) =>
      cancelSettlement(s, { id: late.id, reason: 'Opened too late.' }),
    );
    const [back] = await db()
      .select()
      .from(employments)
      .where(eq(employments.id, late.employmentId));
    expect(back!.endDate).toBeNull();
    expect(back!.endReason).toBeNull();
    const reopenAudit = await db()
      .select()
      .from(auditLog)
      .where(
        and(eq(auditLog.entityId, late.employmentId), eq(auditLog.action, 'org.employment.reopen')),
      );
    expect(reopenAudit).toHaveLength(1);
  });

  it('leaves an employment end alone when someone else has changed it since', async () => {
    const again = await as(st, st.preparer, (s) =>
      startSettlement(s, {
        personId: st.team.fx.persons.asha,
        lastWorkingDay: '2026-10-30',
        reason: 'resignation',
        noticeServedDays: 30,
        noticeRequiredDays: 30,
      }),
    );
    await db()
      .update(employments)
      .set({ endDate: '2026-10-31', endReason: 'Changed by HR (invented)' })
      .where(eq(employments.id, again.employmentId));
    const result = await as(st, st.preparer, (s) =>
      cancelSettlement(s, { id: again.id, reason: 'Wrong date, HR owns the end now.' }),
    );
    expect(result.employment).toBe('kept_end_changed');
    const [kept] = await db()
      .select()
      .from(employments)
      .where(eq(employments.id, again.employmentId));
    expect(kept).toMatchObject({ endDate: '2026-10-31', endReason: 'Changed by HR (invented)' });
    await db()
      .update(employments)
      .set({ endDate: null, endReason: null })
      .where(eq(employments.id, again.employmentId));
  });

  it('cancels a settlement opened in error even when the seat has been filled since (N3)', async () => {
    const head = await as(st, st.preparer, (s) =>
      startSettlement(s, {
        personId: st.team.fx.persons.head,
        lastWorkingDay: '2026-11-30',
        reason: 'resignation',
        noticeServedDays: 30,
        noticeRequiredDays: 30,
      }),
    );
    const [job] = await db()
      .select()
      .from(employments)
      .where(eq(employments.id, head.employmentId));
    // Invented: someone holds the seat for a day after the end.
    await db().insert(employments).values({
      orgId: t.orgId,
      personId: st.team.fx.persons.director,
      positionId: job!.positionId,
      startDate: '2026-12-01',
      endDate: '2026-12-01',
      endReason: 'Invented test seat holder',
    });
    const result = await as(st, st.preparer, (s) =>
      cancelSettlement(s, { id: head.id, reason: 'Opened for the wrong person.' }),
    );
    // The cancel goes through; the employment stays ended, and the result, trail and audit say so.
    expect(result.status).toBe('cancelled');
    expect(result.employment).toBe('kept_seat_taken');
    const [still] = await db()
      .select()
      .from(employments)
      .where(eq(employments.id, head.employmentId));
    expect(still!.endDate).toBe('2026-11-30');
    const [audit] = await db()
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.entityId, head.id),
          eq(auditLog.action, 'settlements.settlement.cancelled'),
        ),
      );
    expect(audit!.metadata).toMatchObject({ employment: 'kept_seat_taken' });
    const view = await as(st, st.preparer, (s) => getSettlement(s, { id: head.id }));
    expect(view.trail.map((e) => e.action)).toContain('employment_kept');
  });

  it('lists gratuity eligibility and liability and posts the month provision to the journal', async () => {
    // Review 11: each person's wage and liability are masked until a reason is given.
    const masked = await as(st, st.preparer, (s) => gratuityOverview(s, { asOf: '2026-09-30' }));
    const hidden = masked.rows.filter((r) => r.legalEntityId === st.team.fx.entityId);
    expect(masked.revealed).toBe(false);
    expect(hidden.every((r) => r.liability === null && r.lastWage === null && r.hasWage)).toBe(
      true,
    );
    const overview = await as(st, st.preparer, (s) =>
      gratuityOverview(s, { asOf: '2026-09-30', reveal: { reason: 'Provision check' } }),
    );
    const team = overview.rows.filter((r) => r.legalEntityId === st.team.fx.entityId);
    expect(team.length).toBeGreaterThan(0);
    expect(team.some((r) => r.personId === chetanId)).toBe(false);
    expect(team.every((r) => r.liability !== null)).toBe(true);
    expect(masked.totals).toEqual(overview.totals);
    // Review 9: September's run is locked and paid: no change without an explicit correction.
    expect(
      await refusal(
        as(st, st.preparer, (s) =>
          computeAccrual(s, { legalEntityId: st.team.fx.entityId, month: '2026-09-01' }),
        ),
      ),
    ).toMatch(/monthLocked/);
    const accrual = await as(st, st.preparer, (s) =>
      computeAccrual(s, {
        legalEntityId: st.team.fx.entityId,
        month: '2026-09-01',
        correction: { reason: 'First provision for September (test).' },
      }),
    );
    expect(accrual.people).toBe(team.length);
    const corrected = await db()
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.orgId, t.orgId), like(auditLog.action, 'settlements.gratuity.%')));
    expect(corrected.some((a) => JSON.stringify(a.metadata).includes('First provision'))).toBe(
      true,
    );
    await runOutputsSweep(db(), { deps: { store: store.store } });
    // An unmapped provision ledger is left out of the journal; it never blanks the run's journal.
    const journal = await as(st, st.preparer, (s) => getJournal(s, { runId: st.runs.sep! }));
    expect(journal.skipped.map((u) => u.key)).toEqual(
      expect.arrayContaining(['provision:gratuity', 'provision_payable:gratuity']),
    );
    // (This story maps no ledgers, so the run's own keys stay unmapped; the provision is never among them.)
    expect(journal.unmapped.map((u) => u.key)).not.toContain('provision:gratuity');
    expect(journal.unmapped.map((u) => u.key)).not.toContain('provision_payable:gratuity');
    expect(await refusal(as(st, employee, (s) => gratuityOverview(s)))).toMatch(
      /AccessDenied|accessDenied|errors\.core/i,
    );
  });

  it('counts service across a seat transfer: six years, not the three of the live row', async () => {
    // Invented history for Lata (lead): a first seat from 1 Oct 2020 to 30 Sep 2023, then the live
    // seat from 1 Oct 2023 (a transfer three years ago). No date of joining recorded: service starts
    // on her earliest row. On 30 Sep 2026 that is 6 years 0 months: eligible, 6 years counted.
    const lead = st.team.fx.persons.lead;
    const [live] = await db()
      .select()
      .from(employments)
      .where(and(eq(employments.personId, lead), sql`${employments.endDate} is null`));
    await db()
      .update(employmentDetails)
      .set({ dateOfJoining: null })
      .where(eq(employmentDetails.employmentId, live!.id));
    await db()
      .update(employments)
      .set({ startDate: '2023-10-01' })
      .where(eq(employments.id, live!.id));
    await db().insert(employments).values({
      orgId: t.orgId,
      personId: lead,
      positionId: st.team.fx.seats.vacant,
      startDate: '2020-10-01',
      endDate: '2023-09-30',
      endReason: 'Transferred (invented test history)',
    });
    const startOf = () =>
      as(st, st.preparer, (s) =>
        serviceOf(s, { personId: lead, employmentId: live!.id }, '2026-09-30'),
      ).then((x) => x?.start);
    expect(await startOf()).toBe('2020-10-01');
    const overview = await as(st, st.preparer, (s) =>
      gratuityOverview(s, { asOf: '2026-09-30', reveal: { reason: 'Service check' } }),
    );
    const rows = overview.rows.filter((r) => r.personId === lead);
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row).toMatchObject({
      completedYears: 6,
      extraMonths: 0,
      eligible: true,
      joiningDate: '2020-10-01',
    });
    // Liability = last wage × 15 / 26 × 6, to the rupee.
    const wage = BigInt(row.lastWage!);
    const rupees = (wage * 90n * 2n + 26n * 100n) / (26n * 100n * 2n);
    expect(BigInt(row.liability!)).toBe(rupees * 100n);
    // Review 4: an earlier employment before a real gap (a rehire) does not count.
    await db().insert(employments).values({
      orgId: t.orgId,
      personId: lead,
      positionId: st.team.fx.seats.vacant,
      startDate: '2014-01-01',
      endDate: '2016-12-31',
      endReason: 'Resigned (invented test history)',
    });
    expect(await startOf()).toBe('2020-10-01');
    // With a date of joining recorded inside the continuous service, that date wins.
    await db()
      .update(employmentDetails)
      .set({ dateOfJoining: '2020-10-15' })
      .where(eq(employmentDetails.employmentId, live!.id));
    expect(await startOf()).toBe('2020-10-15');
  });

  it('runs the statutory bonus for the year: limits, eligibility list, approval by another person', async () => {
    pinAllClocks(at('2027-04-10'));
    const base = {
      legalEntityId: st.team.fx.entityId,
      yearOf: '2026-04-01',
      exGratia: true,
      payMonth: '2027-04-01',
    };
    expect(
      await refusal(
        as(st, st.preparer, (s) =>
          createBonusRun(s, { ...base, ratePercent: '25' }, { now: at('2027-04-10') }),
        ),
      ),
    ).toMatch(/rateOutsideLimits/);
    const run = await as(st, st.preparer, (s) =>
      createBonusRun(s, { ...base, ratePercent: '10' }, { now: at('2027-04-10') }),
    );
    expect(run.yearFrom).toBe('2026-04-01');
    expect(run.yearTo).toBe('2027-03-31');
    // Review 11: each person's figures are masked until a reason is given.
    const masked = await as(st, st.preparer, (s) => getBonusRun(s, { runId: run.id }));
    expect(masked.register.every((r) => r.bonus === null)).toBe(true);
    const view = await as(st, st.preparer, (s) =>
      getBonusRun(s, { runId: run.id, reveal: { reason: 'Bonus check' } }),
    );
    const chetan = view.register.find((r) => r.personId === chetanId);
    // Chetan's pro-rata bonus was paid in his settlement.
    expect(chetan).toMatchObject({ outcome: 'excluded', exclusion: 'settled' });
    // The team earns above the eligibility wage: ex-gratia only, never mixed with the statutory figure.
    const others = view.register.filter((r) => r.personId !== chetanId);
    expect(others.length).toBeGreaterThan(0);
    for (const r of others) {
      expect(r.bonus).toBe('0');
      expect(['ex_gratia', 'excluded']).toContain(r.outcome);
    }
    expect(await refusal(as(st, employee, (s) => getBonusRun(s, { runId: run.id })))).toMatch(
      /AccessDenied|accessDenied|errors\.core/i,
    );
    // A real site: the bonus does not go for approval on unverified rules.
    await db().update(orgs).set({ requireVerifiedRules: true }).where(eq(orgs.id, t.orgId));
    try {
      expect(await refusal(as(st, st.preparer, (s) => sendBonusRun(s, { runId: run.id })))).toMatch(
        /Rules not verified yet: \S/,
      );
    } finally {
      await db().update(orgs).set({ requireVerifiedRules: false }).where(eq(orgs.id, t.orgId));
    }
    await as(st, st.preparer, (s) => sendBonusRun(s, { runId: run.id }));
    await as(st, st.approver, (s) => approveBonusRun(s, { runId: run.id }));
    expect((await as(st, st.preparer, (s) => getBonusRun(s, { runId: run.id }))).status).toBe(
      'approved',
    );
    const file = await as(st, st.preparer, (s) =>
      exportBonusRegister(
        s,
        { runId: run.id, reason: 'Register for filing' },
        { store: store.store },
      ),
    );
    expect(file.fileName).toBe('bonus-register-2026-27.xlsx');
  });

  it('holds a settlement and refuses a hold without a reason', async () => {
    pinAllClocks(at('2026-09-28'));
    const dev = await as(st, st.preparer, (s) =>
      startSettlement(s, {
        personId: st.team.fx.persons.dev,
        lastWorkingDay: '2026-10-02',
        reason: 'termination',
        noticeServedDays: 0,
        noticeRequiredDays: 30,
      }),
    );
    expect(
      await refusal(as(st, st.preparer, (s) => setHold(s, { id: dev.id, onHold: true }))),
    ).toMatch(/reasonRequired/);
    const held = await as(st, st.preparer, (s) =>
      setHold(s, { id: dev.id, onHold: true, reason: 'Clearance from the site store pending.' }),
    );
    expect(held.onHold).toBe(true);
    const fig = await as(st, st.preparer, (s) =>
      getSettlementFigures(s, { id: dev.id, reason: 'Settlement test check' }),
    );
    // Terminated with no notice given: notice pay; his August pay was held and is part of what is payable.
    expect(fig.result?.notice.treatment).toBe('pay');
    expect(fig.result?.heldSalary.map((h) => h.periodFrom)).toEqual(['2026-08-01']);
    expect(fig.result!.totals.payable).toBe(
      fig.result!.totals.paidNow + fig.result!.heldSalary[0]!.net,
    );
    void sql;
  });

  it('reads wage history and held pay through payroll-run (additive reads, figure right needed)', async () => {
    const months = await as(st, st.preparer, (s) =>
      wageHistory(delegated(s, ['payroll.result.read']), {
        legalEntityId: st.team.fx.entityId,
        from: '2026-08-01',
        to: '2026-09-01',
      }),
    );
    const chetan = months.filter((m) => m.personId === chetanId);
    expect(chetan.map((m) => m.periodFrom)).toEqual(['2026-08-01', '2026-09-01']);
    expect(chetan.every((m) => m.gratuityWage > 0n && m.bonusWage > 0n)).toBe(true);
    const held = await as(st, st.preparer, (s) =>
      heldPayOf(delegated(s, ['payroll.result.read']), { personId: st.team.fx.persons.dev }),
    );
    expect(held).toEqual([
      expect.objectContaining({ periodFrom: '2026-08-01', releasedInRunId: null }),
    ]);
    expect(
      await refusal(
        as(st, employee, (s) => wageHistory(s, { from: '2026-08-01', to: '2026-09-01' })),
      ),
    ).toMatch(/AccessDenied|accessDenied|errors\.core/i);
  });

  // Last: the groups it adds take people a second time.
  it('counts only the groups of the job being settled, and prefers the one that last paid', async () => {
    const { bala, lead } = st.team.fx.persons;
    const job = st.team.employments.bala;
    const group = (code: string, narrowing?: { gradeCodes: string[] }) =>
      as(st, st.team.hr, (s) =>
        createPayGroup(s, {
          legalEntityId: st.team.fx.entityId,
          code,
          name: `Invented group ${code}`,
          settings: {
            effectiveFrom: '2026-04-01',
            payDate: { kind: 'last_day' },
            attendanceRule: 'period_ending_in_month',
            ...(narrowing ? { narrowing } : {}),
          },
        }),
      );
    const staff = await group('AAA-STAFF', { gradeCodes: ['L7'] });
    const groupsOf = (employmentId?: string) =>
      as(st, st.preparer, async (s) =>
        (
          await payGroupsOfPeople(s, {
            legalEntityId: st.team.fx.entityId,
            periodFrom: '2026-10-01',
            periodTo: '2026-10-31',
            personIds: [bala],
            employmentId,
          })
        ).get(bala),
      );
    const team = st.team.payGroupId;
    expect(await groupsOf(job)).toEqual([staff.id, team]);
    // Promoted into a manager's seat in October: still one job, and only the new seat counts.
    await withScope(db(), systemActor(t.orgId), (s) =>
      moveSeat(s, {
        employmentId: job,
        toPositionId: st.team.fx.seats.vacant,
        onDate: '2026-10-10',
        reason: 'Promoted (invented).',
      }),
    );
    expect(await groupsOf()).toEqual([team]);
    // As two jobs in the company instead (the earlier one ended, not continued): the groups of the
    // other job are not this settlement's.
    const [earlier] = await db()
      .select({ id: employments.id })
      .from(employments)
      .where(eq(employments.continuedByEmploymentId, job));
    // A closed employment row is guarded: the invented state is written with the guard off.
    const connection = await t.client.pool.connect();
    try {
      await connection.query('begin');
      await connection.query('set local session_replication_role = replica');
      await connection.query(
        'update employments set continued_by_employment_id = null where id = $1',
        [earlier!.id],
      );
      await connection.query('commit');
    } finally {
      connection.release();
    }
    expect(await groupsOf()).toEqual([staff.id, team]);
    expect(await groupsOf(job)).toEqual([team]);
    expect(await groupsOf(earlier!.id)).toEqual([staff.id, team]);

    // Two groups that overlap altogether.
    await group('AAA-ALL');
    const ask = (lastWorkingDay: string) =>
      as(st, st.preparer, (s) =>
        payGroupForLeaving(s, {
          personId: lead,
          legalEntityId: st.team.fx.entityId,
          lastWorkingDay,
        }),
      );
    // AAA-ALL comes first by its code; the team's group paid August.
    expect(await ask('2026-09-18')).toBe(team);
    // Before any group's settings begin (the team's, from 1 January 2026), none would take them.
    expect(await ask('2025-12-18')).toBeNull();
  });
});

void AccessDeniedError;
void NotFoundError;
