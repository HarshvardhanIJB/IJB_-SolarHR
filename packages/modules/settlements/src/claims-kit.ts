import { and, eq } from '@solarhr/db/orm';
import { bonusRunPeople, payrollRunPeople, settlements } from '@solarhr/db';
import { systemActor, withScope } from '@solarhr/core';
import { createSeededTestDatabase, type SeededTestDatabase } from '@solarhr/core/testing';
import { periodsFor, preCloseChecks } from '@solarhr/module-period-close';
import {
  approveRun,
  createRun,
  getVariance,
  lockRun,
  markReviewed,
  queueCompute,
  recordPayment,
  runComputeSweep,
  sendBackRun,
  sendForVerification as sendRun,
  verifyRun,
} from '@solarhr/module-payroll-run';
import { ruleRepository } from '@solarhr/module-rules';
import type { RuleVersion } from '@solarhr/rules';
import { demoSettlementPolicy } from './demo-policy';
import {
  approveSettlement,
  createBonusRun,
  sendBonusRun,
  sendForVerification,
  startSettlement,
  verifySettlement,
} from './index';
import {
  addBank,
  as,
  at,
  closeAttendancePeriod,
  lockAugust,
  pinAllClocks,
  seedSettlementsForTest,
  startStory,
  type Story,
} from './testing';

/*
 * Test kit for the bonus claim stories (review 3 of WP-37; tests only). The invented payroll team
 * with August, September and October 2026 locked and paid (Dev's August pay held), a company policy
 * whose bonus year is the calendar year (so the 2026 bonus is paid in January 2027, inside a seeded
 * tax year), and the 2026 bonus run created and sent for approval. Every date is fixed.
 */

export type TeamKey = 'director' | 'head' | 'lead' | 'asha' | 'bala' | 'chetan' | 'dev';

export interface Kit {
  t: SeededTestDatabase;
  st: Story;
  bonusRunId: string;
  setClock(date: string): void;
  now(): Date;
  person(key: TeamKey): string;
  compute(runId: string): Promise<void>;
  approveThrough(runId: string): Promise<void>;
  lock(runId: string): Promise<unknown>;
  sendBack(runId: string, comment: string): Promise<unknown>;
  pay(runId: string, paidOn: string, ref: string): Promise<unknown>;
  closeMonth(from: string, to: string, holidays?: string[]): Promise<void>;
  regularRun(month: string): Promise<string>;
  open(key: TeamKey, lastWorkingDay: string): Promise<string>;
  approveSettlement(id: string): Promise<void>;
  /** The bonus row of a person in the kit's bonus run, with its claim and payment. */
  bonusRow(key: TeamKey): Promise<{
    id: string;
    claim: 'none' | 'settlement' | 'run';
    settlementId: string | null;
    runId: string | null;
    paidRunId: string | null;
  }>;
}

