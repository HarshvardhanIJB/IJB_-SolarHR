import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, asc, eq, gte, inArray, lte, ne } from '@solarhr/db/orm';
import {
  bonusRunPeople,
  bonusRuns,
  employments,
  payrollHolds,
  payrollRunPeople,
  payrollRuns,
  settlements,
} from '@solarhr/db';
import { systemActor, withScope } from '@solarhr/core';
import { databaseTestGate } from '@solarhr/core/testing';
import { decide } from '@solarhr/module-payroll-outputs/testing';
import {
  addOneOffPeople,
  cancelRun,
  createRun,
  excludePerson,
  includePerson,
  liftHold,
  releasableHolds,
  requestHold,
  runPeopleLocked,
  selectRelease,
  type LockedPerson,
  runChecks,
  unselectRelease,
} from '@solarhr/module-payroll-run';
import { includeListed } from '@solarhr/module-payroll-run/testing';
import type { BonusUnpaidRow } from './unpaid';
import { startClaimsStory, type Kit, type TeamKey } from './claims-kit';
import { delegated } from './context';
import {
  approveBonusRun,
  cancelSettlement,
  getBonusRun,
  addRecovery,
  recomputeSettlement,
  reopenSettlement,
  sendBackSettlement,
} from './index';
import { resultOf } from './settlements';
import { as, pinAllClocks } from './testing';

/*
 * Bonus claims under a seeded pseudo-random sequence of events (review 3 of WP-37): settlements
 * opened, computed, approved, cancelled and reopened; people held, released, excluded and included;
 * regular and supplementary runs of the pay month computed, approved, locked, sent back and paid;
 * rehires. After every step: no row has two claimants, no row is paid twice across all runs and
 * settlements (counted from what was paid, not from the claim columns), a row marked paid was paid
 * once, and every payable row is paid, claimed, or listed as not yet paid with the action that
 * pays it (or why none can now). CLAIMS_STEPS and CLAIMS_SEED change the length and the sequence.
 */

const gate = await databaseTestGate();
const STEPS = Number(process.env.CLAIMS_STEPS ?? 300);
const SEED = Number(process.env.CLAIMS_SEED ?? 37);
const PEOPLE: TeamKey[] = ['director', 'head', 'lead', 'asha', 'bala', 'dev'];

