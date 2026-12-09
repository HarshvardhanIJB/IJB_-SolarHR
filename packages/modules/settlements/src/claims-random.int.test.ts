import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, inArray, ne } from '@solarhr/db/orm';
import {
  bonusRunPeople,
  bonusRuns,
  employments,
  payrollHolds,
  payrollRuns,
  settlements,
} from '@solarhr/db';
import { systemActor, withScope } from '@solarhr/core';
import { databaseTestGate } from '@solarhr/core/testing';
import { decide } from '@solarhr/module-payroll-outputs/testing';
import {
  addOneOffPeople,
  createRun,
  excludePerson,
  includePerson,
  liftHold,
  releasableHolds,
  requestHold,
  runPeopleLocked,
  selectRelease,
  type LockedPerson,
} from '@solarhr/module-payroll-run';
import { startClaimsStory, type Kit, type TeamKey } from './claims-kit';
import { delegated } from './context';
import {
  approveBonusRun,
  cancelSettlement,
  getBonusRun,
  recomputeSettlement,
  reopenSettlement,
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

describe.skipIf(!gate.available)('bonus claims under a random sequence (database)', () => {
  let k: Kit;

  beforeAll(async () => {
    k = await startClaimsStory('FNR');
    await as(k.st, k.st.approver, (s) => approveBonusRun(s, { runId: k.bonusRunId }));
    k.setClock('2027-01-28');
    await k.closeMonth('2026-12-26', '2027-01-25');
  }, 900_000);

  afterAll(async () => {
    pinAllClocks(null);
    await k?.t.drop();
  });

  it(`keeps every bonus row paid at most once and never lost (${STEPS} steps, seed ${SEED})`, async () => {
    const db = k.t.client.db;
    const random = generator(SEED);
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
        );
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
        );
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
      supplementary: async () =>
        prep((x) =>
          createRun(x, {
            payGroupId: k.st.team.payGroupId,
            kind: 'supplementary',
            month: '2027-01',
            label: `Random ${++ref}`,
            payDate: '2027-01-28',
          }),
        ),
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
          );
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
        const h = pick(await prep((x) => releasableHolds(x, { payGroupId: k.st.team.payGroupId })));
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
    const hasBonus = (p: LockedPerson) =>
      p.lines.some((l) => l.code.startsWith('oneoff.src.bonus.'));
    const resultCache = new Map<string, boolean>();
    async function payments(): Promise<Map<string, number>> {
      const count = new Map<string, number>();
      const add = (personId: string) => count.set(personId, (count.get(personId) ?? 0) + 1);
      const paidRuns = await db
        .select({ id: payrollRuns.id })
        .from(payrollRuns)
        .where(
          and(eq(payrollRuns.payGroupId, k.st.team.payGroupId), eq(payrollRuns.status, 'paid')),
        );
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

    let done = 0;
    let refused = 0;
    for (let step = 1; step <= STEPS; step += 1) {
      const name = pick(names)!;
      try {
        await events[name]!();
        done += 1;
      } catch {
        refused += 1;
      }
      const label = `step ${step} (${name})`;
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
      for (const r of rows)
        expect(!!r.claimRunPersonId && !!r.claimSettlementId, label).toBe(false);
      // No row is paid twice, and a row marked paid was paid once.
      const paid = await payments();
      for (const r of rows) {
        const n = paid.get(r.personId) ?? 0;
        expect(n, `${label}: ${keyOf.get(r.personId)} paid ${n} times`).toBeLessThanOrEqual(1);
        expect(r.paidRunId !== null, `${label}: ${keyOf.get(r.personId)} marked paid`).toBe(
          n === 1,
        );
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
      }
      const [bonus] = await db.select().from(bonusRuns).where(eq(bonusRuns.id, k.bonusRunId));
      expect(bonus!.status === 'paid', label).toBe(rows.every((r) => r.paidRunId !== null));
    }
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
      `[claims-random] seed ${SEED}: ${done} steps done, ${refused} refused; ` +
        `${end.filter((r) => r.paidRunId).length}/${end.length} rows paid, ` +
        `${end.filter((r) => !r.paidRunId && (r.claimRunPersonId || r.claimSettlementId)).length} claimed, ` +
        `${paidRuns.length} runs paid, ${(await settlementsIn(['paid'])).length} settlements paid`,
    );
    expect(done).toBeGreaterThan(STEPS / 4);
  }, 3_600_000);
});
