import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  approveRequest,
  loadActor,
  withScope,
  type Actor,
  type ScopedSession,
} from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import {
  clearanceView,
  issueHandover,
  openClearance,
  setClearanceLine,
  submitClearance,
} from '@solarhr/module-assets';
import { demoAssetId, seedAssetsForTest } from '@solarhr/module-assets/testing';
import {
  approveSettlement,
  getSettlement,
  getSettlementFigures,
  recordLateRecovery,
  recordRecovery,
  registerSettlementGate,
  sendForVerification,
  settlementWork,
  startSettlement,
  verifySettlement,
} from './index';
import {
  as,
  at,
  lockAugust,
  pinAllClocks,
  seedSettlementsForTest,
  startStory,
  type Story,
} from './testing';

/*
 * An asset recovery approved after a settlement left its draft (WP-54 review): no money moves by
 * itself; the settlement says the recovery is not in it, payroll has a need, and once it is paid
 * the amount is recorded as due from the person and received the usual way. Invented people.
 */

const gate = await databaseTestGate();

const FIGURES = 'The figures of a settlement change only in draft';
const APPROVED = 'An approved settlement cannot be changed';
const PAID = 'A paid settlement cannot be changed';
const LINES = 'Late recoveries are only added to a paid settlement';
const moves = (to: string) => `A settlement cannot move from paid to ${to}`;

/** A change and the words the guard refuses it with. */
type Change = readonly [change: string, refusal: string];

/** One change to each thing the settlements guard holds fixed on a paid row, with valid values. */
const paidRowChanges = (other: { user: string; run: string }): Change[] => [
  [`input_enc = 'x'`, FIGURES],
  [`result_enc = 'x'`, FIGURES],
  [`result_status = 'blocked'`, FIGURES],
  [`fingerprint = '{}'::jsonb`, FIGURES],
  ['recoverable = not recoverable', FIGURES],
  ['last_working_day = last_working_day + 1', FIGURES],
  [`reason = 'termination'`, FIGURES],
  ['notice_required_days = notice_required_days + 1', FIGURES],
  ['notice_served_days = notice_served_days + 1', FIGURES],
  ['fixed_term = not fixed_term', FIGURES],
  [`approved_digest = 'another'`, APPROVED],
  [`approved_by = '${other.user}'`, APPROVED],
  [`verified_by = '${other.user}'`, APPROVED],
  [`prepared_by = '${other.user}'`, APPROVED],
  [`paid_run_id = '${other.run}'`, PAID],
  ['paid_on = paid_on + 1', PAID],
  ['on_hold = not on_hold', PAID],
  [`status = 'draft'`, moves('draft')],
  [`status = 'approved'`, moves('approved')],
  [`status = 'cancelled'`, moves('cancelled')],
];

