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

/** One change to each thing the settlements guard holds fixed on a paid row. */
const PAID_ROW_CHANGES = [
  `input_enc = 'x'`,
  `result_enc = 'x'`,
  `result_status = 'blocked'`,
  `fingerprint = '{}'::jsonb`,
  'recoverable = not recoverable',
  'last_working_day = last_working_day + 1',
  `reason = 'termination'`,
  'notice_required_days = notice_required_days + 1',
  'notice_served_days = notice_served_days + 1',
  'fixed_term = not fixed_term',
  'approved_digest = null',
  'approved_by = gen_random_uuid()',
  'verified_by = gen_random_uuid()',
  'prepared_by = gen_random_uuid()',
  'paid_run_id = gen_random_uuid()',
  'paid_on = paid_on + 1',
  'on_hold = not on_hold',
  `status = 'draft'`,
  `status = 'approved'`,
  `status = 'cancelled'`,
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
   * says whether it got through. The starting state is written with triggers off; the change is not.
   */
  const attempt = async (change: string, recoverable: boolean): Promise<boolean> => {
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
        return true;
      } catch (error) {
        // Refused by the guard or a constraint of the table, nothing else.
        expect((error as { code?: string }).code, change).toMatch(/^23/);
        return false;
      } finally {
        await client.query('rollback');
      }
    } finally {
      client.release();
    }
  };
  const refusesEvery = async (changes: readonly string[]) => {
    const through: string[] = [];
    for (const recoverable of [false, true])
      for (const change of changes)
        if (await attempt(change, recoverable)) through.push(`${change} (${recoverable})`);
    expect(through).toEqual([]);
  };
  /** The one allowance: not yet recoverable, and a late line is added. */
  const ADD_LINE = `late_recovery_lines = coalesce(late_recovery_lines, '[]'::jsonb) || '["x"]'::jsonb`;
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
    await expect(as(st, st.preparer, (s) => recordLateRecovery(s, { id }))).rejects.toMatchObject({
      code: 'errors.settlements.notPaid',
    });
  });

  it('records it as due from the person once the settlement is paid, and takes the receipt', async () => {
    await as(st, st.verifier, (s) => verifySettlement(s, { id }));
    await as(st, st.approver, (s) => approveSettlement(s, { id }));
    // Paid by a payroll run (the run itself is the payout story's, tested there).
    await t.client.pool.query(
      `update settlements set status = 'paid', paid_on = '2026-09-20',
              paid_run_id = (select id from payroll_runs where org_id = $2 limit 1)
        where id = $1`,
      [id, t.orgId],
    );
    expect((await view()).can.recordLateRecovery).toBe(true);
    // Nothing the guard protects on a paid row can be changed by hand, from either starting flag.
    await refusesEvery(PAID_ROW_CHANGES);
    expect(await attempt(`recoverable = true, ${ADD_LINE}`, false)).toBe(true);
    // A line without the row being recoverable is not the allowance.
    expect(await attempt(ADD_LINE, false)).toBe(false);
    expect(await attempt(ADD_LINE, true)).toBe(true);
    await as(st, st.preparer, (s) => recordLateRecovery(s, { id }));
    expect(await view()).toMatchObject({
      recoverable: true,
      lateRecoveries: [],
      can: { recordRecovery: true, recordLateRecovery: false },
    });
    expect((await figures()).lateRecoveries).toMatchObject([{ recorded: true }]);
    await refusesEvery([
      ...PAID_ROW_CHANGES,
      `recoverable = false, ${ADD_LINE}`,
      `late_recovery_lines = '[]'::jsonb`,
      `late_recovery_lines = '["another"]'::jsonb`,
      'late_recovery_lines = null',
    ]);
    expect((await work()).late).toBeNull();
    await expect(as(st, st.preparer, (s) => recordLateRecovery(s, { id }))).rejects.toMatchObject({
      code: 'errors.settlements.nothingRecoverable',
    });
    await as(st, st.preparer, (s) =>
      recordRecovery(
        s,
        { id, receivedOn: '2026-09-20', reference: 'CASH-RCPT-7' },
        { now: at('2026-09-20') },
      ),
    );
    expect((await view()).recoveredOn).toBe('2026-09-20');
  });
});
