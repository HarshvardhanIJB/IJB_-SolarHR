import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, isNotNull, ne, sql } from '@solarhr/db/orm';
import { payrollRunPeople } from '@solarhr/db';
import { databaseTestGate } from '@solarhr/core/testing';
import { decide } from '@solarhr/module-payroll-outputs/testing';
import {
  addOneOffPeople,
  cancelRun,
  createRun,
  excludePerson,
  releasableHolds,
  requestHold,
  selectRelease,
} from '@solarhr/module-payroll-run';
import { startClaimsStory, type Kit } from './claims-kit';
import { as, pinAllClocks } from './testing';

/*
 * Review 8 of WP-37: a row that releases held pay is always paid in its run. On the claims story
 * (September and October locked and paid; Dev's August pay held and not yet released), in a
 * supplementary run for October:
 *  - the exact sequence that lost the money: a hold requested on Dev's row, then the release chosen
 *    onto that row, then the hold approved (the row held, the release with it, and the lock marked
 *    the August hold released): the release is refused while the hold is open;
 *  - the approval refuses a hold on a row that carries a release;
 *  - a race the writers cannot see (another transaction adds the release between the exclusion's
 *    read and its write) meets the database constraint and is refused with a message, never raw;
 *  - release against exclusion, and against a hold approved, started together many times: never a
 *    row that is not included and carries a release.
 */

const gate = await databaseTestGate();
const code = async (promise: PromiseLike<unknown>): Promise<string> => {
  try {
    await promise;
    return 'ok';
  } catch (error) {
    const e = error as { code?: string; message?: string };
    return e.code ?? e.message ?? String(error);
  }
};
const ROUNDS = Number(process.env.RELEASE_RACE_ROUNDS ?? 20);