describe.skipIf(!gate.available)('a recovery approved too late (database)', () => {
  let t: SeededTestDatabase;
  let store: TestObjectStore;
  let st: Story;
  let hr: Actor;
  let id = '';
  const direct = <R>(actor: Actor, work: (s: ScopedSession) => Promise<R>) =>
    withScope(t.client.db, actor, work);
  /**
   * Runs one change on the paid row from a chosen starting flag, in a rolled-back transaction, and
   * gives back the refusal (null when it got through). The starting state is written with triggers
   * off; the change is not.
   */
  const attempt = async (change: string, recoverable: boolean) => {
    const client = await t.client.pool.connect();
    try {
      await client.query('begin');
      await client.query(`set local session_replication_role = replica`);
      await client.query(`update settlements set recoverable = $2 where id = $1`, [
        id,
        recoverable,
      ]);
      await client.query(`set local session_replication_role = origin`);
      try {
        await client.query(`update settlements set ${change} where id = $1`, [id]);
        return null;
      } catch (error) {
        const { code, message } = error as { code?: string; message: string };
        return { code, message };
      } finally {
        await client.query('rollback');
      }
    } finally {
      client.release();
    }
  };
  /** Each change refused by the guard itself, from either starting flag. */
  const refusesEvery = async (changes: readonly Change[]) => {
    for (const recoverable of [false, true])
      for (const [change, words] of changes)
        expect(await attempt(change, recoverable), `${change} (${recoverable})`).toEqual({
          code: '23514',
          message: words,
        });
  };
  const LINE = `'[{"lineId":"a","amountEnc":"b","approvedAt":"c"}]'::jsonb`;
  /** The one allowance: not yet recoverable, and a whole line is added at the end. */
  const ADD_LINE = `late_recovery_lines = coalesce(late_recovery_lines, '[]'::jsonb) || ${LINE}`;
  /** Writes with the guards off, for a state the services never make. */
  const rewrite = async (text: string, values: unknown[]) => {
    const client = await t.client.pool.connect();
    try {
      await client.query('begin');
      await client.query(`set local session_replication_role = replica`);
      await client.query(text, values);
      await client.query('commit');
    } finally {
      client.release();
    }
  };
  const view = () => as(st, st.preparer, (s) => getSettlement(s, { id }));
  const figures = () =>
    as(st, st.preparer, (s) => getSettlementFigures(s, { id, reason: 'Checking the late line' }));
  const work = () => as(st, st.preparer, (s) => settlementWork(s));

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    store = await createTestObjectStore();
    await seedSettlementsForTest(t);
    await seedAssetsForTest(t);
    st = await startStory(t, { prefix: 'FAL' });
    await lockAugust(st);
    const personId = st.team.fx.persons.chetan;
    hr = await t.actor('hradmin');
    await direct(hr, (s) =>
      issueHandover(
        s,
        { personId, items: [{ typeId: demoAssetId('type:HELMET'), quantity: 1 }] },
        { store: store.store },
      ),
    );
    pinAllClocks(at('2026-09-20'));
    id = (
      await as(st, st.preparer, (s) =>
        startSettlement(
          s,
          {
            personId,
            lastWorkingDay: '2026-09-18',
            reason: 'resignation',
            noticeServedDays: 30,
            noticeRequiredDays: 60,
          },
          { now: at('2026-09-20') },
        ),
      )
    ).id;
    await as(st, st.preparer, (s) => sendForVerification(s, { id }));
    // Only now is the asset clearance settled.
    const { id: clearanceId } = await direct(hr, (s) =>
      openClearance(s, { personId, clearanceDate: '2026-09-18' }),
    );
    const open = await direct(hr, (s) => clearanceView(s, personId));
    const line = open.clearance!.lines.find((l) => l.description.includes('helmet'))!;
    await direct(hr, (s) => setClearanceLine(s, { lineId: line.id, outcome: 'not_returned' }));
    const { approvalRequestId } = await direct(hr, (s) => submitClearance(s, clearanceId));
    const { rows } = await t.client.pool.query<{ id: string }>(
      `select approver_id as id from approval_assignments
        where request_id = $1 and status = 'pending' limit 1`,
      [approvalRequestId],
    );
    const approver = await loadActor(t.client.db, { orgId: t.orgId, userId: rows[0]!.id });
    await direct(approver, (s) => approveRequest(s, approvalRequestId));
  }, 900_000);

  afterAll(async () => {
    pinAllClocks(null);
    await store?.cleanup();
    await t?.drop();
  });

  it('says so while the settlement waits, shows the amount only with the figures, and gives payroll a need', async () => {
    const waiting = await view();
    expect(waiting.status).toBe('verifying');
    expect(waiting.lateRecoveries).toHaveLength(1);
    expect(waiting.can.recordLateRecovery).toBe(false);
    expect(JSON.stringify(waiting.lateRecoveries)).not.toContain('65000');
    expect((await figures()).lateRecoveries).toMatchObject([{ amount: '65000', recorded: false }]);
    expect((await work()).late).toMatchObject({ count: 1 });
    // A clearance dated before this employment began belongs to an earlier one (a rehire): it was
    // settled then and is never asked for again.
    const dated = `update asset_clearances set clearance_date = $2 where org_id = $1`;
    await rewrite(dated, [t.orgId, '2001-01-01']);
    expect((await view()).lateRecoveries).toEqual([]);
    expect((await figures()).lateRecoveries).toEqual([]);
    expect((await work()).late).toBeNull();
    await rewrite(dated, [t.orgId, '2026-09-18']);
    // Rehired later: a clearance of that second employment is not this settlement's, while one
    // dated after the last day and before they came back still is.
    await rewrite(
      `update employments set end_date = coalesce(end_date, '2026-09-18')
        where id = (select employment_id from settlements where id = $1)`,
      [id],
    );
    await rewrite(
      `insert into employments (org_id, person_id, position_id, start_date, source)
       select org_id, person_id, position_id, '2026-10-01', 'test-rehire' from employments
        where id = (select employment_id from settlements where id = $1)`,
      [id],
    );
    await rewrite(dated, [t.orgId, '2026-10-05']);
    expect((await view()).lateRecoveries).toEqual([]);
    expect((await work()).late).toBeNull();
    await rewrite(dated, [t.orgId, '2026-09-25']);
    expect((await view()).lateRecoveries).toHaveLength(1);
    await rewrite(`delete from employments where org_id = $1 and source = 'test-rehire'`, [
      t.orgId,
    ]);
    await rewrite(dated, [t.orgId, '2026-09-18']);
    await expect(as(st, st.preparer, (s) => recordLateRecovery(s, { id }))).rejects.toMatchObject({
      code: 'errors.settlements.notPaid',
    });
  });

  it('records it as due from the person once the settlement is paid, and takes the receipt', async () => {
    await as(st, st.verifier, (s) => verifySettlement(s, { id }));
    await as(st, st.approver, (s) => approveSettlement(s, { id }));
    // Something is taken back after approval (a clearance item re-opened): the gate is not asked
    // again at payment; what turns up late is recorded on the paid settlement, as below.
    const shut = registerSettlementGate('test.reopened', async () => [
      { code: 'CLEARANCE_PENDING', href: null },
    ]);
    expect(await view()).toMatchObject({ status: 'approved', blocks: [] });
    // Paid by a payroll run (the run itself is the payout story's, tested there).
    await t.client.pool.query(
      `update settlements set status = 'paid', paid_on = '2026-09-20',
              paid_run_id = (select id from payroll_runs where org_id = $2 limit 1)
        where id = $1`,
      [id, t.orgId],
    );
    shut();
    expect((await view()).can.recordLateRecovery).toBe(true);
    const { rows: runs } = await t.client.pool.query<{ id: string }>(
      `insert into payroll_runs (org_id, pay_group_id, legal_entity_id, period_from, period_to, pay_date, status)
       select org_id, pay_group_id, legal_entity_id, '2031-01-01', '2031-01-31', '2031-01-31', 'draft'
         from payroll_runs where org_id = $1 limit 1
       returning id`,
      [t.orgId],
    );
    const changes = paidRowChanges({ user: t.userId('interviewer'), run: runs[0]!.id });
    await refusesEvery(changes);
    expect(await attempt(`recoverable = true, ${ADD_LINE}`, false)).toBeNull();
    // A line without the row being recoverable is not the allowance.
    expect(await attempt(ADD_LINE, false)).toMatchObject({ message: LINES });

    // What the figures left to recover is received first.
    const before = await figures();
    const base = BigInt(before.amountDue);
    expect(base).toBeGreaterThan(0n);
    const receive = (reference: string) =>
      as(st, st.preparer, (s) =>
        recordRecovery(s, { id, receivedOn: '2026-09-20', reference }, { now: at('2026-09-20') }),
      );
    await receive('CASH-RCPT-6');
    expect((await view()).can.recordRecovery).toBe(false);

    // Only a clearance approved through approvals, and not by whoever records it.
    const record = () => as(st, st.preparer, (s) => recordLateRecovery(s, { id }));
    const request = `update approval_requests set status = $2
                      where org_id = $1 and entity_type = 'assets.recovery'`;
    await rewrite(request, [t.orgId, 'withdrawn']);
    await expect(record()).rejects.toMatchObject({ code: 'errors.settlements.notEngineApproved' });
    await rewrite(request, [t.orgId, 'approved']);
    const { rows: decided } = await t.client.pool.query<{ by: string }>(
      `select decided_by as by from asset_clearances where org_id = $1`,
      [t.orgId],
    );
    const approvedBy = `update asset_clearances set decided_by = $2 where org_id = $1`;
    await rewrite(approvedBy, [t.orgId, st.preparer.userId]);
    await expect(record()).rejects.toMatchObject({
      code: 'errors.settlements.ownRecoveryApproval',
    });
    await rewrite(approvedBy, [t.orgId, decided[0]!.by]);

    await record();
    // The audit keeps the line and its sealed amount, never a plain one.
    const { rows: audited } = await t.client.pool.query<{ metadata: unknown }>(
      `select metadata from audit_log
        where org_id = $1 and action = 'settlements.settlement.late_recovery'`,
      [t.orgId],
    );
    expect(audited.map((r) => r.metadata)).toEqual([
      { lines: [{ lineId: expect.any(String), amountEnc: expect.any(String) }] },
    ]);
    // The receipt stands, and only the late line is now due.
    expect(await view()).toMatchObject({
      recoverable: true,
      recoveredOn: '2026-09-20',
      recoveryReference: 'CASH-RCPT-6',
      lateRecoveries: [],
      can: { recordRecovery: true, recordLateRecovery: false },
    });
    expect(await figures()).toMatchObject({
      amountDue: '65000',
      receipts: [{ reference: 'CASH-RCPT-6', amount: String(base) }],
      lateRecoveries: [{ amount: '65000', recorded: true }],
    });
    // The amount recorded is kept, whatever the register says afterwards.
    await rewrite(
      `update asset_clearance_lines set final_paise = 1, adjust_reason = 'Changed later' where org_id = $1`,
      [t.orgId],
    );
    expect(await figures()).toMatchObject({ amountDue: '65000' });

    await refusesEvery([
      ...changes,
      [`recoverable = false, ${ADD_LINE}`, LINES],
      [`late_recovery_lines = '[]'::jsonb`, LINES],
      [`late_recovery_lines = ${LINE}`, LINES],
      [`late_recovery_lines = ${LINE} || late_recovery_lines`, LINES],
      ['late_recovery_lines = null', LINES],
      [`late_recovery_lines = late_recovery_lines || '[{"lineId":"a"}]'::jsonb`, LINES],
      // A line already there cannot be added again.
      ['late_recovery_lines = late_recovery_lines || late_recovery_lines', LINES],
    ]);
    expect((await work()).late).toBeNull();
    await expect(record()).rejects.toMatchObject({
      code: 'errors.settlements.nothingRecoverable',
    });
    await receive('CASH-RCPT-7');
    expect((await figures()).receipts.map((r) => r.amount)).toEqual([String(base), '65000']);
    expect((await figures()).amountDue).toBe('0');
    await expect(receive('CASH-RCPT-8')).rejects.toMatchObject({
      code: 'errors.settlements.alreadyRecovered',
    });
  });
});
