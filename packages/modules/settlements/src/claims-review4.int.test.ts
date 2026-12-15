import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, asc, eq, isNotNull, isNull, like, sql } from '@solarhr/db/orm';
import { auditLog, bonusRunPeople, settlements } from '@solarhr/db';
import { systemActor, withScope } from '@solarhr/core';
import { databaseTestGate } from '@solarhr/core/testing';
import type * as Payroll from '@solarhr/payroll';
import {
  excludePerson,
  getRun,
  includePerson,
  lockRun,
  runChecks,
} from '@solarhr/module-payroll-run';
import { releaseRunClaims } from './claims';
import { startClaimsStory, type Kit, type TeamKey } from './claims-kit';
import {
  addRecovery,
  approveBonusRun,
  getBonusRun,
  recomputeSettlement,
  reopenSettlement,
} from './index';
import { as, pinAllClocks } from './testing';

/*
 * Review 4 of WP-37, on one invented story (the claims kit: September and October 2026 paid, the
 * 2026 bonus run approved and paid in January 2027):
 *  F1 reading a draft run (its page, its checks, the staleness fingerprint) takes no claim, writes
 *     no bonus row and holds no row lock; only a compute takes claims;
 *  F2 locking the pay month's run races a settlement's recompute and reopen with no deadlock;
 *  F3 "Not yet paid" shows only actions the code accepts: a former employee (WP-39: waits for the
 *     pay month's lock), someone excluded;
 *  F4 a settlement whose compute fails, or whose result is not ok, gives up the claims it took;
 *  F5 every claim taken, released and paid is audited (who, why; no amount);
 *  and the database refuses a claim by someone else's settlement or run row, or an insert that is
 *  already claimed or paid.
 */

// F4: the engine's "blocked" result, without inventing a broken policy: the real result, its
// status forced when the flag is set.
const engine = vi.hoisted(() => ({ blocked: false }));
vi.mock('@solarhr/payroll', async (importOriginal) => {
  const real = await importOriginal<typeof Payroll>();
  return {
    ...real,
    computeSettlement: (...args: Parameters<typeof real.computeSettlement>) => {
      const result = real.computeSettlement(...args);
      return engine.blocked ? { ...result, status: 'blocked' as const } : result;
    },
  };
});

class Rollback extends Error {}

const gate = await databaseTestGate();
/*
 * F2's rounds and its own time limit (review 10), from measurements: see docs/handoffs/WP-37.md.
 * CLAIMS_F2_ROUNDS overrides the recompute rounds for a longer local soak.
 */
const F2_RECOMPUTE_ROUNDS = Number(process.env.CLAIMS_F2_ROUNDS ?? 15);
const F2_REOPEN_ROUNDS = 8;
const F2_LIMIT_MS = 180_000;
const refusal = async (promise: PromiseLike<unknown>) => {
  try {
    await promise;
    return 'NOT REFUSED';
  } catch (error) {
    const e = error as {
      code?: string;
      message: string;
      cause?: { message?: string; code?: string };
    };
    return `${e.code ?? ''} ${e.cause?.code ?? ''} ${e.message} ${e.cause?.message ?? ''}`;
  }
};
const json = (v: unknown) =>
  JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x));
const AUDIT_KEYS = ['bonusRunId', 'from', 'paidRunId', 'personId', 'to', 'why'];

