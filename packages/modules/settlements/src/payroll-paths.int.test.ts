import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, inArray } from '@solarhr/db/orm';
import { bonusRunPeople, bonusRuns, employments, settlements } from '@solarhr/db';
import { systemActor, withScope } from '@solarhr/core';
import {
  databaseTestGate,
  createSeededTestDatabase,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { employmentFactsList } from '@solarhr/module-compensation';
import {
  addOneOffPeople,
  approveRun,
  createPayGroup,
  createRun,
  excludePerson,
  getPersonSheet,
  getVariance,
  liftHold,
  listRunPeople,
  lockRun,
  markReviewed,
  queueCompute,
  recordPayment,
  releasableHolds,
  requestHold,
  runComputeSweep,
  runPeopleLocked,
  savePayGroupSettings,
  selectRelease,
  sendBackRun,
  sendForVerification as sendRun,
  verifyRun,
} from '@solarhr/module-payroll-run';
import { includeListed } from '@solarhr/module-payroll-run/testing';
import { periodsFor, preCloseChecks } from '@solarhr/module-period-close';
import { ruleRepository } from '@solarhr/module-rules';
import type { RuleVersion } from '@solarhr/rules';
import { delegated } from './context';
import { demoSettlementPolicy } from './demo-policy';
import { storedOf } from './settlements';
import {
  approveBonusRun,
  approveSettlement,
  bonusPayerOf,
  cancelSettlement,
  createBonusRun,
  getBonusRun,
  getSettlement,
  getSettlementFigures,
  reopenSettlement,
  sendBonusRun,
  sendForVerification,
  setHold,
  startSettlement,
  statementData,
  verifySettlement,
} from './index';
import {
  addBank,
  as,
  at,
  closeAttendancePeriod,
  decide,
  lockAugust,
  pinAllClocks,
  seedSettlementsForTest,
  startStory,
  type Story,
} from './testing';

/*
 * The money paths of review findings 3, 5 and 10, end to end through real payroll runs on the
 * invented payroll team (August locked, Dev's August pay held):
 *  - September: Chetan's approved settlement is on hold and Bala is held inside the regular run;
 *    the run cannot lock until both are excluded; after Chetan's hold is lifted, a supplementary
 *    run of September pays each final month together with the settlement, exactly once.
 *  - October: Dev leaves with his August pay still held; the October run cannot lock until it
 *    releases that pay; then it is paid once and the statement's "paid by payroll" equals the run.
 *  - January 2027: one legal entity, two pay groups, an approved bonus run (the policy's bonus year
 *    is the calendar year for this story, so the pay month stays inside a seeded tax year): paying
 *    the first group's run leaves the bonus run approved and the second group unpaid; paying the
 *    second flips it to paid; nobody is paid twice.
 * Every date is fixed and the clocks are pinned.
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
const REASON = 'Payroll path test';
const SALT = (prefix: string) => [...prefix].reduce((a, c) => a + c.charCodeAt(0), 0);

describe.skipIf(!gate.available)(
  'settlements paid through payroll runs (database)',
  { timeout: 180_000 },
  () => {
    let t: SeededTestDatabase;
    let st: Story;
    let clock: Date;
    const db = () => t.client.db;
    const ids: { chetan?: string; bala?: string; dev?: string; supp?: string; oct?: string } = {};

    const setClock = (date: string) => {
      clock = at(date);
      pinAllClocks(clock);
    };

    async function compute(runId: string) {
      await as(st, st.preparer, (s) => queueCompute(s, { runId }, { now: clock }));
      expect((await runComputeSweep(db(), { now: clock })).failed).toBe(0);
    }

    /** Computed → verified → approved, by different people (the lock is the caller's). */
    async function approveThrough(runId: string) {
      await compute(runId);
      await as(st, st.preparer, (s) => sendRun(s, { runId }));
      const variance = await as(st, st.verifier, (s) => getVariance(s, { runId }));
      const flagged = variance.people.filter((p) => p.flagged).map((p) => p.personId);
      if (flagged.length)
        await as(st, st.verifier, (s) => markReviewed(s, { runId, personIds: flagged }));
      await as(st, st.verifier, (s) => verifyRun(s, { runId }));
      await as(st, st.approver, (s) => approveRun(s, { runId }));
    }

    const lock = (runId: string) => as(st, st.preparer, (s) => lockRun(s, { runId }));
    const sendBack = (runId: string, comment: string) =>
      as(st, st.preparer, (s) => sendBackRun(s, { runId, comment }));
    const pay = (runId: string, paidOn: string, ref: string) =>
      as(st, st.verifier, (s) =>
        recordPayment(s, { runId, paidOn, bankReference: ref }, { now: clock }),
      );

    /** What each run paid a person (own net unless held, plus any released hold), in paise. */
    async function paidTo(runIds: string[], personId: string): Promise<bigint> {
      let total = 0n;
      for (const runId of runIds) {
        const people = await as(st, st.preparer, (s) =>
          runPeopleLocked(delegated(s, ['payroll.run.read', 'payroll.result.read']), { runId }),
        );
        for (const p of people) if (p.personId === personId) total += BigInt(p.payNet);
      }
      return total;
    }

    /** Closes the team's attendance period; a refusal names the blocking checks. */
    async function closeOrExplain(from: string, to: string, holidays: string[] = []) {
      try {
        await closeAttendancePeriod(st.t, st.team, { from, to, holidays, now: clock });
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
    }

    async function approveSettlementFully(id: string) {
      await as(st, st.preparer, (s) => sendForVerification(s, { id }));
      await as(st, st.verifier, (s) => verifySettlement(s, { id }));
      await as(st, st.approver, (s) => approveSettlement(s, { id }));
    }

    const figures = (id: string) =>
      as(st, st.preparer, (s) => getSettlementFigures(s, { id, reason: REASON }));
    const rowOf = async (id: string) =>
      (await db().select().from(settlements).where(eq(settlements.id, id)))[0]!;

    beforeAll(async () => {
      t = await createSeededTestDatabase();
      await seedSettlementsForTest(t);
      // This story's company counts its bonus year by the calendar year (an invented policy version
      // from 1 Jan 2026, otherwise the demo values): the bonus run of 2026 is paid in January 2027.
      const demo = demoSettlementPolicy();
      // End the demo version on 31 Dec 2025 (an approved version's end may only move earlier).
      await withScope(db(), systemActor(t.orgId), (s) =>
        ruleRepository(s).saveVersion({ ...demo, effectiveTo: '2025-12-31' } as RuleVersion),
      );
      await withScope(db(), systemActor(t.orgId), (s) =>
        ruleRepository(s).saveVersion({
          ...demo,
          id: `${demo.packKey}:test:calendar-year`,
          effectiveFrom: '2026-01-01',
          changeNote: 'Invented test policy: bonus year is the calendar year.',
          values: { ...demo.values, bonus_year_start_month: { kind: 'count', value: '1' } },
        } as RuleVersion),
      );
      st = await startStory(t, { prefix: 'FNP' });
      await lockAugust(st);
      setClock('2026-09-28');
    }, 900_000);

    afterAll(async () => {
      pinAllClocks(null);
      await t?.drop();
    });

    it('a held settlement and a leaver held in the run: no lock until both are excluded (review 5)', async () => {
      const open = (person: 'chetan' | 'bala', lastWorkingDay: string) =>
        as(st, st.preparer, (s) =>
          startSettlement(s, {
            personId: st.team.fx.persons[person],
            lastWorkingDay,
            reason: 'resignation',
            noticeServedDays: 30,
            noticeRequiredDays: 30,
          }),
        );
      const chetan = await open('chetan', '2026-09-18');
      const bala = await open('bala', '2026-09-25');
      ids.chetan = chetan.id;
      ids.bala = bala.id;
      expect([chetan.resultStatus, bala.resultStatus]).toEqual(['ok', 'ok']);
      await approveSettlementFully(chetan.id);
      await approveSettlementFully(bala.id);
      await as(st, st.preparer, (s) =>
        setHold(s, {
          id: chetan.id,
          onHold: true,
          reason: 'Clearance from the site store pending.',
        }),
      );
      st.periods.sep = await closeAttendancePeriod(st.t, st.team, {
        from: '2026-08-26',
        to: '2026-09-25',
        now: clock,
      });
      await addBank(st, 'dev', 7, SALT(st.prefix));
      const run = await as(st, st.preparer, (s) =>
        createRun(s, { payGroupId: st.team.payGroupId, kind: 'regular', month: '2026-09' }),
      );
      st.runs.sep = run.id;
      await approveThrough(run.id);
      // Chetan's settlement is held while the run would pay his final month: no lock.
      expect(await refusal(lock(run.id))).toMatch(/errors\.settlements\.heldForRun/);

      // Exclude Chetan; hold Bala's pay inside the run instead.
      await sendBack(run.id, 'Exclude the held leaver.');
      await as(st, st.preparer, (s) =>
        excludePerson(s, {
          runId: run.id,
          personId: st.team.fx.persons.chetan,
          reason: 'Final settlement on hold.',
        }),
      );
      const hold = await as(st, st.preparer, (s) =>
        requestHold(s, {
          runId: run.id,
          personId: st.team.fx.persons.bala,
          reason: 'Leaver: final settlement to follow.',
        }),
      );
      await decide(st, st.approver, 'payroll.hold', hold.id);
      await approveThrough(run.id);
      // A leaver held inside the run would leave the final month unpaid with the settlement: no lock.
      expect(await refusal(lock(run.id))).toMatch(/errors\.settlements\.excludeLeaver/);

      await sendBack(run.id, 'Exclude the leaver instead of holding.');
      await as(st, st.preparer, (s) => liftHold(s, hold.id));
      await as(st, st.preparer, (s) =>
        excludePerson(s, {
          runId: run.id,
          personId: st.team.fx.persons.bala,
          reason: 'Final settlement in a supplementary run.',
        }),
      );
      await approveThrough(run.id);
      await lock(run.id);
      await pay(run.id, '2026-09-28', 'FNP-SEP-001');
      // Neither leaver was paid by the regular run, and neither settlement is paid yet.
      expect(await paidTo([run.id], st.team.fx.persons.chetan)).toBe(0n);
      expect(await paidTo([run.id], st.team.fx.persons.bala)).toBe(0n);
      for (const id of [chetan.id, bala.id]) expect((await rowOf(id)).status).toBe('approved');
    });

    it('after release, a supplementary run pays each final month with its settlement, once (review 5)', async () => {
      await as(st, st.preparer, (s) => setHold(s, { id: ids.chetan!, onHold: false }));
      const supp = await as(st, st.preparer, (s) =>
        createRun(s, {
          payGroupId: st.team.payGroupId,
          kind: 'supplementary',
          month: '2026-09',
          label: 'Final settlements of September',
          payDate: '2026-09-28',
        }),
      );
      ids.supp = supp.id;
      // Both leavers are listed as left out; HR includes them to pay their final month.
      const leavers = [st.team.fx.persons.chetan, st.team.fx.persons.bala];
      const listed = await as(st, st.preparer, (s) => listRunPeople(s, { runId: supp.id }));
      expect(listed.map((p) => p.personId).sort()).toEqual([...leavers].sort());
      expect(listed.map((p) => p.state)).toEqual(['excluded', 'excluded']);
      await includeListed(db(), st.preparer, supp.id, leavers);
      await approveThrough(supp.id);
      await lock(supp.id);
      await pay(supp.id, '2026-09-28', 'FNP-SEP-SUPP');
      // Only the two leavers are in it, each once.
      const people = await as(st, st.preparer, (s) =>
        runPeopleLocked(delegated(s, ['payroll.run.read', 'payroll.result.read']), {
          runId: supp.id,
        }),
      );
      expect(people.map((p) => p.personId).sort()).toEqual(
        [st.team.fx.persons.chetan, st.team.fx.persons.bala].sort(),
      );
      for (const [key, id] of [
        ['chetan', ids.chetan!],
        ['bala', ids.bala!],
      ] as const) {
        const row = await rowOf(id);
        expect(row.status).toBe('paid');
        expect(row.paidRunId).toBe(supp.id);
        const { result } = await figures(id);
        // Across both September runs the person is paid exactly the settlement's payable.
        expect(await paidTo([st.runs.sep!, supp.id], st.team.fx.persons[key])).toBe(
          result!.totals.payable,
        );
        // And the settlement's items are on the supplementary run's lines, once.
        const mine = people.find((p) => p.personId === st.team.fx.persons[key])!;
        for (const item of result!.items.filter((i) => i.kind === 'earning'))
          expect(mine.lines.filter((l) => l.code.endsWith(`.${item.code}`))).toHaveLength(1);
      }
    });

    it('pay held in an earlier month: no lock until the run releases it, then paid once (review 10, N1, N2)', async () => {
      setClock('2026-10-28');
      const dev = await as(st, st.preparer, (s) =>
        startSettlement(s, {
          personId: st.team.fx.persons.dev,
          lastWorkingDay: '2026-10-23',
          reason: 'termination',
          noticeServedDays: 0,
          noticeRequiredDays: 30,
        }),
      );
      ids.dev = dev.id;
      const before = await figures(dev.id);
      expect(before.result!.heldSalary.map((h) => h.periodFrom)).toEqual(['2026-08-01']);
      await approveSettlementFully(dev.id);
      // N1: Asha's settlement is still a draft; she is excluded from the run, which clears it.
      const asha = await as(st, st.preparer, (s) =>
        startSettlement(s, {
          personId: st.team.fx.persons.asha,
          lastWorkingDay: '2026-10-23',
          reason: 'resignation',
          noticeServedDays: 30,
          noticeRequiredDays: 30,
        }),
      );
      // 2 Oct is a holiday of the demo calendar: nobody punches that day.
      await closeOrExplain('2026-09-26', '2026-10-25', ['2026-10-02']);
      const run = await as(st, st.preparer, (s) =>
        createRun(s, { payGroupId: st.team.payGroupId, kind: 'regular', month: '2026-10' }),
      );
      ids.oct = run.id;
      await as(st, st.preparer, (s) =>
        excludePerson(s, {
          runId: run.id,
          personId: st.team.fx.persons.asha,
          reason: 'Final settlement still being prepared.',
        }),
      );
      await approveThrough(run.id);
      // The settlement counts the held August pay as payable: this run must release it.
      expect(await refusal(lock(run.id))).toMatch(/errors\.settlements\.releaseHeldPay/);

      await sendBack(run.id, 'Release the held August pay.');
      const holds = await as(st, st.preparer, (s) =>
        releasableHolds(s, { payGroupId: st.team.payGroupId }),
      );
      const august = holds.find((h) => h.id === st.holdId)!;
      expect(august).toBeTruthy();
      await as(st, st.preparer, (s) => selectRelease(s, { runId: run.id, holdId: august.id }));
      await approveThrough(run.id);

      // N2: a reopen and the lock at the same moment. Both take the settlement's row lock, so exactly
      // one of them goes through and the other sees what it did.
      const reopen = (reason: string) =>
        as(st, st.preparer, (s) => reopenSettlement(s, { id: dev.id, reason }));
      const [reopened, locked] = await Promise.allSettled([
        reopen('Attendance corrected (race test).'),
        lock(run.id),
      ]);
      expect([reopened.status, locked.status].filter((x) => x === 'fulfilled')).toHaveLength(1);
      const codeOf = (r: PromiseSettledResult<unknown>) =>
        r.status === 'rejected' ? String((r.reason as { code?: string }).code ?? r.reason) : '';
      if (reopened.status === 'fulfilled') {
        // The reopen went first: the lock saw a draft settlement and refused.
        expect(codeOf(locked)).toMatch(/openForRun/);
        await approveSettlementFully(dev.id);
        await lock(run.id);
      } else expect(codeOf(reopened)).toMatch(/runLocked/);
      // One after the other: the run is locked with the approved figures, so no reopen.
      expect(await refusal(reopen('Too late: the run is locked.'))).toMatch(
        /errors\.settlements\.runLocked/,
      );
      // The page says so before anyone tries: no Reopen, and the reason.
      const blocked = await as(st, st.preparer, (s) => getSettlement(s, { id: dev.id }));
      expect(blocked.can.reopen).toBe(false);
      expect(blocked.reopenBlocked).toBe('run_locked');
      // N1: the lock went through with Asha's draft settlement, because she is excluded.
      expect((await rowOf(asha.id)).status).toBe('draft');
      await pay(run.id, '2026-10-28', 'FNP-OCT-001');

      const row = await rowOf(dev.id);
      expect(row.status).toBe('paid');
      expect(row.paidRunId).toBe(run.id);
      const { result } = await figures(dev.id);
      const paid = await paidTo([run.id], st.team.fx.persons.dev);
      // October paid his final month and the released August net: exactly the settlement's payable.
      expect(paid).toBe(result!.totals.payable);
      expect(paid).toBe(result!.totals.paidNow + result!.heldSalary[0]!.net);
      // The statement's "paid to you by payroll" figure is what the run paid.
      const statement = await as(st, st.preparer, (s) => statementData(s, row, result!));
      expect(BigInt(statement.payable)).toBe(paid);
      // Paid once: the August hold is no longer releasable, and August knows where it was paid.
      const after = await as(st, st.preparer, (s) =>
        releasableHolds(s, { payGroupId: st.team.payGroupId }),
      );
      expect(after.some((h) => h.id === st.holdId)).toBe(false);
      const aug = await as(st, st.preparer, (s) =>
        runPeopleLocked(delegated(s, ['payroll.run.read', 'payroll.result.read']), {
          runId: st.runs.aug!,
        }),
      );
      expect(aug.find((p) => p.personId === st.team.fx.persons.dev)?.releasedIn?.runId).toBe(
        run.id,
      );
      expect(await paidTo([st.runs.aug!], st.team.fx.persons.dev)).toBe(0n);
      // Asha's settlement was opened in error: cancelling it puts her employment back.
      const cancelled = await as(st, st.preparer, (s) =>
        cancelSettlement(s, { id: asha.id, reason: 'Opened in error (test).' }),
      );
      expect(cancelled.employment).toBe('reopened');
    });

    it('two pay groups, a settlement and a hold: the bonus run is paid once by whoever pays each person (review 3, N4, N5, N6)', async () => {
      setClock('2027-01-10');
      // Split the entity's people for January 2027: Asha's grade in a second pay group.
      const stayers = (['director', 'head', 'lead', 'asha'] as const).map(
        (k) => st.team.fx.persons[k],
      );
      const facts = (
        await as(st, st.team.hr, (s) =>
          employmentFactsList(
            delegated(s, ['compensation.payroll_input.read']),
            '2027-01-15',
            'compensation.payroll_input.read',
          ),
        )
      ).filter((f) => f.legalEntityId === st.team.fx.entityId && stayers.includes(f.personId));
      const ashaGrade = facts.find((f) => f.personId === st.team.fx.persons.asha)!.gradeCode;
      const firstGrades = [...new Set(facts.map((f) => f.gradeCode))].filter(
        (g) => g !== ashaGrade,
      );
      expect(firstGrades.length).toBeGreaterThan(0);
      const settings = (gradeCodes: string[]) => ({
        effectiveFrom: '2027-01-01',
        payDate: { kind: 'last_day' as const },
        attendanceRule: 'period_ending_in_month' as const,
        narrowing: { gradeCodes },
      });
      await as(st, st.team.hr, (s) =>
        savePayGroupSettings(s, {
          payGroupId: st.team.payGroupId,
          settings: settings(firstGrades),
        }),
      );
      const second = await as(st, st.team.hr, (s) =>
        createPayGroup(s, {
          legalEntityId: st.team.fx.entityId,
          code: 'FNP-SECOND',
          name: 'FNP second payroll',
          settings: settings([ashaGrade]),
        }),
      );
      const groupB = facts.filter((f) => f.gradeCode === ashaGrade).map((f) => f.personId);
      const groupA = facts.filter((f) => f.gradeCode !== ashaGrade).map((f) => f.personId);

      // The 2026 bonus run (ex-gratia for the team above the eligibility wage), paid in January.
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
      await as(st, st.preparer, (s) => sendBonusRun(s, { runId: bonus.id }));
      await as(st, st.approver, (s) => approveBonusRun(s, { runId: bonus.id }));
      // N4: an approved bonus run cannot be put back to draft behind the services' back.
      expect(
        await refusal(
          db().update(bonusRuns).set({ status: 'draft' }).where(eq(bonusRuns.id, bonus.id)),
        ),
      ).toMatch(/cannot move from approved to draft/);
      const view = await as(st, st.preparer, (s) =>
        getBonusRun(s, { runId: bonus.id, reveal: { reason: REASON } }),
      );
      const payable = view.register
        .filter(
          (r) =>
            r.outcome !== 'excluded' &&
            (BigInt(r.bonus ?? '0') > 0n || BigInt(r.exGratia ?? '0') > 0n),
        )
        .map((r) => r.personId);
      const payableA = payable.filter((p) => groupA.includes(p));
      // Two people of the first group: one leaves (then stays), one is left out of the run.
      expect(payableA.length).toBeGreaterThan(1);
      const leaverA = payableA[0]!;
      const missedA = payableA[1]!;
      const ashaId = st.team.fx.persons.asha;
      expect(leaverA).toBeTruthy();
      expect(payable).toContain(ashaId);
      // The leavers were paid their 2026 bonus in their settlements.
      for (const key of ['chetan', 'bala', 'dev'] as const)
        expect(view.register.find((r) => r.personId === st.team.fx.persons[key])).toMatchObject({
          outcome: 'excluded',
          exclusion: 'settled',
        });

      setClock('2027-01-28');
      await closeOrExplain('2026-12-26', '2027-01-25');
      const status = async () =>
        (
          await db()
            .select({ status: bonusRuns.status })
            .from(bonusRuns)
            .where(eq(bonusRuns.id, bonus.id))
        )[0]!.status;
      const paidBy = async () =>
        new Map(
          (
            await db()
              .select({ personId: bonusRunPeople.personId, paidRunId: bonusRunPeople.paidRunId })
              .from(bonusRunPeople)
              .where(
                and(eq(bonusRunPeople.runId, bonus.id), inArray(bonusRunPeople.personId, payable)),
              )
          ).map((r) => [r.personId, r.paidRunId]),
        );
      const bonusLines = async (runId: string) => {
        const people = await as(st, st.preparer, (s) =>
          runPeopleLocked(delegated(s, ['payroll.run.read', 'payroll.result.read']), { runId }),
        );
        return new Map(
          people.map((p) => [
            p.personId,
            p.lines.filter((l) => l.code.startsWith('oneoff.src.bonus.')).length,
          ]),
        );
      };
      const sheetHasBonus = async (runId: string, personId: string) =>
        (
          await as(st, st.preparer, (s) =>
            getPersonSheet(delegated(s, ['payroll.result.read']), { runId, personId }),
          )
        ).sections.some((x) => x.lines.some((l) => l.code.startsWith('oneoff.src.bonus.')));

      // N5: a settlement opened before the pay month's run, for an exit after the pay month, pays
      // the bonus; the run leaves it out (one rule on both sides).
      const exit = await as(st, st.preparer, (s) =>
        startSettlement(s, {
          personId: leaverA,
          lastWorkingDay: '2027-02-15',
          reason: 'resignation',
          noticeServedDays: 30,
          noticeRequiredDays: 30,
        }),
      );
      const leaverRow = (
        await db()
          .select({ id: bonusRunPeople.id })
          .from(bonusRunPeople)
          .where(and(eq(bonusRunPeople.runId, bonus.id), eq(bonusRunPeople.personId, leaverA)))
      )[0]!;
      const stored = await withScope(db(), systemActor(t.orgId), async (s) =>
        storedOf(s, await rowOf(exit.id)),
      );
      expect(stored.bonusRows).toContain(leaverRow.id);
      const runA = await as(st, st.preparer, (s) =>
        createRun(s, { payGroupId: st.team.payGroupId, kind: 'regular', month: '2027-01' }),
      );
      // N6: someone left out of the pay month's run.
      await as(st, st.preparer, (s) =>
        excludePerson(s, {
          runId: runA.id,
          personId: missedA,
          reason: 'Paid in a supplementary run.',
        }),
      );
      await approveThrough(runA.id);
      expect(await sheetHasBonus(runA.id, leaverA)).toBe(false);
      await lock(runA.id);
      await pay(runA.id, '2027-01-28', 'FNP-JAN-A');
      let paid = await paidBy();
      for (const p of payable)
        expect(paid.get(p)).toBe(
          groupA.includes(p) && p !== leaverA && p !== missedA ? runA.id : null,
        );
      expect(await status()).toBe('approved');
      // The exit was a mistake, found after the January run was paid: the settlement is cancelled
      // and the bonus it was to pay is now payroll's. A payroll user creates a supplementary run of
      // January and adds the person for one-off payments: the bonus comes with it.
      const cancelled = await as(st, st.preparer, (s) =>
        cancelSettlement(s, { id: exit.id, reason: 'Resignation withdrawn (test).' }),
      );
      expect(cancelled.employment).toBe('reopened');
      const suppA = await as(st, st.preparer, (s) =>
        createRun(s, {
          payGroupId: st.team.payGroupId,
          kind: 'supplementary',
          month: '2027-01',
          label: 'Bonus after a withdrawn resignation, and the person left out',
          payDate: '2027-01-28',
        }),
      );
      // The person left out of January's run is listed as left out; HR includes them.
      const listedA = await as(st, st.preparer, (s) => listRunPeople(s, { runId: suppA.id }));
      expect(listedA.map((p) => [p.personId, p.state])).toEqual([[missedA, 'excluded']]);
      await includeListed(db(), st.preparer, suppA.id, [missedA]);
      await as(st, st.preparer, (s) =>
        addOneOffPeople(s, { runId: suppA.id, personIds: [leaverA] }),
      );
      await approveThrough(suppA.id);
      await lock(suppA.id);
      await pay(suppA.id, '2027-01-28', 'FNP-JAN-A2');
      paid = await paidBy();
      expect(paid.get(leaverA)).toBe(suppA.id);
      expect(paid.get(missedA)).toBe(suppA.id);
      expect(await status()).toBe('approved');

      // Second pay group, Asha's pay held in it (N6): her bonus waits for the release.
      const runB = await as(st, st.preparer, (s) =>
        createRun(s, { payGroupId: second.id, kind: 'regular', month: '2027-01' }),
      );
      const hold = await as(st, st.preparer, (s) =>
        requestHold(s, { runId: runB.id, personId: ashaId, reason: 'Bank details being checked.' }),
      );
      await decide(st, st.approver, 'payroll.hold', hold.id);
      await approveThrough(runB.id);
      await lock(runB.id);
      await pay(runB.id, '2027-01-28', 'FNP-JAN-B');
      paid = await paidBy();
      for (const p of groupB.filter((x) => payable.includes(x)))
        expect(paid.get(p)).toBe(p === ashaId ? null : runB.id);
      expect(await status()).toBe('approved');

      const suppB = await as(st, st.preparer, (s) =>
        createRun(s, {
          payGroupId: second.id,
          kind: 'supplementary',
          month: '2027-01',
          label: 'Released hold',
          payDate: '2027-01-28',
        }),
      );
      await as(st, st.preparer, (s) => selectRelease(s, { runId: suppB.id, holdId: hold.id }));
      await approveThrough(suppB.id);
      await lock(suppB.id);
      await pay(suppB.id, '2027-01-28', 'FNP-JAN-B2');
      paid = await paidBy();
      expect(paid.get(ashaId)).toBe(suppB.id);
      // Everyone payable is paid: now the bonus run is paid.
      expect(await status()).toBe('paid');
      // Nobody paid twice: each payable person's bonus lines are in exactly one run.
      const lines = await Promise.all([runA, suppA, runB, suppB].map((r) => bonusLines(r.id)));
      for (const p of payable)
        expect(lines.map((m) => m.get(p) ?? 0).filter((n) => n > 0)).toHaveLength(1);
    });

    it('a rehire is new service, and a paid settlement takes nothing more (N5, review 3)', async () => {
      // Chetan left on 18 Sep 2026 (paid). Invented rehire into the vacant seat from 1 Feb 2027.
      const chetan = st.team.fx.persons.chetan;
      const [old] = await db()
        .select({ employmentId: settlements.employmentId })
        .from(settlements)
        .where(eq(settlements.id, ids.chetan!));
      const [rehire] = await db()
        .insert(employments)
        .values({
          orgId: t.orgId,
          personId: chetan,
          positionId: st.team.fx.seats.vacant,
          startDate: '2027-02-01',
        })
        .returning({ id: employments.id });
      const payers = await withScope(db(), systemActor(t.orgId), (s) =>
        bonusPayerOf(s, [
          { personId: chetan, employmentId: rehire!.id },
          { personId: chetan, employmentId: old!.employmentId },
        ]),
      );
      // The new employment is new service: payroll takes it. The old one's settlement is paid and
      // can take nothing more (review 3): payroll takes that row too, never the paid settlement.
      expect(payers).toEqual([null, null]);
    });
  },
);