describe.skipIf(!gate.available)(
  'a release is always paid in its run (database)',
  { timeout: 180_000 },
  () => {
    let k: Kit;
    let devHold = '';
    const db = () => k.t.client.db;
    const prep = <R>(work: Parameters<typeof as<R>>[2]) => as(k.st, k.st.preparer, work);
    const dev = () => k.person('dev');
    let label = 0;
    /** The runs a test made: cancelled after it, even when it fails (review 10: no leftovers). */
    const made: string[] = [];
    /**
     * A participant of a race: gives up on a lock after 10 s and on a statement after 20 s, so a real
     * hang fails naming the statement, never as a silent test timeout (review 10).
     */
    const bounded = <R>(work: Parameters<typeof as<R>>[2]) =>
      as(k.st, k.st.preparer, async (s) => {
        await s.tx.execute(sql`set local lock_timeout = '10s'`);
        await s.tx.execute(sql`set local statement_timeout = '20s'`);
        return work(s);
      });

    /** A fresh supplementary run for October with Dev added for one-off payments. */
    async function octoberRun(): Promise<string> {
      const run = await prep((s) =>
        createRun(s, {
          payGroupId: k.st.team.payGroupId,
          kind: 'supplementary',
          month: '2026-10',
          label: `Release rules ${++label}`,
          payDate: '2026-10-30',
        }),
      );
      expect(await prep((s) => addOneOffPeople(s, { runId: run.id, personIds: [dev()] }))).toBe(1);
      made.push(run.id);
      return run.id;
    }
    const devRow = async (runId: string) =>
      (
        await db()
          .select()
          .from(payrollRunPeople)
          .where(and(eq(payrollRunPeople.runId, runId), eq(payrollRunPeople.personId, dev())))
      )[0]!;
    /** Until a statement of this database waits on a row lock of `payroll_run_people` (15 s at most). */
    async function waitForRowLockWait(): Promise<void> {
      const until = Date.now() + 15_000;
      for (;;) {
        const { rows } = await k.t.client.pool.query<{ n: number }>(
          `select count(*)::int as n from pg_stat_activity
          where datname = current_database() and wait_event_type = 'Lock'
            and query ilike 'update "payroll_run_people"%'`,
        );
        if (rows[0]!.n > 0) return;
        if (Date.now() > until)
          throw new Error('The exclusion never waited on the row lock: the race was not set up.');
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
    /** No row anywhere carries a release without being paid in its run. */
    const neverUnpaidRelease = async () =>
      db()
        .select({ id: payrollRunPeople.id })
        .from(payrollRunPeople)
        .where(
          and(isNotNull(payrollRunPeople.releasesRowId), ne(payrollRunPeople.state, 'included')),
        );

    beforeAll(async () => {
      k = await startClaimsStory('FNH');
      k.setClock('2026-10-28');
      const holds = await prep((s) => releasableHolds(s, { payGroupId: k.st.team.payGroupId }));
      devHold = holds.find((h) => h.personId === dev())!.id;
      expect(devHold).toBeTruthy();
    }, 900_000);

    afterEach(async () => {
      for (const runId of made.splice(0)) {
        const [run] = (
          await k.t.client.pool.query<{ status: string }>(
            `select status from payroll_runs where id = $1`,
            [runId],
          )
        ).rows;
        if (run?.status === 'approved')
          await k.sendBack(runId, 'Cleanup after the test.').catch(() => undefined);
        if (run && run.status !== 'cancelled')
          await prep((s) => cancelRun(s, { runId })).catch(() => undefined);
      }
    });

    afterAll(async () => {
      pinAllClocks(null);
      await k?.t.drop();
    });

    it('refuses the release while the person has a hold in the run (the sequence that lost the money)', async () => {
      const runId = await octoberRun();
      const hold = await prep((s) =>
        requestHold(s, { runId, personId: dev(), reason: 'Checking the bank details.' }),
      );
      // Before review 8 this passed, the approval then held the row and the lock released August.
      expect(await code(prep((s) => selectRelease(s, { runId, holdId: devHold })))).toBe(
        'errors.payrollRun.releaseHoldOpen',
      );
      await decide(k.st, k.st.approver, 'payroll.hold', hold.id);
      expect(await devRow(runId)).toMatchObject({ state: 'held', releasesRowId: null });
      expect(await code(prep((s) => selectRelease(s, { runId, holdId: devHold })))).toBe(
        'errors.payrollRun.releaseHoldOpen',
      );
      await prep((s) => cancelRun(s, { runId }));
    });

    it('refuses to approve a hold on a row that carries a release', async () => {
      const runId = await octoberRun();
      const hold = await prep((s) =>
        requestHold(s, { runId, personId: dev(), reason: 'Checking the bank details.' }),
      );
      // A release that arrived on the row anyway (written directly, as a racing writer could).
      const august = (
        await db()
          .select()
          .from(payrollRunPeople)
          .where(
            eq(
              payrollRunPeople.id,
              (
                await k.t.client.pool.query<{ id: string }>(
                  `select p.id from payroll_run_people p join payroll_holds h
           on h.run_id = p.run_id and h.person_id = p.person_id where h.id = $1`,
                  [devHold],
                )
              ).rows[0]!.id,
            ),
          )
      )[0]!;
      await k.t.client.pool.query(
        `update payroll_run_people set releases_row_id = $2 where id = $1`,
        [(await devRow(runId)).id, august.id],
      );
      expect(await code(decide(k.st, k.st.approver, 'payroll.hold', hold.id))).toMatch(
        /holdOnRelease/,
      );
      expect(await devRow(runId)).toMatchObject({ state: 'included', releasesRowId: august.id });
      // The refused decision rolled back: the hold and its approval request still wait (review 9).
      const pending = await k.t.client.pool.query<{ hold: string; request: string }>(
        `select h.status as hold, r.status as request from payroll_holds h
         join approval_requests r on r.entity_id = h.id and r.entity_type = 'payroll.hold'
        where h.id = $1`,
        [hold.id],
      );
      expect(pending.rows).toEqual([{ hold: 'pending', request: 'pending' }]);
      await k.t.client.pool.query(
        `update payroll_run_people set releases_row_id = null where id = $1`,
        [(await devRow(runId)).id],
      );
      await prep((s) => cancelRun(s, { runId }));
    });

    it('turns the database constraint, met by a race, into a refusal with a message', async () => {
      const runId = await octoberRun();
      const row = await devRow(runId);
      const august = (
        await k.t.client.pool.query<{ id: string }>(
          `select p.id from payroll_run_people p join payroll_holds h
           on h.run_id = p.run_id and h.person_id = p.person_id where h.id = $1`,
          [devHold],
        )
      ).rows[0]!.id;
      // Another transaction adds the release and holds the row until the exclusion has read it.
      const other = await k.t.client.pool.connect();
      let open = true;
      try {
        await other.query('begin');
        await other.query(`set local lock_timeout = '10s'`);
        await other.query(`update payroll_run_people set releases_row_id = $2 where id = $1`, [
          row.id,
          august,
        ]);
        const excluding = code(
          prep((s) =>
            excludePerson(s, { runId, personId: dev(), reason: 'Left out (race test).' }),
          ),
        );
        // Commit only once the exclusion's write is really waiting on this row lock (review 9): a
        // fixed pause let a loaded machine commit first, and the test then saw the plain refusal.
        await waitForRowLockWait();
        await other.query('commit');
        open = false;
        // The exclusion read the row before the release committed; its write met the constraint.
        expect(await excluding).toBe('errors.payrollRun.releaseChanged');
      } finally {
        if (open) await other.query('rollback').catch(() => undefined);
        other.release();
      }
      expect(await devRow(runId)).toMatchObject({ state: 'included', releasesRowId: august });
      await k.t.client.pool.query(
        `update payroll_run_people set releases_row_id = null where id = $1`,
        [row.id],
      );
      await prep((s) => cancelRun(s, { runId }));
    });

    it('locks only when every row that releases held pay is paid in the run (the lock defends itself)', async () => {
      // A row the database would refuse, made in this throwaway database with the constraint off: Dev's
      // one-off row left out while it carries the August release, before the run is computed.
      const runId = await octoberRun();
      // Someone else is in it too: a run with nobody left in it is refused before this.
      await prep((s) => addOneOffPeople(s, { runId, personIds: [k.person('bala')] }));
      const august = (
        await k.t.client.pool.query<{ id: string }>(
          `select p.id from payroll_run_people p join payroll_holds h
           on h.run_id = p.run_id and h.person_id = p.person_id where h.id = $1`,
          [devHold],
        )
      ).rows[0]!.id;
      const row = await devRow(runId);
      await k.t.client.pool.query(
        `alter table payroll_run_people drop constraint payroll_rp_release_included_ck`,
      );
      try {
        await k.t.client.pool.query(
          `update payroll_run_people set state = 'excluded', reason = 'Left out (lock test).',
           releases_row_id = $2 where id = $1`,
          [row.id, august],
        );
        await k.approveThrough(runId);
        expect(await code(k.lock(runId))).toBe('errors.payrollRun.releaseNotPaid');
        // The August hold is still waiting to be paid.
        const holds = await prep((s) => releasableHolds(s, { payGroupId: k.st.team.payGroupId }));
        expect(holds.some((h) => h.id === devHold)).toBe(false); // chosen by this run, not released
        const [status] = (
          await k.t.client.pool.query<{ status: string }>(
            `select status from payroll_holds where id = $1`,
            [devHold],
          )
        ).rows;
        expect(status!.status).toBe('approved');
        await k.sendBack(runId, 'Lock test done.');
      } finally {
        await k.t.client.pool.query(
          `update payroll_run_people set state = 'included', reason = null, releases_row_id = null
          where id = $1`,
          [row.id],
        );
        await k.t.client.pool.query(
          `alter table payroll_run_people add constraint payroll_rp_release_included_ck
           check (releases_row_id is null or state = 'included')`,
        );
      }
      await prep((s) => cancelRun(s, { runId }));
    });

    it(`never leaves a release on a row that is not paid, under ${ROUNDS} races of each kind`, async () => {
      const clean = new Set([
        'ok',
        'errors.payrollRun.releaseNotExcluded',
        'errors.payrollRun.releaseNotIncluded',
        'errors.payrollRun.releaseHoldOpen',
        'errors.payrollRun.releaseNotHeld',
        'errors.payrollRun.holdOnRelease',
        'errors.payrollRun.releaseChanged',
      ]);
      const seen: Record<string, number> = {};
      const note = (c: string) => {
        seen[c] = (seen[c] ?? 0) + 1;
        expect(clean.has(c), `not a clean outcome: ${c}`).toBe(true);
      };
      for (let i = 0; i < ROUNDS; i += 1) {
        // Release against exclusion.
        const a = await octoberRun();
        const [r1, r2] = await Promise.all([
          code(bounded((s) => selectRelease(s, { runId: a, holdId: devHold }))),
          code(
            bounded((s) =>
              excludePerson(s, { runId: a, personId: dev(), reason: 'Race exclusion.' }),
            ),
          ),
        ]);
        note(r1);
        note(r2);
        expect(await neverUnpaidRelease()).toEqual([]);
        await prep((s) => cancelRun(s, { runId: a }));
        // Release against a hold requested and approved.
        const b = await octoberRun();
        const [r3, r4] = await Promise.all([
          code(bounded((s) => selectRelease(s, { runId: b, holdId: devHold }))),
          code(
            (async () => {
              const hold = await prep((s) =>
                requestHold(s, { runId: b, personId: dev(), reason: 'Race hold for the test.' }),
              );
              await decide(k.st, k.st.approver, 'payroll.hold', hold.id);
            })(),
          ),
        ]);
        note(r3);
        note(r4);
        expect(await neverUnpaidRelease()).toEqual([]);
        await prep((s) => cancelRun(s, { runId: b }));
      }
      console.info(`[release-rules] outcomes over ${ROUNDS} rounds: ${JSON.stringify(seen)}`);
    }, 1_800_000);
  },
);
