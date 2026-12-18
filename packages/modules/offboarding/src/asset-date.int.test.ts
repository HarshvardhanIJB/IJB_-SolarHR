import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from '@solarhr/db/orm';
import { assetClearances, exitCases } from '@solarhr/db';
import { loadActor, withScope, type Actor, type ScopedSession } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import { cancelClearance, issueHandover, openClearance } from '@solarhr/module-assets';
import { demoAssetId, seedAssetsForTest } from '@solarhr/module-assets/testing';
import { seedSettlementsForTest } from '@solarhr/module-settlements/testing';
import { decideExit, openExitAssetClearance, raiseExit } from './index';
import { addDays } from './pure/dates';
import { seedOffboardingForTest } from './testing';

/*
 * The asset clearance of an exit opened late, when the person has already been rehired: it is dated
 * the exit's own last working day, not today, which lies inside the second employment and would hand
 * any recovery to that employment's settlement. Invented people.
 */

const gate = await databaseTestGate();
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

describe.skipIf(!gate.available)('the asset clearance of an exit (database)', () => {
  let t: SeededTestDatabase;
  let store: TestObjectStore;
  let hrAdmin: Actor;
  let hrExec: Actor;
  const person = () => t.id('person:POS-0005');
  const as = <R>(actor: Actor, work: (s: ScopedSession) => Promise<R>) =>
    withScope(t.client.db, actor, work);
  /** Writes with the guards off, for a past the services cannot make in one test. */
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

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    store = await createTestObjectStore();
    await seedSettlementsForTest(t);
    await seedAssetsForTest(t);
    await seedOffboardingForTest(t);
    hrAdmin = await t.actor('hradmin');
    hrExec = await t.actor('hrexec');
    await as(hrAdmin, (s) =>
      issueHandover(
        s,
        { personId: person(), items: [{ typeId: demoAssetId('type:HELMET'), quantity: 1 }] },
        { store: store.store },
      ),
    );
  }, 900_000);
  afterAll(async () => {
    await store?.cleanup();
    await t?.drop();
  });

  it('is dated the exit’s last working day, though the person has since been rehired', async () => {
    const { id } = await as(hrExec, (s) =>
      raiseExit(s, {
        personId: person(),
        reason: 'end_of_contract',
        noticeStart: today,
        lastDay: addDays(today, 120),
        release: 'none',
      }),
    );
    const [raised] = await t.client.db.select().from(exitCases).where(eq(exitCases.id, id));
    const { rows } = await t.client.pool.query<{ id: string }>(
      `select approver_id as id from approval_assignments
        where request_id = $1 and status = 'pending' limit 1`,
      [raised!.approvalRequestId],
    );
    const approver = await loadActor(t.client.db, { orgId: t.orgId, userId: rows[0]!.id });
    await as(approver, (s) => decideExit(s, { caseId: id, action: 'approve' }));
    // Time passes: they left ten days ago and came back five days ago.
    const left = addDays(today, -10);
    await rewrite(`update exit_cases set approved_last_day = $2 where id = $1`, [id, left]);
    await rewrite(`update employments set end_date = $2 where id = $1`, [
      raised!.employmentId,
      left,
    ]);
    // An approved exit writes its last day on the employment's details too.
    await rewrite(`update employment_details set exit_date = $2 where employment_id = $1`, [
      raised!.employmentId,
      left,
    ]);
    await rewrite(
      `insert into employments (org_id, person_id, position_id, start_date, source)
       select org_id, person_id, position_id, $2, 'test-rehire' from employments where id = $1`,
      [raised!.employmentId, addDays(today, -5)],
    );
    await as(hrAdmin, (s) => openExitAssetClearance(s, id));
    const [clearance] = await t.client.db
      .select()
      .from(assetClearances)
      .where(eq(assetClearances.personId, person()));
    expect(clearance!.clearanceDate).toBe(left);

    // The same from the assets screens, which name no date: what is held was issued before that exit.
    await rewrite(`update asset_holdings set issued_on = $2 where person_id = $1`, [
      person(),
      addDays(today, -40),
    ]);
    const openedOn = async () => {
      const opened = await as(hrAdmin, (s) => openClearance(s, { personId: person() }));
      const [row] = await t.client.db
        .select()
        .from(assetClearances)
        .where(eq(assetClearances.id, opened.id));
      await as(hrAdmin, (s) => cancelClearance(s, opened.id));
      return row!.clearanceDate;
    };
    await as(hrAdmin, (s) => cancelClearance(s, clearance!.id));
    expect(await openedOn()).toBe(left);
    // Issued since the rehire: no earlier exit is being cleared, so today.
    await rewrite(`update asset_holdings set issued_on = $2 where person_id = $1`, [
      person(),
      today,
    ]);
    expect(await openedOn()).toBe(today);
  });
});