export async function startClaimsStory(prefix: string): Promise<Kit> {
  const t = await createSeededTestDatabase();
  await seedSettlementsForTest(t);
  const db = t.client.db;
  const demo = demoSettlementPolicy();
  await withScope(db, systemActor(t.orgId), (s) =>
    ruleRepository(s).saveVersion({ ...demo, effectiveTo: '2025-12-31' } as RuleVersion),
  );
  await withScope(db, systemActor(t.orgId), (s) =>
    ruleRepository(s).saveVersion({
      ...demo,
      id: `${demo.packKey}:test:calendar-year`,
      effectiveFrom: '2026-01-01',
      changeNote: 'Invented test policy: bonus year is the calendar year.',
      values: { ...demo.values, bonus_year_start_month: { kind: 'count', value: '1' } },
    } as RuleVersion),
  );
  const st = await startStory(t, { prefix });
  await lockAugust(st);
  let clock = at('2026-09-28');
  pinAllClocks(clock);

  const kit: Kit = {
    t,
    st,
    bonusRunId: '',
    setClock(date) {
      clock = at(date);
      pinAllClocks(clock);
    },
    now: () => clock,
    person: (key) => st.team.fx.persons[key],
    async compute(runId) {
      await as(st, st.preparer, (s) => queueCompute(s, { runId }, { now: clock }));
      const swept = await runComputeSweep(db, { now: clock });
      if (swept.failed > 0) throw new Error(`compute failed (${swept.failed})`);
    },
    async approveThrough(runId) {
      await kit.compute(runId);
      await as(st, st.preparer, (s) => sendRun(s, { runId }));
      const variance = await as(st, st.verifier, (s) => getVariance(s, { runId }));
      const flagged = variance.people.filter((p) => p.flagged).map((p) => p.personId);
      if (flagged.length)
        await as(st, st.verifier, (s) => markReviewed(s, { runId, personIds: flagged }));
      await as(st, st.verifier, (s) => verifyRun(s, { runId }));
      await as(st, st.approver, (s) => approveRun(s, { runId }));
    },
    lock: (runId) => as(st, st.preparer, (s) => lockRun(s, { runId })),
    sendBack: (runId, comment) => as(st, st.preparer, (s) => sendBackRun(s, { runId, comment })),
    pay: (runId, paidOn, ref) =>
      as(st, st.verifier, (s) =>
        recordPayment(s, { runId, paidOn, bankReference: ref }, { now: clock }),
      ),
    async closeMonth(from, to, holidays = []) {
      try {
        await closeAttendancePeriod(t, st.team, { from, to, holidays, now: clock });
      } catch (error) {
        const [period] = await as(st, st.team.hr, (s) =>
          periodsFor(s, { legalEntityId: st.team.fx.entityId, from, to: from }),
        );
        const checks = await as(st, st.team.hr, (s) =>
          preCloseChecks(s, { periodId: period!.id }, { now: clock }),
        );
        throw new Error(
          `${String(error)}: ${JSON.stringify(checks.checks.filter((c) => c.blocking && c.count > 0))}`,
          { cause: error },
        );
      }
    },
    async regularRun(month) {
      const run = await as(st, st.preparer, (s) =>
        createRun(s, { payGroupId: st.team.payGroupId, kind: 'regular', month }),
      );
      return run.id;
    },
    async open(key, lastWorkingDay) {
      const row = await as(st, st.preparer, (s) =>
        startSettlement(s, {
          personId: st.team.fx.persons[key],
          lastWorkingDay,
          reason: 'resignation',
          noticeServedDays: 30,
          noticeRequiredDays: 30,
        }),
      );
      return row.id;
    },
    async approveSettlement(id) {
      await as(st, st.preparer, (s) => sendForVerification(s, { id }));
      await as(st, st.verifier, (s) => verifySettlement(s, { id }));
      await as(st, st.approver, (s) => approveSettlement(s, { id }));
    },
    async bonusRow(key) {
      const [row] = await db
        .select()
        .from(bonusRunPeople)
        .where(
          and(
            eq(bonusRunPeople.runId, kit.bonusRunId),
            eq(bonusRunPeople.personId, st.team.fx.persons[key]),
          ),
        );
      let runId: string | null = null;
      if (row!.claimRunPersonId) {
        const [rp] = await db
          .select({ runId: payrollRunPeople.runId })
          .from(payrollRunPeople)
          .where(eq(payrollRunPeople.id, row!.claimRunPersonId));
        runId = rp!.runId;
      }
      return {
        id: row!.id,
        claim: row!.claimRunPersonId ? 'run' : row!.claimSettlementId ? 'settlement' : 'none',
        settlementId: row!.claimSettlementId,
        runId,
        paidRunId: row!.paidRunId,
      };
    },
  };

  // September and October 2026, locked and paid.
  await kit.closeMonth('2026-08-26', '2026-09-25');
  await addBank(
    st,
    'dev',
    7,
    [...st.prefix].reduce((a, c) => a + c.charCodeAt(0), 0),
  );
  const sep = await kit.regularRun('2026-09');
  await kit.approveThrough(sep);
  await kit.lock(sep);
  await kit.pay(sep, '2026-09-28', `${prefix}-SEP`);
  kit.setClock('2026-10-28');
  await kit.closeMonth('2026-09-26', '2026-10-25', ['2026-10-02']);
  const oct = await kit.regularRun('2026-10');
  await kit.approveThrough(oct);
  await kit.lock(oct);
  await kit.pay(oct, '2026-10-28', `${prefix}-OCT`);

  // The 2026 bonus run (ex-gratia for the team above the eligibility wage), paid in January 2027.
  kit.setClock('2027-01-05');
  const bonus = await as(st, st.preparer, (s) =>
    createBonusRun(
      s,
      {
        legalEntityId: st.team.fx.entityId,
        yearOf: '2026-06-01',
        ratePercent: '8.33',
        exGratia: true,
        payMonth: '2027-01-01',
      },
      { now: clock },
    ),
  );
  kit.bonusRunId = bonus.id;
  await as(st, st.preparer, (s) => sendBonusRun(s, { runId: bonus.id }));
  return kit;
}

/** The settlement rows of a person (tests only). */
export async function settlementsOf(kit: Kit, key: TeamKey) {
  return kit.t.client.db
    .select()
    .from(settlements)
    .where(eq(settlements.personId, kit.person(key)));
}