describe.skipIf(!gate.available)('bonus claims, review 4 (database)', { timeout: 180_000 }, () => {
  let k: Kit;
  let jan = '';
  const opened: Partial<Record<TeamKey, string>> = {};
  const db = () => k.t.client.db;
  const unpaidOf = async (key: TeamKey) =>
    (await as(k.st, k.st.preparer, (s) => getBonusRun(s, { runId: k.bonusRunId }))).unpaid.find(
      (u) => u.personId === k.person(key),
    );
  const bonusRows = async () =>
    json(
      await db()
        .select()
        .from(bonusRunPeople)
        .where(eq(bonusRunPeople.runId, k.bonusRunId))
        .orderBy(asc(bonusRunPeople.id)),
    );
  const claimAudits = async () =>
    db()
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.orgId, k.t.orgId), like(auditLog.action, 'settlements.bonus_claim.%')))
      .orderBy(asc(auditLog.occurredAt));
  /**
   * A participant of a race: its transaction gives up on a lock after 10 s and on any statement
   * after 20 s (review 10), so a real hang fails with 55P03 or 57014 naming the statement, never as
   * a silent test timeout.
   */
  const bounded = <R>(work: Parameters<typeof as<R>>[2]) =>
    as(k.st, k.st.preparer, async (s) => {
      await s.tx.execute(sql`set local lock_timeout = '10s'`);
      await s.tx.execute(sql`set local statement_timeout = '20s'`);
      return work(s);
    });
  /** January locked with Bala's settlement in it (F2 may have left it approved or sent back). */
  async function lockJanuary(): Promise<void> {
    const [run] = (
      await k.t.client.pool.query<{ status: string }>(
        `select status from payroll_runs where id = $1`,
        [jan],
      )
    ).rows;
    if (run!.status === 'locked' || run!.status === 'paid') return;
    const [settlement] = await db()
      .select()
      .from(settlements)
      .where(eq(settlements.id, opened.bala!));
    if (settlement!.status === 'draft') await k.approveSettlement(opened.bala!);
    if (run!.status === 'approved') await k.sendBack(jan, 'Fresh for the lock.');
    await k.approveThrough(jan);
    await k.lock(jan);
  }
  /** Another connection can lock every row of the bonus run at once: nobody holds one. */
  const nobodyLocks = async () => {
    const { rows } = await k.t.client.pool.query(
      `select id from bonus_run_people where run_id = $1 for update nowait`,
      [k.bonusRunId],
    );
    return rows.length;
  };

  beforeAll(async () => {
    k = await startClaimsStory('FND');
    await as(k.st, k.st.approver, (s) => approveBonusRun(s, { runId: k.bonusRunId }));
    // Bala leaves on 8 January: his approved settlement takes his row and the January run pays it.
    opened.bala = await k.open('bala', '2027-01-08');
    await k.approveSettlement(opened.bala);
    // Lata leaves on 15 February: her draft settlement holds her row.
    opened.lead = await k.open('lead', '2027-02-15');
    k.setClock('2027-01-28');
    await k.closeMonth('2026-12-26', '2027-01-25');
  }, 900_000);

  afterAll(async () => {
    pinAllClocks(null);
    await k?.t.drop();
  });

  it('F3: a former employee waits for the pay month to lock (WP-39); an excluded person is put back', async () => {
    // Dev's employment ended on 15 December, never settled through the system (invented). Since
    // WP-39 that is no dead end: the October run's group pays him after exit in a supplementary run
    // of January, once January's regular run is locked (it is not created yet).
    await k.t.client.pool.query(
      `update employments set end_date = '2026-12-15' where person_id = $1`,
      [k.person('dev')],
    );
    expect(await unpaidOf('dev')).toMatchObject({
      claim: null,
      action: null,
      cannot: 'after_exit_month_open',
    });
    // Review 6: a pay group no run can be created for that month (inactive, or without settings
    // for it) offers no run: stated as no_pay_group, never "paid with the payroll".
    expect(await unpaidOf('head')).toMatchObject({ action: 'pay_month_run', cannot: null });
    const pool = k.t.client.pool;
    const group = k.st.team.payGroupId;
    try {
      await pool.query(`update payroll_pay_groups set active = false where id = $1`, [group]);
      expect(await unpaidOf('head')).toMatchObject({ action: null, cannot: 'no_pay_group' });
    } finally {
      await pool.query(`update payroll_pay_groups set active = true where id = $1`, [group]);
    }
    const open = await pool.query<{ id: string }>(
      `select id from payroll_pay_group_versions where pay_group_id = $1 and effective_to is null`,
      [group],
    );
    try {
      await pool.query(
        `update payroll_pay_group_versions set effective_to = '2026-12-31' where id = any($1::uuid[])`,
        [open.rows.map((r) => r.id)],
      );
      expect(await unpaidOf('head')).toMatchObject({ action: null, cannot: 'no_pay_group' });
    } finally {
      await pool.query(
        `update payroll_pay_group_versions set effective_to = null where id = any($1::uuid[])`,
        [open.rows.map((r) => r.id)],
      );
    }
    jan = await k.regularRun('2027-01');
    expect(await unpaidOf('head')).toMatchObject({ action: 'pay_month_run', cannot: null });
    await as(k.st, k.st.preparer, (s) =>
      excludePerson(s, { runId: jan, personId: k.person('head'), reason: 'Left out (test).' }),
    );
    expect(await unpaidOf('head')).toMatchObject({ action: 'include_in_pay_month_run' });
    await as(k.st, k.st.preparer, (s) =>
      includePerson(s, { runId: jan, personId: k.person('head') }),
    );
    expect(await unpaidOf('head')).toMatchObject({ action: 'pay_month_run' });
    // Bala's approved settlement holds his row (no run locks it): named with its stage.
    expect(await unpaidOf('bala')).toMatchObject({
      claim: { kind: 'settlement', settlementId: opened.bala, status: 'approved' },
    });
  });

  it('F1: reading a draft run takes no claim and holds no lock; computing it does (F5 audited)', async () => {
    const before = await bonusRows();
    const auditsBefore = (await claimAudits()).length;
    const read = () =>
      as(k.st, k.st.preparer, async (s) => {
        await getRun(s, { runId: jan });
        await runChecks(s, { runId: jan });
        // Inside the reading transaction: another connection still locks every row at once.
        expect(await nobodyLocks()).toBeGreaterThan(0);
      });
    await read();
    expect(await bonusRows()).toBe(before);
    expect((await claimAudits()).length).toBe(auditsBefore);
    // The compute commits: the pay month's people take their rows, each take audited.
    await k.compute(jan);
    expect(await k.bonusRow('head')).toMatchObject({ claim: 'run', runId: jan });
    const taken = (await claimAudits()).slice(auditsBefore);
    expect(taken.length).toBeGreaterThan(0);
    for (const a of taken) {
      expect(a.action).toBe('settlements.bonus_claim.taken');
      expect(a.metadata).toMatchObject({ why: 'run_computed', from: null, to: { kind: 'run' } });
      for (const key of Object.keys(a.metadata as object)) expect(AUDIT_KEYS).toContain(key);
    }
    // A computed draft: the staleness fingerprint runs on the page; still nothing changes.
    const after = await bonusRows();
    await read();
    expect(await bonusRows()).toBe(after);
  });

  it('review 5: a release locks bonus rows in id order (a fixed interleaving that deadlocks otherwise)', async () => {
    // Rows claimed by the January run's compute (Head, the director and others), unpaid.
    const claimed = await db()
      .select()
      .from(bonusRunPeople)
      .where(
        and(
          eq(bonusRunPeople.runId, k.bonusRunId),
          isNotNull(bonusRunPeople.claimRunPersonId),
          isNull(bonusRunPeople.paidRunId),
        ),
      )
      .orderBy(asc(bonusRunPeople.id));
    expect(claimed.length).toBeGreaterThanOrEqual(2);
    // A pair whose claimants sort the other way round from the rows' ids: a scan of the claimant
    // index then meets the higher row first. (With random ids one exists unless the two orders
    // happen to agree for every row.)
    const pairs = claimed.flatMap((a, i) => claimed.slice(i + 1).map((b) => [a, b] as const));
    const [low, high] =
      pairs.find(([a, b]) => a.claimRunPersonId! > b.claimRunPersonId!) ??
      ([claimed[0]!, claimed.at(-1)!] as const);
    // The table is also stored in descending id order (clustered once on a temporary index), so a
    // plain or bitmap scan meets the higher row first too.
    // On one connection with a lock timeout, so a busy table fails the test instead of hanging it.
    const setup = await k.t.client.pool.connect();
    try {
      await setup.query(`set lock_timeout = '5s'`);
      await setup.query(`create index review5_id_desc on bonus_run_people (id desc)`);
      await setup.query(`cluster bonus_run_people using review5_id_desc`);
      await setup.query(`drop index review5_id_desc`);
      await setup.query(`analyze bonus_run_people`);
    } finally {
      await setup.query(`reset lock_timeout`).catch(() => undefined);
      setup.release();
    }
    const other = await k.t.client.pool.connect();
    let committed = false;
    try {
      await other.query('begin');
      await other.query(`set local lock_timeout = '5s'`);
      // Another transaction holds the lowest row first.
      await other.query(`select id from bonus_run_people where id = $1 for update`, [low.id]);
      // The release (rolled back at the end) now waits on the lowest row, holding nothing else.
      const releasing = withScope(db(), systemActor(k.t.orgId), async (s) => {
        await releaseRunClaims(s, [low.claimRunPersonId!, high.claimRunPersonId!], {
          by: s,
          why: 'person_excluded',
        });
        throw new Rollback();
      }).catch((error: unknown) => error);
      await new Promise((resolve) => setTimeout(resolve, 500));
      // So the other transaction gets the highest row at once; out of order it would deadlock.
      const second = await other
        .query(`select id from bonus_run_people where id = $1 for update`, [high.id])
        .then(
          () => 'locked',
          (error: Error) => error.message,
        );
      await other.query('commit');
      committed = true;
      expect(second).toBe('locked');
      expect(await releasing).toBeInstanceOf(Rollback);
    } finally {
      // A failed assertion never leaves this transaction open.
      if (!committed) await other.query('rollback').catch(() => undefined);
      other.release();
    }
    // Rolled back: both claims stand.
    expect((await k.bonusRow('head')).claim).toBe('run');
  });

  it('F4: a failed compute and a result that is not ok give up the claims they took', async () => {
    expect(await k.bonusRow('lead')).toMatchObject({
      claim: 'settlement',
      settlementId: opened.lead,
    });
    // A later step fails after the claim was taken (an unreadable recovery amount).
    await as(k.st, k.st.preparer, (s) =>
      addRecovery(s, {
        id: opened.lead!,
        label: 'Invented advance',
        amountPaise: 100_000n,
        type: 'advance',
      }),
    );
    await k.t.client.pool.query(
      `update settlement_recoveries set amount_enc = 'not a sealed value' where settlement_id = $1`,
      [opened.lead],
    );
    const failed = await as(k.st, k.st.preparer, (s) =>
      recomputeSettlement(s, { id: opened.lead! }),
    );
    expect(failed.resultStatus).toBe('failed');
    expect((await k.bonusRow('lead')).claim).toBe('none');
    // Review 5: "Not yet paid" does not offer a compute that would give the row up again.
    expect(await unpaidOf('lead')).toMatchObject({
      claim: null,
      action: null,
      cannot: 'settlement_blocked',
      blockedBy: ['FACTS_FAILED'],
      settlementId: opened.lead,
    });
    const released = (await claimAudits()).at(-1)!;
    expect(released.action).toBe('settlements.bonus_claim.released');
    expect(released.metadata).toMatchObject({
      why: 'settlement_compute_failed',
      from: { kind: 'settlement', settlementId: opened.lead },
      to: null,
    });
    await k.t.client.pool.query(`delete from settlement_recoveries where settlement_id = $1`, [
      opened.lead,
    ]);
    await as(k.st, k.st.preparer, (s) => recomputeSettlement(s, { id: opened.lead! }));
    expect(await k.bonusRow('lead')).toMatchObject({ claim: 'settlement' });
    // The engine blocks the result: the claim ends in the same transaction.
    engine.blocked = true;
    try {
      const blocked = await as(k.st, k.st.preparer, (s) =>
        recomputeSettlement(s, { id: opened.lead! }),
      );
      expect(blocked.resultStatus).toBe('blocked');
    } finally {
      engine.blocked = false;
    }
    expect((await k.bonusRow('lead')).claim).toBe('none');
    expect((await claimAudits()).at(-1)!.metadata).toMatchObject({ why: 'settlement_not_ok' });
    // Blocked by the engine with no gather problem: still blocked, never "compute it again".
    const shown = await unpaidOf('lead');
    expect(shown).toMatchObject({ action: null, cannot: 'settlement_blocked' });
    expect(shown!.blockedBy.length).toBeGreaterThan(0);
    // Review 5: the database refuses the claim inside the gather (a test trigger stands in for the
    // guard): the savepoint keeps the transaction alive, the compute is recorded as failed.
    const leadRow = await k.bonusRow('lead');
    await k.t.client.pool.query(`
      create function review5_refuse_claim() returns trigger language plpgsql as $$
      begin
        if new.id = '${leadRow.id}'::uuid and new.claim_settlement_id is not null then
          raise exception 'review 5: claim refused' using errcode = 'check_violation';
        end if;
        return new;
      end $$`);
    await k.t.client.pool.query(
      `create trigger review5_refuse_claim before update on bonus_run_people
         for each row execute function review5_refuse_claim()`,
    );
    try {
      const refused = await as(k.st, k.st.preparer, (s) =>
        recomputeSettlement(s, { id: opened.lead! }),
      );
      expect(refused.resultStatus).toBe('failed');
      expect((await k.bonusRow('lead')).claim).toBe('none');
    } finally {
      await k.t.client.pool.query(`drop trigger review5_refuse_claim on bonus_run_people`);
      await k.t.client.pool.query(`drop function review5_refuse_claim()`);
    }
    // Review 6: contention (a lock not available, 55P03) is never stored as a failure: the compute
    // is refused with "try again" and the settlement stays exactly as it was.
    await k.t.client.pool.query(`
      create function review6_lock_busy() returns trigger language plpgsql as $$
      begin
        if new.id = '${leadRow.id}'::uuid and new.claim_settlement_id is not null then
          raise exception 'review 6: lock not available' using errcode = 'lock_not_available';
        end if;
        return new;
      end $$`);
    await k.t.client.pool.query(
      `create trigger review6_lock_busy before update on bonus_run_people
         for each row execute function review6_lock_busy()`,
    );
    try {
      const [before] = await db()
        .select()
        .from(settlements)
        .where(eq(settlements.id, opened.lead!));
      expect(
        await refusal(as(k.st, k.st.preparer, (s) => recomputeSettlement(s, { id: opened.lead! }))),
      ).toMatch(/tryAgain/);
      const [after] = await db().select().from(settlements).where(eq(settlements.id, opened.lead!));
      expect(after!.resultStatus).toBe(before!.resultStatus);
      expect(after!.computedAt).toEqual(before!.computedAt);
      expect((await k.bonusRow('lead')).claim).toBe('none');
    } finally {
      await k.t.client.pool.query(`drop trigger review6_lock_busy on bonus_run_people`);
      await k.t.client.pool.query(`drop function review6_lock_busy()`);
    }
    await as(k.st, k.st.preparer, (s) => recomputeSettlement(s, { id: opened.lead! }));
    expect(await k.bonusRow('lead')).toMatchObject({ claim: 'settlement' });
  });

  it(
    'F2: locking the run races a recompute and a reopen of a leaver it pays, with no deadlock',
    async () => {
      const started = Date.now();
      await k.approveThrough(jan);
      expect(await k.bonusRow('bala')).toMatchObject({
        claim: 'settlement',
        settlementId: opened.bala,
      });
      // A deadlock, or a statement that waited on a lock or ran past its limit: each named (review 10).
      const stuck: string[] = [];
      const watch = (results: PromiseSettledResult<unknown>[]) => {
        for (const r of results)
          if (r.status === 'rejected') {
            const e = r.reason as {
              message?: string;
              code?: string;
              cause?: { message?: string; code?: string };
            };
            const sqlstate = e.cause?.code ?? e.code ?? '';
            const text = `${sqlstate} ${String(e.message ?? '')} ${String(e.cause?.message ?? '')}`;
            if (/deadlock/i.test(text) || ['40P01', '55P03', '57014'].includes(sqlstate))
              stuck.push(text.slice(0, 600));
          }
      };
      const phase = (label: string, since: number) =>
        console.info(`[F2] ${label}: ${Date.now() - since} ms`);
      // Recompute: the settlement is a draft, so the lock is refused every time; it never deadlocks.
      await as(k.st, k.st.preparer, (s) =>
        reopenSettlement(s, { id: opened.bala!, reason: 'Race test (invented).' }),
      );
      for (let i = 0; i < F2_RECOMPUTE_ROUNDS; i += 1) {
        const round = Date.now();
        watch(
          await Promise.allSettled([
            bounded((s) => lockRun(s, { runId: jan })),
            bounded((s) => recomputeSettlement(s, { id: opened.bala! })),
          ]),
        );
        phase(`recompute round ${i + 1}`, round);
      }
      expect(stuck).toEqual([]);
      // Reopen: the settlement approved and the run fresh before each race; whichever wins, the other
      // is refused (reopen with runLocked once the lock commits), never a deadlock.
      let locked = false;
      for (let i = 0; i < F2_REOPEN_ROUNDS && !locked; i += 1) {
        const round = Date.now();
        const [settlement] = await db()
          .select()
          .from(settlements)
          .where(eq(settlements.id, opened.bala!));
        if (settlement!.status === 'draft') await k.approveSettlement(opened.bala!);
        await k.sendBack(jan, 'Fresh for the race test.');
        await k.approveThrough(jan);
        const results = await Promise.allSettled([
          bounded((s) => lockRun(s, { runId: jan })),
          bounded((s) =>
            reopenSettlement(s, { id: opened.bala!, reason: 'Race test (invented).' }),
          ),
        ]);
        watch(results);
        locked = results[0].status === 'fulfilled';
        if (locked) {
          expect(results[1].status).toBe('rejected');
          expect(
            await refusal(Promise.reject((results[1] as PromiseRejectedResult).reason)),
          ).toMatch(/runLocked/);
        }
        phase(`reopen round ${i + 1}`, round);
      }
      expect(stuck).toEqual([]);
      await lockJanuary();
      // Lock order held: the settlement and its bonus claim are intact for the payment.
      expect(await k.bonusRow('bala')).toMatchObject({
        claim: 'settlement',
        settlementId: opened.bala,
      });
      phase('F2 total', started);
    },
    F2_LIMIT_MS,
  );

  it('F5: payment marks each row by its claimant, audited without amounts', async () => {
    // Its own starting point (review 10): January locked with Bala's settlement in it, whatever F2 did.
    await lockJanuary();
    const auditsBefore = (await claimAudits()).length;
    await k.pay(jan, '2027-01-28', 'FND-JAN');
    const paid = (await claimAudits()).slice(auditsBefore);
    expect(paid.length).toBeGreaterThan(0);
    for (const a of paid) {
      expect(a.action).toBe('settlements.bonus_claim.paid');
      expect(a.metadata).toMatchObject({ why: 'paid', paidRunId: jan });
      for (const key of Object.keys(a.metadata as object)) expect(AUDIT_KEYS).toContain(key);
    }
    const balaRow = await k.bonusRow('bala');
    expect(paid.find((a) => a.entityId === balaRow.id)?.metadata).toMatchObject({
      from: { kind: 'settlement', settlementId: opened.bala },
    });
    expect(await k.bonusRow('bala')).toMatchObject({ paidRunId: jan, claim: 'settlement' });
    expect(await k.bonusRow('head')).toMatchObject({ paidRunId: jan, claim: 'run' });
  });

  it('the database refuses a claim by another person’s settlement or run row, and a claimed insert', async () => {
    const lead = await k.bonusRow('lead');
    const head = await k.bonusRow('head');
    // Lata's row may not be claimed by Bala's settlement.
    await k.t.client.pool.query(
      `update bonus_run_people set claim_settlement_id = null, claimed_at = null where id = $1`,
      [lead.id],
    );
    expect(
      await refusal(
        k.t.client.pool.query(
          `update bonus_run_people set claim_settlement_id = $2, claimed_at = now() where id = $1`,
          [lead.id, opened.bala],
        ),
      ),
    ).toMatch(/same person/);
    // Nor by Head's row in the January run.
    const [rp] = (
      await k.t.client.pool.query<{ id: string }>(
        `select id from payroll_run_people where run_id = $1 and person_id = $2`,
        [jan, k.person('head')],
      )
    ).rows;
    expect(
      await refusal(
        k.t.client.pool.query(
          `update bonus_run_people set claim_run_person_id = $2, claimed_at = now() where id = $1`,
          [lead.id, rp!.id],
        ),
      ),
    ).toMatch(/same person/);
    // A row never starts claimed or paid.
    expect(
      await refusal(
        k.t.client.pool.query(
          `insert into bonus_run_people (org_id, run_id, person_id, outcome, settled_elsewhere, claimed_at)
           select org_id, run_id, $2, outcome, false, now() from bonus_run_people where id = $1`,
          [head.id, k.person('chetan')],
        ),
      ),
    ).toMatch(/starts unclaimed and unpaid/);
    // Review 5: the bonus run is paid only when every payable person is (Dev and Lata are not).
    expect(
      await refusal(
        k.t.client.pool.query(`update bonus_runs set status = 'paid' where id = $1`, [
          k.bonusRunId,
        ]),
      ),
    ).toMatch(/every payable person in it is paid/);
  });
});
