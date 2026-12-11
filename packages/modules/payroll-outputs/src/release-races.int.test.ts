import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { sql } from '@solarhr/db/orm';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import type { ScopedSession } from '@solarhr/core';
import {
  addOneOffPeople,
  approveRun,
  cancelRun,
  createRun,
  getRun,
  getVariance,
  heldPayOf,
  lockRun,
  markReviewed,
  queueCompute,
  releasableHolds,
  runComputeSweep,
  runPeopleLocked,
  selectRelease,
  sendBackRun,
  sendForVerification,
  unselectRelease,
  verifyRun,
} from '@solarhr/module-payroll-run';
import {
  as,
  lockAugust,
  lockSeptember,
  pinClocks,
  seedPayrollOutputsForTest,
  startStory,
  type Story,
} from './testing';

/*
 * Payroll release races (the four gaps WP-37 left open, h1 to h4). On the payroll story (August and
 * September locked; Dev's August pay held and not yet released), with supplementary runs for August:
 *  1. two runs choosing the same held row at the same moment: one wins, the other is refused, and the
 *     database keeps one release per held row; a cancelled run gives its release back. The lock refuses
 *     a hold already released elsewhere, and the compute counts nothing for it.
 *  2. a release row inserted while another writer adds the same person: never a raw database error.
 *  3. a writer that read the run as a draft changing a release while the run is being locked: the
 *     lock and the writer exclude each other through the run row's lock.
 *  4. outputs show held pay as released only where the run paid it (a row the CHECK forbids, forced).
 * Every overlap is made, not hoped for: a participant is held at a known statement and the next one
 * starts only once the database shows it waiting on a lock (`pg_stat_activity`), or finished. Every
 * test asserts its invariant by querying the tables afterwards.
 */

const connectTo = (t: SeededTestDatabase) => t.client.pool.connect();
type PoolClient = Awaited<ReturnType<typeof connectTo>>;

const gate = await databaseTestGate();
const ROUNDS = Number(process.env.RELEASE_RACES_ROUNDS ?? 25);

const code = async (promise: PromiseLike<unknown>): Promise<string> => {
  try {
    await promise;
    return 'ok';
  } catch (error) {
    const e = error as { code?: string; message?: string };
    return e.code ?? e.message ?? String(error);
  }
};

interface Deferred {
  promise: Promise<void>;
  resolve(): void;
}
const deferred = (): Deferred => {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
};

