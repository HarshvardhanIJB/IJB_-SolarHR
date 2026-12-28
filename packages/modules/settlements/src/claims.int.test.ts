import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, sql } from '@solarhr/db/orm';
import { approvalRequests, bonusRuns, settlements } from '@solarhr/db';
import { rejectRequest, systemActor, withScope, type ScopedSession } from '@solarhr/core';
import { databaseTestGate } from '@solarhr/core/testing';
import { decide } from '@solarhr/module-payroll-outputs/testing';
import {
  addOneOffPeople,
  createRun,
  excludePerson,
  listRunPeople,
  releasableHolds,
  requestHold,
  runPeopleLocked,
  selectRelease,
} from '@solarhr/module-payroll-run';
import { includeListed } from '@solarhr/module-payroll-run/testing';
import { startClaimsStory, type Kit, type TeamKey } from './claims-kit';
import { delegated } from './context';
import {
  approveBonusRun,
  cancelSettlement,
  getBonusRun,
  recomputeSettlement,
  sendBackBonusRun,
  sendBonusRun,
} from './index';
import { resultOf, storedOf } from './settlements';
import { as, pinAllClocks } from './testing';

/*
 * Bonus claims (review 3 of WP-37) on one invented story, asserting who holds each row's claim at
 * every step and that every row is paid exactly once:
 *   1 the regular run of the pay month claims and pays (head);
 *   2 held in that run: the claim stays with the held row and the run that releases it pays
 *     (Asha), even though her later settlement counts the held pay (finding 1);
 *   3 a settlement opened while the pay month's run is locked but unpaid does not take the row
 *     (director, finding 2);
 *   4 a leaver whose settlement was approved before the bonus run: "reopen the settlement" while
 *     it is approved; once it is paid, payroll takes it in a supplementary run (Bala, finding 3);
 *   5 a draft settlement claims the row; cancelled, the claim ends and a supplementary run takes
 *     it (Lata);
 *   6 claimed by the pay month's run, then excluded: the claim ends at the lock and the
 *     supplementary run of the month takes it (Dev).
 * Two pay groups and a rehire are in payroll-paths.int.test.ts.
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
const PAYABLE: TeamKey[] = ['director', 'head', 'lead', 'asha', 'bala', 'dev'];

describe.skipIf(!gate.available)('bonus claims (database)', { timeout: 180_000 }, () => {
  let k: Kit;
  const runs: { jan?: string; supp?: string; feb?: string } = {};
  const opened: Partial<Record<TeamKey, string>> = {};
  const claimOf = async (key: TeamKey) => k.bonusRow(key);
  const unpaid = async () =>
    (await as(k.st, k.st.preparer, (s) => getBonusRun(s, { runId: k.bonusRunId }))).unpaid;
  const unpaidOf = async (key: TeamKey) =>
    (await unpaid()).find((u) => u.personId === k.person(key));

  beforeAll(async () => {
    k = await startClaimsStory('FNC');
  }, 900_000);

  afterAll(async () => {
    pinAllClocks(null);
    await k?.t.drop();
  });

  it.each([
    [
      'approved',
      (s: ScopedSession, runId: string): Promise<unknown> => approveBonusRun(s, { runId }),
    ],
    [
      'sent back',
      (s: ScopedSession, runId: string): Promise<unknown> =>
        sendBackBonusRun(s, { runId, comment: 'Please check the rate.' }),
    ],
  ])('%s on its page while the inbox rejects it: one waits, no deadlock', async (_, onPage) => {
    const { runId, requestId } = await withScope(
      k.t.client.db,
      systemActor(k.t.orgId),
      async (s) => {
        const [request] = await s.tx
          .select({ id: approvalRequests.id })
          .from(approvalRequests)
          .where(
            and(
              eq(approvalRequests.entityId, k.bonusRunId),
              eq(approvalRequests.status, 'pending'),
            ),
          );
        return { runId: k.bonusRunId, requestId: request!.id };
      },
    );
    let pagePid = 0;
    let page: Promise<string> = Promise.resolve('');
    // The inbox's transaction has the request (the engine's first lock); the page's starts then.
    const inbox = as(k.st, k.st.approver, async (s) => {
      await s.tx.execute(sql`select id from approval_requests where id = ${requestId} for update`);
      page = refusal(
        as(k.st, k.st.approver, async (other) => {
          await other.tx.execute(sql`set local lock_timeout = '20s'`);
          const { rows } = await other.tx.execute<{ pid: number }>(
            sql`select pg_backend_pid() as pid`,
          );
          pagePid = rows[0]!.pid;
          await onPage(other, runId);
        }),
      );
      await expect
        .poll(
          async () =>
            (
              await k.t.client.pool.query<{ n: number }>(
                `select count(*)::int as n from pg_stat_activity
                  where pid = $1 and wait_event_type = 'Lock'`,
                [pagePid],
              )
            ).rows[0]!.n,
          { timeout: 15_000, interval: 25 },
        )
        .toBe(1);
      await rejectRequest(s, requestId, { comment: 'Rejected in the inbox.' });
    });
    expect(await refusal(inbox)).toBe('NOT REFUSED');
    expect(await page).toContain('errors.approvals.notPending');
    const [run] = await k.t.client.db.select().from(bonusRuns).where(eq(bonusRuns.id, runId));
    expect(run).toMatchObject({ status: 'draft', sentBackComment: 'Rejected in the inbox.' });
    // Back where the story expects it.
    await as(k.st, k.st.preparer, (s) => sendBonusRun(s, { runId }));
  });

  it('a settlement approved before the bonus run is asked to take it; a draft claims it (cases 4, 5)', async () => {
    // Bala leaves on 8 Jan; his settlement is approved while the bonus run waits for approval.
    opened.bala = await k.open('bala', '2027-01-08');
    await k.approveSettlement(opened.bala);
    // Lata leaves on 15 Feb; her settlement is a draft.
    opened.lead = await k.open('lead', '2027-02-15');
    await as(k.st, k.st.approver, (s) => approveBonusRun(s, { runId: k.bonusRunId }));
    for (const key of PAYABLE) expect((await claimOf(key)).claim).toBe('none');
    // Finding 3: nobody would have paid Bala's row; the page now says what gets it paid.
    expect(await unpaidOf('bala')).toMatchObject({
      claim: null,
      action: 'reopen_settlement',
      settlementId: opened.bala,
    });
    expect(await unpaidOf('lead')).toMatchObject({ action: 'compute_settlement' });
    expect(await unpaidOf('head')).toMatchObject({ action: 'pay_month_run' });
    // Lata's settlement is computed again: it claims her row.
    await as(k.st, k.st.preparer, (s) => recomputeSettlement(s, { id: opened.lead! }));
    expect(await claimOf('lead')).toMatchObject({ claim: 'settlement', settlementId: opened.lead });
    expect(await unpaidOf('lead')).toMatchObject({
      claim: { kind: 'settlement', settlementId: opened.lead, status: 'draft' },
      action: null,
    });
  });

  it('the pay month run claims what is payroll’s, held pay included; an exclusion ends a claim (cases 1, 2, 6)', async () => {
    k.setClock('2027-01-28');
    await k.closeMonth('2026-12-26', '2027-01-25');
    runs.jan = await k.regularRun('2027-01');
    const hold = await as(k.st, k.st.preparer, (s) =>
      requestHold(s, {
        runId: runs.jan!,
        personId: k.person('asha'),
        reason: 'Bank details being checked.',
      }),
    );
    await decide(k.st, k.st.approver, 'payroll.hold', hold.id);
    await k.approveThrough(runs.jan);
    for (const key of ['director', 'head', 'asha', 'dev'] as const)
      expect(await claimOf(key)).toMatchObject({ claim: 'run', runId: runs.jan });
    // Lata's settlement holds hers; Bala's approved settlement should take his: the run takes neither.
    expect((await claimOf('lead')).claim).toBe('settlement');
    expect((await claimOf('bala')).claim).toBe('none');
    // Dev is excluded after his claim was taken: the claim ends at the lock.
    await k.sendBack(runs.jan, 'Exclude Dev.');
    await as(k.st, k.st.preparer, (s) =>
      excludePerson(s, { runId: runs.jan!, personId: k.person('dev'), reason: 'Left out (test).' }),
    );
    await k.approveThrough(runs.jan);
    await k.lock(runs.jan);
    expect((await claimOf('dev')).claim).toBe('none');
    expect((await claimOf('asha')).claim).toBe('run');
  });

  it('a settlement opened while the run is locked and unpaid leaves the run’s claim alone (case 3, finding 2)', async () => {
    opened.director = await k.open('director', '2027-02-15');
    const row = (
      await k.t.client.db.select().from(settlements).where(eq(settlements.id, opened.director))
    )[0]!;
    const stored = await withScope(k.t.client.db, systemActor(k.t.orgId), (s) => storedOf(s, row));
    expect(stored.bonusRows).toEqual([]);
    expect(await claimOf('director')).toMatchObject({ claim: 'run', runId: runs.jan });
    // The run pays: its claimed rows are paid by it; Bala's settlement is paid with it.
    await k.pay(runs.jan!, '2027-01-28', 'FNC-JAN');
    for (const key of ['director', 'head'] as const)
      expect(await claimOf(key)).toMatchObject({ claim: 'run', paidRunId: runs.jan });
    expect((await claimOf('asha')).paidRunId).toBeNull();
    // The director stays after all.
    await as(k.st, k.st.preparer, (s) =>
      cancelSettlement(s, { id: opened.director!, reason: 'Stays (test).' }),
    );
  });

  it('what nobody pays any more is taken by a supplementary run of the month (cases 4, 5, 6)', async () => {
    // Bala's settlement is paid: payroll should take his row now.
    expect(await unpaidOf('bala')).toMatchObject({ claim: null, action: 'supplementary_run' });
    // Lata withdraws her resignation: her settlement's claim ends.
    await as(k.st, k.st.preparer, (s) =>
      cancelSettlement(s, { id: opened.lead!, reason: 'Resignation withdrawn (test).' }),
    );
    expect((await claimOf('lead')).claim).toBe('none');
    expect(await unpaidOf('lead')).toMatchObject({ action: 'supplementary_run' });
    expect(await unpaidOf('dev')).toMatchObject({ action: 'supplementary_run' });
    const supp = await as(k.st, k.st.preparer, (s) =>
      createRun(s, {
        payGroupId: k.st.team.payGroupId,
        kind: 'supplementary',
        month: '2027-01',
        label: 'Bonus not paid in January',
        payDate: '2027-01-28',
      }),
    );
    runs.supp = supp.id;
    // Dev, left out of January's run, is listed as left out; HR includes him.
    const listed = await as(k.st, k.st.preparer, (s) => listRunPeople(s, { runId: supp.id }));
    expect(listed.map((p) => [p.personId, p.state])).toEqual([[k.person('dev'), 'excluded']]);
    await includeListed(k.t.client.db, k.st.preparer, supp.id, [k.person('dev')]);
    await as(k.st, k.st.preparer, (s) =>
      addOneOffPeople(s, { runId: supp.id, personIds: [k.person('bala'), k.person('lead')] }),
    );
    await k.approveThrough(supp.id);
    for (const key of ['bala', 'lead', 'dev'] as const)
      expect(await claimOf(key)).toMatchObject({ claim: 'run', runId: supp.id });
    await k.lock(supp.id);
    await k.pay(supp.id, '2027-01-28', 'FNC-JAN-2');
    for (const key of ['bala', 'lead', 'dev'] as const)
      expect((await claimOf(key)).paidRunId).toBe(supp.id);
  });

  it('a held bonus is paid once, by the release, even when the person then leaves (case 2, finding 1)', async () => {
    k.setClock('2027-02-10');
    opened.asha = await k.open('asha', '2027-02-15');
    const row = (
      await k.t.client.db.select().from(settlements).where(eq(settlements.id, opened.asha))
    )[0]!;
    const { heldRows, bonusRows } = await withScope(k.t.client.db, systemActor(k.t.orgId), (s) =>
      storedOf(s, row),
    );
    // The settlement counts January's held net (which holds the bonus line) and not the row again.
    expect(heldRows.map((h) => h.periodFrom)).toEqual(['2027-01-01']);
    expect(bonusRows).toEqual([]);
    expect(await claimOf('asha')).toMatchObject({ claim: 'run', runId: runs.jan });
    await k.approveSettlement(opened.asha);
    k.setClock('2027-02-26');
    await k.closeMonth('2027-01-26', '2027-02-25');
    runs.feb = await k.regularRun('2027-02');
    const holds = await as(k.st, k.st.preparer, (s) =>
      releasableHolds(s, { payGroupId: k.st.team.payGroupId }),
    );
    const jan = holds.find((h) => h.personId === k.person('asha'))!;
    await as(k.st, k.st.preparer, (s) => selectRelease(s, { runId: runs.feb!, holdId: jan.id }));
    await k.approveThrough(runs.feb);
    await k.lock(runs.feb);
    await k.pay(runs.feb, '2027-02-26', 'FNC-FEB');
    // Paid by the run that released the held row, its claimant unchanged.
    expect(await claimOf('asha')).toMatchObject({
      claim: 'run',
      runId: runs.jan,
      paidRunId: runs.feb,
    });
  });

  it('pays every row exactly once and then the bonus run is paid', async () => {
    const [run] = await k.t.client.db
      .select({ status: bonusRuns.status })
      .from(bonusRuns)
      .where(eq(bonusRuns.id, k.bonusRunId));
    expect(run!.status).toBe('paid');
    expect(await unpaid()).toEqual([]);
    // Count the payments themselves: bonus lines paid by a run (own or released) and earlier bonus
    // paid by settlements.
    const count = new Map<string, number>();
    const add = (personId: string) => count.set(personId, (count.get(personId) ?? 0) + 1);
    const locked = async (runId: string) =>
      as(k.st, k.st.preparer, (s) =>
        runPeopleLocked(delegated(s, ['payroll.run.read', 'payroll.result.read']), { runId }),
      );
    const hasBonus = (lines: { code: string }[]) =>
      lines.some((l) => l.code.startsWith('oneoff.src.bonus.'));
    for (const runId of [runs.jan!, runs.supp!, runs.feb!]) {
      for (const p of await locked(runId)) {
        if (p.state === 'included' && hasBonus(p.lines)) add(p.personId);
        if (p.releasedFrom) {
          const earlier = (await locked(p.releasedFrom.runId)).find(
            (x) => x.personId === p.personId,
          );
          if (earlier && hasBonus(earlier.lines)) add(p.personId);
        }
      }
    }
    for (const id of [opened.bala!, opened.asha!]) {
      const row = (
        await k.t.client.db.select().from(settlements).where(eq(settlements.id, id))
      )[0]!;
      const result = await withScope(k.t.client.db, systemActor(k.t.orgId), (s) =>
        resultOf(s, row),
      );
      if (result!.items.some((i) => /^(bonus|ex_gratia)_\d/.test(i.code))) add(row.personId);
    }
    for (const key of PAYABLE) expect(count.get(k.person(key)), key).toBe(1);
  });

  it('refuses a row paid by anyone but its claimant, and a claim taken over (database guard)', async () => {
    const head = await claimOf('head');
    expect(
      await refusal(
        k.t.client.db.execute(
          `update bonus_run_people set claim_run_person_id = null, claim_settlement_id = '${opened.asha}' where id = '${head.id}'` as never,
        ),
      ),
    ).not.toBe('NOT REFUSED');
  });
});