/** mulberry32: a small deterministic generator. */
function generator(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let x = a;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * One story: `steps` random events on the kit (after each, the checks), then the drain. With no
 * random steps every bonus row is still open, so the cleared-blocker probe always runs (review 6).
 */
async function runStory(
  k: Kit,
  steps: number,
  seed: number,
): Promise<{ log: string[]; final: string[] }> {
  const db = k.t.client.db;
  const random = generator(seed);
  const pick = <T>(list: readonly T[]): T | undefined =>
    list.length ? list[Math.floor(random() * list.length)] : undefined;
  const P = (key: TeamKey) => k.person(key);
  const keyOf = new Map(PEOPLE.map((key) => [P(key), key]));
  const prep = <R>(work: Parameters<typeof as<R>>[2]) => as(k.st, k.st.preparer, work);
  const runsOf = (kind: 'regular' | 'supplementary', statuses: string[]) =>
    db
      .select()
      .from(payrollRuns)
      .where(
        and(
          eq(payrollRuns.payGroupId, k.st.team.payGroupId),
          eq(payrollRuns.periodFrom, '2027-01-01'),
          eq(payrollRuns.kind, kind),
          inArray(payrollRuns.status, statuses),
        ),
      )
      // Review 7: every list the seeded generator picks from has a fixed order (creation, one row
      // per transaction), never the order the database happens to return rows in.
      .orderBy(asc(payrollRuns.createdAt), asc(payrollRuns.id));
  const settlementsIn = (statuses: string[]) =>
    db
      .select()
      .from(settlements)
      .where(
        and(
          inArray(settlements.status, statuses),
          inArray(
            settlements.personId,
            PEOPLE.map((key) => P(key)),
          ),
        ),
      )
      .orderBy(asc(settlements.createdAt), asc(settlements.id));
  /** Releasable holds in a fixed order: the service orders by month only (holds share a month). */
  const stableHolds = async () => {
    const holds = await prep((x) => releasableHolds(x, { payGroupId: k.st.team.payGroupId }));
    const runs = await db
      .select({ id: payrollRuns.id, createdAt: payrollRuns.createdAt })
      .from(payrollRuns)
      .where(eq(payrollRuns.payGroupId, k.st.team.payGroupId));
    const made = new Map(runs.map((r) => [r.id, r.createdAt.getTime()]));
    const rank = (personId: string) => PEOPLE.indexOf(keyOf.get(personId)!);
    return [...holds].sort(
      (a, b) =>
        a.periodFrom.localeCompare(b.periodFrom) ||
        (made.get(a.runId) ?? 0) - (made.get(b.runId) ?? 0) ||
        rank(a.personId) - rank(b.personId),
    );
  };
  const rehired = new Set<string>();
  let ref = 0;

  const events: Record<string, () => Promise<unknown>> = {
    open: async () => k.open(pick(PEOPLE)!, pick(['2027-01-20', '2027-02-15'] as const)!),
    recompute: async () => {
      const s = pick(await settlementsIn(['draft']));
      if (s) await prep((x) => recomputeSettlement(x, { id: s.id }));
    },
    approveSettlement: async () => {
      const s = pick(await settlementsIn(['draft']));
      if (s) await k.approveSettlement(s.id);
    },
    cancelSettlement: async () => {
      const s = pick(await settlementsIn(['draft']));
      if (s) await prep((x) => cancelSettlement(x, { id: s.id, reason: 'Random step.' }));
    },
    reopenSettlement: async () => {
      const s = pick(await settlementsIn(['approved']));
      if (s) await prep((x) => reopenSettlement(x, { id: s.id, reason: 'Random step.' }));
    },
    regular: async () => {
      const live = await runsOf('regular', [
        'draft',
        'verifying',
        'approving',
        'approved',
        'locked',
        'paid',
      ]);
      if (live.length === 0) await k.regularRun('2027-01');
    },
    supplementary: async () => {
      const run = await prep((x) =>
        createRun(x, {
          payGroupId: k.st.team.payGroupId,
          kind: 'supplementary',
          month: '2027-01',
          label: `Random ${++ref}`,
          payDate: '2027-01-28',
        }),
      );
      // HR includes whoever the new run lists as left out; the `exclude` step takes people out.
      await includeListed(db, k.st.preparer, run.id);
    },
    hold: async () => {
      const run = pick(await runsOf('regular', ['draft']));
      if (!run) return;
      const hold = await prep((x) =>
        requestHold(x, {
          runId: run.id,
          personId: P(pick(PEOPLE)!),
          reason: 'Random step hold.',
        }),
      );
      await decide(k.st, k.st.approver, 'payroll.hold', hold.id);
    },
    liftHold: async () => {
      const runs = await runsOf('regular', ['draft']);
      if (runs.length === 0) return;
      const holds = await db
        .select()
        .from(payrollHolds)
        .where(
          and(
            inArray(
              payrollHolds.runId,
              runs.map((r) => r.id),
            ),
            inArray(payrollHolds.status, ['pending', 'approved']),
          ),
        )
        .orderBy(asc(payrollHolds.createdAt), asc(payrollHolds.id));
      const h = pick(holds);
      if (h) await prep((x) => liftHold(x, h.id));
    },
    exclude: async () => {
      const run = pick([
        ...(await runsOf('regular', ['draft'])),
        ...(await runsOf('supplementary', ['draft'])),
      ]);
      if (run)
        await prep((x) =>
          excludePerson(x, { runId: run.id, personId: P(pick(PEOPLE)!), reason: 'Random step.' }),
        );
    },
    include: async () => {
      const run = pick([
        ...(await runsOf('regular', ['draft'])),
        ...(await runsOf('supplementary', ['draft'])),
      ]);
      if (run) await prep((x) => includePerson(x, { runId: run.id, personId: P(pick(PEOPLE)!) }));
    },
    oneOff: async () => {
      const run = pick(await runsOf('supplementary', ['draft']));
      if (run)
        await prep((x) => addOneOffPeople(x, { runId: run.id, personIds: [P(pick(PEOPLE)!)] }));
    },
    release: async () => {
      const run = pick(await runsOf('supplementary', ['draft']));
      if (!run) return;
      const h = pick(await stableHolds());
      if (h) await prep((x) => selectRelease(x, { runId: run.id, holdId: h.id }));
    },
    compute: async () => {
      const run = pick([
        ...(await runsOf('regular', ['draft'])),
        ...(await runsOf('supplementary', ['draft'])),
      ]);
      if (run) await k.compute(run.id);
    },
    approveRun: async () => {
      const run = pick([
        ...(await runsOf('regular', ['draft'])),
        ...(await runsOf('supplementary', ['draft'])),
      ]);
      if (run) await k.approveThrough(run.id);
    },
    lock: async () => {
      const run = pick([
        ...(await runsOf('regular', ['approved'])),
        ...(await runsOf('supplementary', ['approved'])),
      ]);
      if (run) await k.lock(run.id);
    },
    sendBack: async () => {
      const run = pick([
        ...(await runsOf('regular', ['approved'])),
        ...(await runsOf('supplementary', ['approved'])),
      ]);
      if (run) await k.sendBack(run.id, 'Random step.');
    },
    pay: async () => {
      const run = pick([
        ...(await runsOf('regular', ['locked'])),
        ...(await runsOf('supplementary', ['locked'])),
      ]);
      if (run) await k.pay(run.id, '2027-01-28', `FNR-${++ref}`);
    },
    rehire: async () => {
      const paid = (await settlementsIn(['paid'])).filter((s) => !rehired.has(s.personId));
      const s = pick(paid);
      if (!s) return;
      rehired.add(s.personId);
      await db.insert(employments).values({
        orgId: k.t.orgId,
        personId: s.personId,
        positionId: k.st.team.fx.seats.vacant,
        startDate: '2027-02-01',
      });
    },
  };
  const names = Object.keys(events);

  // Payments counted from what was paid: bonus lines paid by a run (own, or released from a
  // held row) and earlier bonus paid by a settlement.
  const lockedCache = new Map<string, LockedPerson[]>();
  const locked = async (runId: string) => {
    if (!lockedCache.has(runId))
      lockedCache.set(
        runId,
        await prep((x) =>
          runPeopleLocked(delegated(x, ['payroll.run.read', 'payroll.result.read']), { runId }),
        ),
      );
    return lockedCache.get(runId)!;
  };
  const hasBonus = (p: LockedPerson) => p.lines.some((l) => l.code.startsWith('oneoff.src.bonus.'));
  const resultCache = new Map<string, boolean>();
  async function payments(): Promise<Map<string, number>> {
    const count = new Map<string, number>();
    const add = (personId: string) => count.set(personId, (count.get(personId) ?? 0) + 1);
    const paidRuns = await db
      .select({ id: payrollRuns.id })
      .from(payrollRuns)
      .where(and(eq(payrollRuns.payGroupId, k.st.team.payGroupId), eq(payrollRuns.status, 'paid')));
    for (const run of paidRuns)
      for (const p of await locked(run.id)) {
        if (p.state === 'included' && hasBonus(p)) add(p.personId);
        if (p.releasedFrom) {
          const earlier = (await locked(p.releasedFrom.runId)).find(
            (x) => x.personId === p.personId,
          );
          if (earlier && hasBonus(earlier)) add(p.personId);
        }
      }
    for (const s of await settlementsIn(['paid'])) {
      if (!resultCache.has(s.id)) {
        const result = await withScope(db, systemActor(k.t.orgId), (x) => resultOf(x, s));
        resultCache.set(s.id, !!result?.items.some((i) => /^(bonus|ex_gratia)_\d/.test(i.code)));
      }
      if (resultCache.get(s.id)) add(s.personId);
    }
    return count;
  }

  /** Whether the reason a row is not paid is true of the data, not only named (review 5). */
  async function reasonHolds(u: BonusUnpaidRow, label: string) {
    const who = `${label}: ${keyOf.get(u.personId)} ${u.cannot ?? u.action}`;
    const [st] = u.settlementId
      ? await db.select().from(settlements).where(eq(settlements.id, u.settlementId))
      : [];
    if (u.cannot === 'settlement_blocked') {
      expect(st?.status, who).toBe('draft');
      expect(st?.resultStatus, who).not.toBe('ok');
      expect(u.blockedBy.length, who).toBeGreaterThan(0);
    }
    if (u.action === 'compute_settlement') expect(st?.status, who).toBe('draft');
    if (u.action === 'reopen_settlement')
      expect(['verifying', 'verified', 'approved'], who).toContain(st?.status);
    if (
      u.cannot === 'settlement_run_locked' ||
      (u.action === 'reopen_settlement' && st?.status === 'approved')
    ) {
      const carriers = await db
        .select({ id: payrollRunPeople.id })
        .from(payrollRunPeople)
        .innerJoin(payrollRuns, eq(payrollRuns.id, payrollRunPeople.runId))
        .where(
          and(
            eq(payrollRuns.status, 'locked'),
            eq(payrollRunPeople.personId, u.personId),
            eq(payrollRunPeople.mode, 'full'),
            eq(payrollRunPeople.state, 'included'),
            lte(payrollRuns.periodFrom, st!.lastWorkingDay),
            gte(payrollRuns.periodTo, st!.lastWorkingDay),
          ),
        );
      expect(carriers.length > 0, who).toBe(u.cannot === 'settlement_run_locked');
    }
    if (u.action === 'include_in_pay_month_run' || u.action === 'supplementary_run') {
      const [regular] = await runsOf('regular', [
        'draft',
        'verifying',
        'approving',
        'approved',
        'locked',
        'paid',
      ]);
      expect(regular, who).toBeTruthy();
      if (u.action === 'supplementary_run')
        expect(['locked', 'paid'], who).toContain(regular!.status);
      else {
        const [mine] = await db
          .select({ state: payrollRunPeople.state })
          .from(payrollRunPeople)
          .where(
            and(eq(payrollRunPeople.runId, regular!.id), eq(payrollRunPeople.personId, u.personId)),
          );
        expect(mine?.state, who).toBe('excluded');
      }
    }
  }

  async function check(label: string) {
    try {
      await checkNow(label);
    } catch (error) {
      console.info(`[claims-random] seed ${seed} trace at ${label}:\n${log.join('\n')}`);
      throw error;
    }
  }

  async function checkNow(label: string) {
    const rows = await db
      .select()
      .from(bonusRunPeople)
      .where(
        and(
          eq(bonusRunPeople.runId, k.bonusRunId),
          ne(bonusRunPeople.outcome, 'excluded'),
          eq(bonusRunPeople.settledElsewhere, false),
        ),
      );
    // No row has two claimants.
    for (const r of rows) expect(!!r.claimRunPersonId && !!r.claimSettlementId, label).toBe(false);
    // No row is paid twice, and a row marked paid was paid once.
    const paid = await payments();
    for (const r of rows) {
      const n = paid.get(r.personId) ?? 0;
      expect(n, `${label}: ${keyOf.get(r.personId)} paid ${n} times`).toBeLessThanOrEqual(1);
      expect(r.paidRunId !== null, `${label}: ${keyOf.get(r.personId)} marked paid`).toBe(n === 1);
    }
    // Every payable row is paid, claimed, or listed with the action that pays it, or with why no
    // action can now (review 4): here only a blocked settlement or one a locked run pays (everyone
    // is employed in the pay month and the preparer reads every settlement and run).
    const view = await prep((x) => getBonusRun(x, { runId: k.bonusRunId }));
    for (const r of rows.filter((x) => x.paidRunId === null)) {
      const u = view.unpaid.find((x) => x.personId === r.personId);
      expect(u, `${label}: ${keyOf.get(r.personId)} not listed`).toBeTruthy();
      expect(
        u!.claim !== null || u!.action !== null || u!.cannot !== null,
        `${label}: ${keyOf.get(r.personId)} has no next step`,
      ).toBe(true);
      if (u!.cannot !== null)
        expect(['settlement_blocked', 'settlement_run_locked'], label).toContain(u!.cannot);
      expect(u!.claim?.kind, label).not.toBe('elsewhere');
      await reasonHolds(u!, label);
    }
    const [bonus] = await db.select().from(bonusRuns).where(eq(bonusRuns.id, k.bonusRunId));
    expect(bonus!.status === 'paid', label).toBe(rows.every((r) => r.paidRunId !== null));
  }

  let done = 0;
  let refused = 0;
  /** What happened, step by step: the same seed must give the same log (review 7). */
  const log: string[] = [];
  // Codes and messages without ids (two databases give the same story different ids).
  const reason = (error: unknown) =>
    String((error as { code?: string }).code ?? (error as Error).message ?? error)
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<id>')
      .slice(0, 80);
  for (let step = 1; step <= steps; step += 1) {
    const name = pick(names)!;
    try {
      await events[name]!();
      done += 1;
      log.push(`${step} ${name} ok`);
    } catch (error) {
      refused += 1;
      log.push(`${step} ${name} refused ${reason(error)}`);
    }
    await check(`step ${step} (${name})`);
  }
  // Drain (review 5): follow what "Not yet paid" shows, and carry every claim to its payment,
  // until nothing changes. Settlements leaving after the pay month are cancelled: their payout
  // month is outside this story. Then every payable row is paid.
  const attempt = async (work: () => Promise<unknown>, label = '') => {
    try {
      await work();
    } catch (error) {
      // A refusal: the next round sees the new state (recorded in the trace).
      log.push(`  refused ${label}: ${reason(error)}`);
    }
  };
  const liveRuns = async (statuses: string[]) => [
    ...(await runsOf('regular', statuses)),
    ...(await runsOf('supplementary', statuses)),
  ];
  const supplementary = async () => {
    const [draft] = await runsOf('supplementary', ['draft']);
    if (draft) return draft.id;
    const run = await prep((x) =>
      createRun(x, {
        payGroupId: k.st.team.payGroupId,
        kind: 'supplementary',
        month: '2027-01',
        label: `Drain ${++ref}`,
        payDate: '2027-01-28',
      }),
    );
    await includeListed(db, k.st.preparer, run.id);
    return run.id;
  };
  /** Whether a locked run has paid this person January in full. */
  const paidTheMonthAlready = async (personId: string) => {
    const [found] = await db
      .select({ id: payrollRunPeople.id })
      .from(payrollRunPeople)
      .innerJoin(payrollRuns, eq(payrollRuns.id, payrollRunPeople.runId))
      .where(
        and(
          eq(payrollRunPeople.personId, personId),
          eq(payrollRuns.payGroupId, k.st.team.payGroupId),
          eq(payrollRuns.periodFrom, '2027-01-01'),
          inArray(payrollRuns.status, ['locked', 'paid']),
          eq(payrollRunPeople.mode, 'full'),
          ne(payrollRunPeople.state, 'excluded'),
        ),
      );
    return found !== undefined;
  };
  const signature = async () =>
    JSON.stringify([
      (await db.select().from(bonusRunPeople).where(eq(bonusRunPeople.runId, k.bonusRunId))).map(
        (r) => [r.id, r.claimRunPersonId, r.claimSettlementId, r.paidRunId],
      ),
      (await settlementsIn(['draft', 'verifying', 'verified', 'approved', 'paid'])).map((s) => [
        s.id,
        s.status,
        s.resultStatus,
      ]),
      (await liveRuns(['draft', 'verifying', 'approving', 'approved', 'locked', 'paid'])).map(
        (r) => [r.id, r.status],
      ),
    ]);
  // A blocker that is cleared before the drain (review 6), so the recompute path is taken: a
  // leaver in the pay month whose compute failed (an unreadable recovery amount), the cause then
  // removed by hand. The drain must recompute it, approve it and get it paid.
  const recomputedOk = new Set<string>();
  let probe: string | null = null;
  // Plain employees first (no held pay, no manager login), so the probe's own path is simple.
  for (const key of ['bala', 'asha', 'head', 'lead', 'director', 'dev'] as const) {
    if (probe) break;
    const hasOpen = (await settlementsIn(['draft', 'verifying', 'verified', 'approved'])).some(
      (s) => s.personId === P(key),
    );
    if (hasOpen) continue;
    // Only someone whose bonus row is unpaid and unclaimed: their row then waits on this draft.
    const [mine] = await db
      .select()
      .from(bonusRunPeople)
      .where(and(eq(bonusRunPeople.runId, k.bonusRunId), eq(bonusRunPeople.personId, P(key))));
    if (!mine || mine.paidRunId || mine.claimRunPersonId || mine.claimSettlementId) continue;
    let id: string | null = null;
    await attempt(async () => {
      id = await k.open(key, '2027-01-20');
    });
    if (!id) continue;
    const opened = id as string;
    const [row] = await db.select().from(settlements).where(eq(settlements.id, opened));
    if (row!.resultStatus !== 'ok') {
      await attempt(() =>
        prep((x) => cancelSettlement(x, { id: opened, reason: 'Drain: probe not ok.' })),
      );
      continue;
    }
    await prep((x) =>
      addRecovery(x, {
        id: opened,
        label: 'Invented advance',
        amountPaise: 100_000n,
        type: 'advance',
      }),
    );
    await k.t.client.pool.query(
      `update settlement_recoveries set amount_enc = 'not a sealed value' where settlement_id = $1`,
      [opened],
    );
    const failed = await prep((x) => recomputeSettlement(x, { id: opened }));
    expect(failed.resultStatus).toBe('failed');
    await k.t.client.pool.query(`delete from settlement_recoveries where settlement_id = $1`, [
      opened,
    ]);
    probe = opened;
  }
  let last = '';
  for (let round = 0; round < 15; round += 1) {
    const view = await prep((x) => getBonusRun(x, { runId: k.bonusRunId }));
    log.push(
      `drain ${round}: ` +
        view.unpaid
          .map(
            (u) =>
              `${keyOf.get(u.personId)}=` +
              (u.claim?.kind === 'run'
                ? `run(${u.claim.runKind} ${u.claim.runStatus}${u.claim.held ? ' held' : ''})`
                : u.claim
                  ? `settlement(${u.claim.kind === 'settlement' ? u.claim.status : '?'})`
                  : (u.action ?? u.cannot)),
          )
          .join(' ') +
        ' | runs ' +
        (await liveRuns(['draft', 'verifying', 'approving', 'approved', 'locked']))
          .map((r) => `${r.kind}:${r.status}`)
          .join(' '),
    );
    for (const u of view.unpaid) {
      const id = u.settlementId;
      if (u.action === 'compute_settlement' && id)
        await attempt(() => prep((x) => recomputeSettlement(x, { id })));
      if (u.action === 'reopen_settlement' && id) {
        const [st] = await db.select().from(settlements).where(eq(settlements.id, id));
        if (st!.status === 'approved')
          await attempt(() => prep((x) => reopenSettlement(x, { id, reason: 'Drain step.' })));
        else
          await attempt(() =>
            as(k.st, st!.status === 'verifying' ? k.st.verifier : k.st.approver, (x) =>
              sendBackSettlement(x, { id, comment: 'Drain step.' }),
            ),
          );
      }
      // Blocked: open it and compute again (its blocker may have been cleared); cancel it only
      // if it is still not ok (review 6).
      if (u.cannot === 'settlement_blocked' && id) {
        await attempt(() => prep((x) => recomputeSettlement(x, { id })));
        const [st] = await db.select().from(settlements).where(eq(settlements.id, id));
        if (st!.resultStatus === 'ok') recomputedOk.add(id);
        else
          await attempt(() =>
            prep((x) => cancelSettlement(x, { id, reason: 'Drain: still blocked.' })),
          );
      }
      if (u.action === 'include_in_pay_month_run') {
        const [regular] = await runsOf('regular', ['draft', 'approved']);
        if (regular?.status === 'approved')
          await attempt(() => k.sendBack(regular.id, 'Drain: put a person back.'));
        if (regular)
          await attempt(() =>
            prep((x) => includePerson(x, { runId: regular.id, personId: u.personId })),
          );
      }
      if (u.action === 'supplementary_run') {
        const runId = await supplementary();
        // Listed there as left out: HR includes them, unless a locked run has paid them the month
        // (then they are added to the next run). Else HR adds them for one-off payments.
        const [row] = await db
          .select({ state: payrollRunPeople.state })
          .from(payrollRunPeople)
          .where(and(eq(payrollRunPeople.runId, runId), eq(payrollRunPeople.personId, u.personId)));
        if (row?.state !== 'excluded')
          await attempt(() => prep((x) => addOneOffPeople(x, { runId, personIds: [u.personId] })));
        else if (!(await paidTheMonthAlready(u.personId)))
          await attempt(() => prep((x) => includePerson(x, { runId, personId: u.personId })));
      }
      // pay_month_run, settlement_run_locked and claims: the runs below carry them.
    }
    // Claims by settlements reach payment: drafts leaving in the pay month are approved, later
    // leavers cancelled (an approved later leaver is reopened first).
    for (const s of await settlementsIn(['approved']))
      if (s.lastWorkingDay > '2027-01-31')
        await attempt(() => prep((x) => reopenSettlement(x, { id: s.id, reason: 'Drain step.' })));
    for (const s of await settlementsIn(['draft']))
      await attempt(() =>
        s.lastWorkingDay > '2027-01-31'
          ? prep((x) => cancelSettlement(x, { id: s.id, reason: 'Drain: later leaver.' }))
          : k.approveSettlement(s.id),
      );
    // Runs: holds in a draft regular run lifted; the regular run created; held pay released in
    // a supplementary run once the regular run is locked; everything approved, locked, paid.
    for (const run of await runsOf('regular', ['draft'])) {
      const holds = await db
        .select()
        .from(payrollHolds)
        .where(
          and(
            eq(payrollHolds.runId, run.id),
            inArray(payrollHolds.status, ['pending', 'approved']),
          ),
        );
      for (const h of holds) await attempt(() => prep((x) => liftHold(x, h.id)));
    }
    if (
      (await runsOf('regular', ['draft', 'verifying', 'approving', 'approved', 'locked', 'paid']))
        .length === 0
    )
      await attempt(() => k.regularRun('2027-01'));
    const releasable = await stableHolds();
    // An approved settlement after the regular run is locked: a supplementary run carries it.
    if (
      (await settlementsIn(['approved'])).length > 0 &&
      (await runsOf('regular', ['locked', 'paid'])).length > 0
    )
      await attempt(() => supplementary());
    if (releasable.length > 0 && (await runsOf('regular', ['locked', 'paid'])).length > 0) {
      const runId = await supplementary();
      for (const h of releasable)
        await attempt(() => prep((x) => selectRelease(x, { runId, holdId: h.id })));
    }
    for (const run of await liveRuns(['draft'])) {
      await attempt(() => k.approveThrough(run.id), `approve ${run.kind}`);
      // A run holding someone another locked run has since paid is refused: they are left out, as
      // its check says, with any held pay chosen for them taken off first.
      const { checks } = await prep((x) => runChecks(x, { runId: run.id }));
      const twice = checks.find((c) => c.key === 'month_already_paid')?.items ?? [];
      const ids = twice
        .map((i) => i.personId!)
        .sort((a, b) => (keyOf.get(a)! < keyOf.get(b)! ? -1 : 1));
      for (const personId of ids) {
        await attempt(
          () => prep((x) => unselectRelease(x, { runId: run.id, personId })),
          'take off held pay',
        );
        await attempt(
          () =>
            prep((x) =>
              excludePerson(x, { runId: run.id, personId, reason: 'Paid by another run.' }),
            ),
          'leave out the paid',
        );
      }
      // A run with nobody in it can go no further: HR cancels it, as the check says.
      const [now] = await db
        .select({ status: payrollRuns.status })
        .from(payrollRuns)
        .where(eq(payrollRuns.id, run.id));
      const left = await db
        .select({ state: payrollRunPeople.state })
        .from(payrollRunPeople)
        .where(eq(payrollRunPeople.runId, run.id));
      if (
        run.kind === 'supplementary' &&
        now!.status === 'draft' &&
        left.every((r) => r.state === 'excluded')
      )
        await attempt(() => prep((x) => cancelRun(x, { runId: run.id })), 'cancel the empty');
    }
    // A refused lock is followed by what its message says (review 7): the run goes back, and when
    // it refused `releaseHeldPay` the held pay is chosen for release in that same run; every other
    // refusal is cleared by the steps above in the next round (holds lifted, settlements approved,
    // the run computed again).
    for (const run of await liveRuns(['approved'])) {
      let refusal: string | null = null;
      try {
        await k.lock(run.id);
      } catch (error) {
        refusal = reason(error);
        log.push(`  refused lock ${run.kind}: ${refusal}`);
      }
      if (refusal === null) continue;
      await attempt(() => k.sendBack(run.id, 'Drain: lock refused.'), `send back ${run.kind}`);
      if (refusal.includes('releaseHeldPay'))
        for (const h of await stableHolds())
          await attempt(
            () => prep((x) => selectRelease(x, { runId: run.id, holdId: h.id })),
            `release into ${run.kind}`,
          );
    }
    for (const run of await liveRuns(['locked']))
      await attempt(() => k.pay(run.id, '2027-01-28', `FNR-${++ref}`), `pay ${run.kind}`);
    await check(`drain ${round}`);
    const now = await signature();
    if (now === last) break;
    last = now;
  }
  // The recompute path was taken and paid (the probe at least, when one could be opened).
  const paidAfterRecompute = (await settlementsIn(['paid'])).filter((s) =>
    recomputedOk.has(s.id),
  ).length;
  console.info(
    `[claims-random] seed ${seed}: probe ${probe ? 'opened' : 'not possible'}, ` +
      `${recomputedOk.size} blocked drafts ok after recompute, ${paidAfterRecompute} of them paid`,
  );
  if (probe) {
    expect(recomputedOk.has(probe), `seed ${seed}: probe recomputed`).toBe(true);
    expect(paidAfterRecompute, `seed ${seed}: paid after a recompute`).toBeGreaterThan(0);
  }
  const finalView = await prep((x) => getBonusRun(x, { runId: k.bonusRunId }));
  // Nobody in this story leaves before the pay month, so every payable row must end paid (a former
  // employee is paid after exit since WP-39: never a terminal reason).
  const stuck = finalView.unpaid;
  const storyOnly = log.filter((l) => /^\d/.test(l));
  console.info(
    `[claims-random] seed ${seed} story ${createHash('sha256').update(storyOnly.join('\n')).digest('hex').slice(0, 12)} ` +
      `trace ${createHash('sha256').update(log.join('\n')).digest('hex').slice(0, 12)}`,
  );
  if (process.env.CLAIMS_LOG || stuck.length > 0)
    console.info(`[claims-random] seed ${seed} trace:\n${log.join('\n')}`);
  expect(
    stuck.map((u) => `${keyOf.get(u.personId)}: ${u.claim?.kind ?? u.cannot ?? u.action}`),
    `seed ${seed}: rows left unpaid after the drain`,
  ).toEqual([]);

  // The sequence did real work, not only refusals.
  const end = await db
    .select()
    .from(bonusRunPeople)
    .where(
      and(
        eq(bonusRunPeople.runId, k.bonusRunId),
        ne(bonusRunPeople.outcome, 'excluded'),
        eq(bonusRunPeople.settledElsewhere, false),
      ),
    );
  const paidRuns = await db
    .select({ id: payrollRuns.id })
    .from(payrollRuns)
    .where(and(eq(payrollRuns.payGroupId, k.st.team.payGroupId), eq(payrollRuns.status, 'paid')));
  console.info(
    `[claims-random] seed ${seed}: ${done} steps done, ${refused} refused; ` +
      `${end.filter((r) => r.paidRunId).length}/${end.length} rows paid, ` +
      `${end.filter((r) => !r.paidRunId && (r.claimRunPersonId || r.claimSettlementId)).length} claimed, ` +
      `${paidRuns.length} runs paid, ${(await settlementsIn(['paid'])).length} settlements paid`,
  );
  if (steps > 0) expect(done).toBeGreaterThan(steps / 4);
  else expect(probe, 'the probe runs in a story with no random steps').not.toBeNull();
  // The end state by person and kind, never by id (ids differ between two databases).
  const final = [
    ...end
      .map(
        (r) =>
          `${keyOf.get(r.personId) ?? 'other'} ${r.paidRunId ? 'paid' : 'unpaid'} ` +
          (r.claimRunPersonId ? 'run' : r.claimSettlementId ? 'settlement' : 'none'),
      )
      .sort(),
    ...(
      await settlementsIn(['draft', 'verifying', 'verified', 'approved', 'paid', 'cancelled'])
    ).map((s) => `${keyOf.get(s.personId)} ${s.lastWorkingDay} ${s.status}`),
    ...(
      await liveRuns(['draft', 'verifying', 'approving', 'approved', 'locked', 'paid', 'cancelled'])
    ).map((r) => `${r.kind} ${r.status}`),
  ];
  // What each person was paid, in paise, by every paid run (net, and the bonus lines) and by every
  // paid settlement: a divergence in money alone shows here (review 8).
  const money: string[] = [];
  for (const run of await liveRuns(['paid']))
    for (const p of await locked(run.id))
      money.push(
        `${keyOf.get(p.personId) ?? 'other'} ${run.kind} ${p.mode} ${p.state} net ${p.totals.net} bonus ` +
          p.lines
            .filter((l) => l.code.startsWith('oneoff.src.bonus.'))
            .map((l) => `${l.code.replace(/^oneoff\.src\./, '')}=${String(l.amount)}`)
            .join(','),
      );
  for (const s of await settlementsIn(['paid'])) {
    const result = await withScope(db, systemActor(k.t.orgId), (x) => resultOf(x, s));
    money.push(
      `${keyOf.get(s.personId)} settlement net ${String(result?.engine.totals.net ?? '')}`,
    );
  }
  // Sorted: a run returns its people in no fixed order; the amounts are what is compared.
  final.push(...money.sort());
  return { log, final };
}

async function openStory(prefix: string): Promise<Kit> {
  const k = await startClaimsStory(prefix);
  await as(k.st, k.st.approver, (s) => approveBonusRun(s, { runId: k.bonusRunId }));
  k.setClock('2027-01-28');
  await k.closeMonth('2026-12-26', '2027-01-25');
  return k;
}

describe.skipIf(!gate.available)('bonus claims under a random sequence (database)', () => {
  let k: Kit;

  beforeAll(async () => {
    k = await openStory('FNR');
  }, 900_000);

  afterAll(async () => {
    pinAllClocks(null);
    await k?.t.drop();
  });

  it(`keeps every bonus row paid at most once and never lost (${STEPS} steps, seed ${SEED})`, async () => {
    await runStory(k, STEPS, SEED);
  }, 3_600_000);
});

// Review 7: the seed alone decides the story. Two fresh databases, the same seed: the same steps
// with the same outcomes, the same drain trace and the same end state.
describe.skipIf(!gate.available)('the same seed tells the same story (database)', () => {
  const kits: Kit[] = [];

  beforeAll(async () => {
    kits.push(await openStory('FNS'));
    kits.push(await openStory('FNT'));
  }, 1_800_000);

  afterAll(async () => {
    pinAllClocks(null);
    for (const k of kits) await k.t.drop();
  });

  it('runs one seed twice and compares the logs and the end state', async () => {
    const steps = Number(process.env.CLAIMS_TWICE_STEPS ?? 120);
    const first = await runStory(kits[0]!, steps, SEED);
    const second = await runStory(kits[1]!, steps, SEED);
    expect(second.log).toEqual(first.log);
    expect(second.final).toEqual(first.final);
  }, 3_600_000);
});

describe.skipIf(!gate.available)(
  'the drain recomputes a blocked draft whose blocker was cleared (database)',
  () => {
    let k: Kit;

    beforeAll(async () => {
      k = await openStory('FNQ');
    }, 900_000);

    afterAll(async () => {
      pinAllClocks(null);
      await k?.t.drop();
    });

    it('opens the probe, recomputes it in the drain and gets it paid (no random steps)', async () => {
      await runStory(k, 0, 0);
    }, 3_600_000);
  },
);