describe.skipIf(!gate.available)('payroll release races (database)', { timeout: 180_000 }, () => {
  let t: SeededTestDatabase;
  let st: Story;
  let devHold = '';
  let augustRow = '';
  const pool = () => t.client.pool;
  const prep = <R>(work: (s: ScopedSession) => Promise<R>) => as(st, st.preparer, work);
  const dev = () => st.team.fx.persons.dev;
  const k = {
    async compute(runId: string) {
      await prep((s) => queueCompute(s, { runId }, { now: st.clock }));
      const swept = await runComputeSweep(t.client.db, { now: st.clock });
      if (swept.failed > 0) throw new Error(`compute failed (${swept.failed})`);
    },
    async approveThrough(runId: string) {
      await k.compute(runId);
      await prep((s) => sendForVerification(s, { runId }));
      await sendThrough(runId);
    },
    lock: (runId: string) => prep((s) => lockRun(s, { runId })),
    sendBack: (runId: string, comment: string) => prep((s) => sendBackRun(s, { runId, comment })),
  };
  let label = 0;
  const made: string[] = [];

  /**
   * A participant: its own transaction, as the preparer, with bounded waits (a real hang fails with
   * 55P03 or 57014 naming the statement). `pid` is its backend, known before its work starts.
   */
  function participant(work: (s: ScopedSession) => Promise<unknown>) {
    let pid = 0;
    const started = deferred();
    let settled = false;
    const done = code(
      prep(async (s) => {
        await s.tx.execute(sql`set local lock_timeout = '10s'`);
        await s.tx.execute(sql`set local statement_timeout = '20s'`);
        const { rows } = await s.tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`);
        pid = rows[0]!.pid;
        started.resolve();
        return work(s);
      }),
    ).finally(() => {
      settled = true;
      started.resolve();
    });
    return { done, started: started.promise, pid: () => pid, settled: () => settled };
  }

  /** Until the participant waits on a lock ('blocked') or has finished ('done'); 15 s at most. */
  async function blockedOrDone(p: ReturnType<typeof participant>): Promise<'blocked' | 'done'> {
    await p.started;
    const until = Date.now() + 15_000;
    for (;;) {
      if (p.settled()) return 'done';
      const { rows } = await pool().query<{ n: number }>(
        `select count(*)::int as n from pg_stat_activity where pid = $1 and wait_event_type = 'Lock'`,
        [p.pid()],
      );
      if (rows[0]!.n > 0) return 'blocked';
      if (Date.now() > until) throw new Error('The participant neither waited nor finished.');
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }

  /** A raw connection with its own transaction, bounded waits too. */
  async function raw(): Promise<PoolClient> {
    const c = await connectTo(t);
    await c.query('begin');
    await c.query(`set local lock_timeout = '10s'`);
    await c.query(`set local statement_timeout = '20s'`);
    return c;
  }
  const end = async (c: PoolClient, how: 'commit' | 'rollback') => {
    try {
      await c.query(how);
    } finally {
      c.release();
    }
  };

  async function supplementary(withDev: boolean): Promise<string> {
    const run = await prep((s) =>
      createRun(s, {
        payGroupId: st.team.payGroupId,
        kind: 'supplementary',
        month: '2026-08',
        label: `Release races ${++label}`,
        payDate: '2026-09-28',
      }),
    );
    made.push(run.id);
    if (withDev)
      expect(await prep((s) => addOneOffPeople(s, { runId: run.id, personIds: [dev()] }))).toBe(1);
    return run.id;
  }

  /** The live (not cancelled) runs whose rows release the August row. */
  const liveReleases = async () =>
    (
      await pool().query<{ run_id: string }>(
        `select p.run_id from payroll_run_people p join payroll_runs r on r.id = p.run_id
          where p.releases_row_id = $1 and r.status <> 'cancelled'`,
        [augustRow],
      )
    ).rows.map((r) => r.run_id);

  /**
   * Money is final only as the tables agree: every release a locked or paid run pays has its hold
   * released by that run, and every released hold is paid by a row of the run named on it.
   */
  const brokenReleases = async () =>
    (
      await pool().query<{ kind: string; id: string }>(
        `select 'paid_not_released' as kind, p.id
           from payroll_run_people p
           join payroll_runs r on r.id = p.run_id
           join payroll_run_people held on held.id = p.releases_row_id
           left join payroll_holds h on h.run_id = held.run_id and h.person_id = held.person_id
                 and h.status = 'released' and h.released_in_run_id = r.id
          where r.status in ('locked', 'paid') and p.state = 'included' and h.id is null
         union all
         select 'released_not_paid', h.id
           from payroll_holds h
           join payroll_run_people held on held.run_id = h.run_id and held.person_id = h.person_id
          where h.status = 'released'
            and not exists (select 1 from payroll_run_people p
                             where p.run_id = h.released_in_run_id and p.releases_row_id = held.id
                               and p.state = 'included')`,
      )
    ).rows;

  async function sendThrough(runId: string): Promise<void> {
    const variance = await as(st, st.verifier, (s) => getVariance(s, { runId }));
    const flagged = variance.people.filter((p) => p.flagged).map((p) => p.personId);
    if (flagged.length)
      await as(st, st.verifier, (s) => markReviewed(s, { runId, personIds: flagged }));
    await as(st, st.verifier, (s) => verifyRun(s, { runId }));
    await as(st, st.approver, (s) => approveRun(s, { runId }));
  }

  const statusOf = async (runId: string) =>
    (
      await pool().query<{ status: string }>(`select status from payroll_runs where id = $1`, [
        runId,
      ])
    ).rows[0]!.status;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedPayrollOutputsForTest(t);
    st = await startStory(t, { prefix: 'RRC' });
    await lockAugust(st);
    await lockSeptember(st);
    const holds = await prep((s) => releasableHolds(s, { payGroupId: st.team.payGroupId }));
    devHold = holds.find((h) => h.personId === dev())!.id;
    augustRow = (
      await pool().query<{ id: string }>(
        `select p.id from payroll_run_people p join payroll_holds h
          on h.run_id = p.run_id and h.person_id = p.person_id where h.id = $1`,
        [devHold],
      )
    ).rows[0]!.id;
    expect(devHold && augustRow).toBeTruthy();
  }, 900_000);

  afterEach(async () => {
    for (const runId of made.splice(0)) {
      const status = await statusOf(runId).catch(() => null);
      if (status === 'approved') await k.sendBack(runId, 'Cleanup after the test.').catch(() => 0);
      if (status && !['cancelled', 'locked', 'paid'].includes(status))
        await prep((s) => cancelRun(s, { runId })).catch(() => undefined);
    }
  });

  afterAll(async () => {
    pinClocks(null);
    await t?.drop();
  });

  it(`1: two runs choosing the same held pay at once: one release, ${ROUNDS} rounds`, async () => {
    const outcomes: Record<string, number> = {};
    for (let i = 0; i < ROUNDS; i += 1) {
      const a = await supplementary(true);
      const b = await supplementary(true);
      const [first, second] = i % 2 === 0 ? [a, b] : [b, a];
      // The first chooses and holds its transaction open; the second starts only then.
      const chosen = deferred();
      const hold = deferred();
      const one = participant(async (s) => {
        await selectRelease(s, { runId: first, holdId: devHold });
        chosen.resolve();
        await hold.promise;
      });
      await Promise.race([chosen.promise, one.done]);
      const two = participant((s) => selectRelease(s, { runId: second, holdId: devHold }));
      const state = await blockedOrDone(two);
      hold.resolve();
      expect(await one.done).toBe('ok');
      const result = await two.done;
      outcomes[`${state}:${result}`] = (outcomes[`${state}:${result}`] ?? 0) + 1;
      // The invariant, from the table: the held row is chosen by exactly one live run, the first.
      expect(await liveReleases()).toEqual([first]);
      expect(result).toBe('errors.payrollRun.holdAlreadyChosen');
      // The second really overlapped: it waited for the first.
      expect(state).toBe('blocked');

      // Cancelling gives the release back (audited), and the hold can be chosen again.
      await prep((s) => cancelRun(s, { runId: first }));
      await prep((s) => cancelRun(s, { runId: second }));
      expect(await liveReleases()).toEqual([]);
      const given = await pool().query<{ n: number }>(
        `select count(*)::int as n from audit_log where action = 'payroll.hold.release_given_back'
          and entity_id = $1 and before->>'inRunId' = $2`,
        [devHold, first],
      );
      expect(given.rows[0]!.n).toBe(1);
      const again = await prep((s) => releasableHolds(s, { payGroupId: st.team.payGroupId }));
      expect(again.some((h) => h.id === devHold)).toBe(true);
    }
    console.info(`[release-races] item 1 outcomes: ${JSON.stringify(outcomes)}`);
  }, 1_800_000);

  it(`2: a release row and the same person added at once: never a raw error, ${ROUNDS} rounds`, async () => {
    const outcomes: Record<string, number> = {};
    const [august] = (
      await pool().query<{ employment_id: string; legal_entity_id: string; org_id: string }>(
        `select employment_id, legal_entity_id, org_id from payroll_run_people where id = $1`,
        [augustRow],
      )
    ).rows;
    for (let i = 0; i < ROUNDS; i += 1) {
      // (a) The two services: adding Dev for one-off payments holds its transaction open, then the
      // release is chosen for Dev in the same run.
      const r = await supplementary(false);
      const added = deferred();
      const hold = deferred();
      const one = participant(async (s) => {
        await addOneOffPeople(s, { runId: r, personIds: [dev()] });
        added.resolve();
        await hold.promise;
      });
      await Promise.race([added.promise, one.done]);
      const two = participant((s) => selectRelease(s, { runId: r, holdId: devHold }));
      const state = await blockedOrDone(two);
      hold.resolve();
      expect(await one.done).toBe('ok');
      const result = await two.done;
      outcomes[`services:${state}:${result}`] = (outcomes[`services:${state}:${result}`] ?? 0) + 1;
      expect(state).toBe('blocked');
      expect(['ok', 'errors.payrollRun.peopleChanged']).toContain(result);
      const rows = await pool().query<{ releases_row_id: string | null }>(
        `select releases_row_id from payroll_run_people where run_id = $1 and person_id = $2`,
        [r, dev()],
      );
      expect(rows.rows).toEqual([{ releases_row_id: result === 'ok' ? augustRow : null }]);
      await prep((s) => cancelRun(s, { runId: r }));

      // (b) A writer that takes no run lock at all (replica role: no foreign-key lock either) inserts
      // Dev and holds its transaction; the release row meets the run's one-row-per-person key.
      const q = await supplementary(false);
      const other = await raw();
      let open = true;
      try {
        await other.query(`set local session_replication_role = replica`);
        await other.query(
          `insert into payroll_run_people (org_id, run_id, person_id, employment_id, legal_entity_id, state, mode)
           values ($1, $2, $3, $4, $5, 'included', 'one_off')`,
          [august!.org_id, q, dev(), august!.employment_id, august!.legal_entity_id],
        );
        const three = participant((s) => selectRelease(s, { runId: q, holdId: devHold }));
        expect(await blockedOrDone(three)).toBe('blocked');
        await end(other, 'commit');
        open = false;
        const forced = await three.done;
        outcomes[`writer:${forced}`] = (outcomes[`writer:${forced}`] ?? 0) + 1;
        expect(forced).toBe('errors.payrollRun.peopleChanged');
      } finally {
        if (open) await end(other, 'rollback').catch(() => undefined);
      }
      const forcedRows = await pool().query<{ releases_row_id: string | null }>(
        `select releases_row_id from payroll_run_people where run_id = $1 and person_id = $2`,
        [q, dev()],
      );
      expect(forcedRows.rows).toEqual([{ releases_row_id: null }]);
      await prep((s) => cancelRun(s, { runId: q }));
    }
    console.info(`[release-races] item 2 outcomes: ${JSON.stringify(outcomes)}`);
  }, 1_800_000);

  it(`3: a release added or taken off while the run is locked: lock and writer exclude each other, ${ROUNDS} rounds`, async () => {
    const outcomes: Record<string, number> = {};
    for (let i = 0; i < ROUNDS; i += 1) {
      const mode = i % 2 === 0 ? 'add' : 'remove';
      const a = await supplementary(true);
      if (mode === 'remove') await prep((s) => selectRelease(s, { runId: a, holdId: devHold }));
      await k.compute(a);
      // Dev's row is held by another transaction, so the writer stops at its write, after reading the
      // run as a draft.
      const open = new Set<PoolClient>();
      const close = async (c: PoolClient, how: 'commit' | 'rollback') => {
        open.delete(c);
        await end(c, how);
      };
      const rowLock = await raw();
      open.add(rowLock);
      let path: string;
      try {
        await rowLock.query(
          `select id from payroll_run_people where run_id = $1 and person_id = $2 for update`,
          [a, dev()],
        );
        const writer = participant((s) =>
          mode === 'add'
            ? selectRelease(s, { runId: a, holdId: devHold })
            : unselectRelease(s, { runId: a, personId: dev() }),
        );
        expect(await blockedOrDone(writer)).toBe('blocked');
        // The run is sent on meanwhile.
        const send = participant((s) => sendForVerification(s, { runId: a }));
        const sendState = await blockedOrDone(send);
        if (sendState === 'done') {
          // Nothing excluded the send: the run reaches approved while the writer still waits, and the
          // lock is held at its own run update (another transaction holds the run row) until the
          // writer has committed.
          path = `${mode}:send-not-excluded`;
          expect(await send.done).toBe('ok');
          await sendThrough(a);
          const c = await raw();
          open.add(c);
          await c.query(`select id from payroll_runs where id = $1 for update`, [a]);
          const lock = participant((s) => lockRun(s, { runId: a }));
          expect(await blockedOrDone(lock)).toBe('blocked');
          await close(rowLock, 'commit');
          await writer.done;
          await close(c, 'commit');
          await lock.done;
        } else {
          // The send waits for the writer's run lock; the writer then commits, the send sees the
          // change (the run is stale) and refuses; the run never reaches approved this way.
          path = `${mode}:send-waited`;
          await close(rowLock, 'commit');
          expect(await writer.done).toBe('ok');
          path += `:${await send.done}`;
          expect(await code(k.lock(a))).toBe('errors.payrollRun.notApproved');
        }
      } finally {
        for (const c of [...open]) await close(c, 'rollback').catch(() => undefined);
      }
      outcomes[path] = (outcomes[path] ?? 0) + 1;
      // The invariant, from the tables: every release a locked run pays was released by it, and
      // every released hold is paid by its run.
      expect(await brokenReleases()).toEqual([]);
      expect(await statusOf(a)).not.toBe('locked');
      await prep((s) => cancelRun(s, { runId: a }));
    }
    console.info(`[release-races] item 3 outcomes: ${JSON.stringify(outcomes)}`);
  }, 1_800_000);

  it('1: the lock refuses a hold already released elsewhere, and the compute counts nothing for it', async () => {
    const a = await supplementary(true);
    await prep((s) => selectRelease(s, { runId: a, holdId: devHold }));
    // The state the race used to leave: the same hold released by another run, here September (written directly).
    const september = { id: st.runs.sep! };
    const fix = await raw();
    try {
      await fix.query(`set local session_replication_role = replica`);
      await fix.query(
        `update payroll_holds set status = 'released', released_in_run_id = $2, released_at = now()
          where id = $1`,
        [devHold, september.id],
      );
      await end(fix, 'commit');
    } catch (error) {
      await end(fix, 'rollback').catch(() => undefined);
      throw error;
    }
    try {
      await k.approveThrough(a);
      const detail = await prep((s) => getRun(s, { runId: a }));
      expect(detail.totals?.releasedNet).toBe('0');
      expect(await code(k.lock(a))).toBe('errors.payrollRun.holdReleasedElsewhere');
      expect(await statusOf(a)).toBe('approved');
      const [hold] = (
        await pool().query<{ released_in_run_id: string }>(
          `select released_in_run_id from payroll_holds where id = $1`,
          [devHold],
        )
      ).rows;
      expect(hold!.released_in_run_id).toBe(september.id);
    } finally {
      const undo = await raw();
      await undo.query(`set local session_replication_role = replica`);
      await undo.query(
        `update payroll_holds set status = 'approved', released_in_run_id = null,
           released_at = null, released_by = null where id = $1`,
        [devHold],
      );
      await end(undo, 'commit');
    }
  });

  it('4: outputs show held pay as released only where the run paid it (a forced row)', async () => {
    const a = await supplementary(true);
    await prep((s) => selectRelease(s, { runId: a, holdId: devHold }));
    await k.approveThrough(a);
    await k.lock(a);
    const before = (await prep((s) => runPeopleLocked(s, { runId: a }))).find(
      (p) => p.personId === dev(),
    )!;
    expect(BigInt(before.releasedNet)).toBeGreaterThan(0n);
    expect(
      (await prep((s) => heldPayOf(s, { personId: dev() }))).find((h) => h.rowId === augustRow)
        ?.releasedInRunId,
    ).toBe(a);
    // The row the CHECK forbids: Dev's row in the locked run held while it carries the release.
    const devRowId = (
      await pool().query<{ id: string }>(
        `select id from payroll_run_people where run_id = $1 and person_id = $2`,
        [a, dev()],
      )
    ).rows[0]!.id;
    await pool().query(
      `alter table payroll_run_people drop constraint payroll_rp_release_included_ck`,
    );
    try {
      const c = await raw();
      await c.query(`set local session_replication_role = replica`);
      await c.query(
        `update payroll_run_people set state = 'held', reason = 'Forced for the output test.'
          where id = $1`,
        [devRowId],
      );
      await end(c, 'commit');
      const after = (await prep((s) => runPeopleLocked(s, { runId: a }))).find(
        (p) => p.personId === dev(),
      )!;
      expect(after).toMatchObject({ releasedNet: '0', paidHere: false, releasesRowId: null });
      expect(
        (await prep((s) => heldPayOf(s, { personId: dev() }))).find((h) => h.rowId === augustRow)
          ?.releasedInRunId,
      ).toBeNull();
    } finally {
      const c = await raw();
      await c.query(`set local session_replication_role = replica`);
      await c.query(
        `update payroll_run_people set state = 'included', reason = null where id = $1`,
        [devRowId],
      );
      await end(c, 'commit');
      await pool().query(
        `alter table payroll_run_people add constraint payroll_rp_release_included_ck
         check (releases_row_id is null or state = 'included')`,
      );
    }
  });
});
