import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from '@solarhr/db/orm';
import { employments, gratuityAccruals, settlements } from '@solarhr/db';
import { systemActor, withScope } from '@solarhr/core';
import { databaseTestGate } from '@solarhr/core/testing';
import { addDays } from '@solarhr/rules';
import { employmentFactsList } from '@solarhr/module-compensation';
import { continuousServiceStarts, moveSeat } from '@solarhr/module-org';
import { createRun, excludePerson, listRunPeople } from '@solarhr/module-payroll-run';
import { includeListed } from '@solarhr/module-payroll-run/testing';
import { startClaimsStory, settlementsOf, type Kit, type TeamKey } from './claims-kit';
import { SEAL } from './constants';
import { unsealJson } from './context';
import {
  approveBonusRun,
  computeAccrual,
  computeBonusRun,
  getBonusRun,
  gratuityOverview,
  sendBackBonusRun,
  sendBonusRun,
  startSettlement,
} from './index';
import { resultOf } from './settlements';
import { serviceOf } from './service';
import { as, pinAllClocks } from './testing';

/*
 * Seat moves (WP-55) beside settlements. A move gives the live employment row the new seat from the
 * move date and keeps the earlier seat as a closed row naming it: the live row's own start says
 * "in this seat since". Invented people, the claims story (September and October 2026 locked and
 * paid; the 2026 bonus run, a calendar year, paid in January 2027). Each story has its own database,
 * so no test inherits another's state.
 */

const gate = await databaseTestGate();
const refusal = async (promise: PromiseLike<unknown>) => {
  try {
    await promise;
    return 'NOT REFUSED';
  } catch (error) {
    const e = error as { code?: string; message: string };
    return `${e.code ?? ''} ${e.message}`;
  }
};

/** Moves a person to the story's vacant seat (as the system: the move's own approval is WP-55's). */
async function move(k: Kit, key: TeamKey, onDate: string): Promise<string> {
  const employmentId = k.st.team.employments[key];
  await withScope(k.t.client.db, systemActor(k.t.orgId), (s) =>
    moveSeat(s, {
      employmentId,
      toPositionId: k.st.team.fx.seats.vacant,
      onDate,
      reason: 'Promoted (invented, mover test).',
    }),
  );
  return employmentId;
}

/** The first day of the person's employment before any move: the closed seat row's start. */
async function joinedOn(k: Kit, employmentId: string): Promise<string> {
  const [first] = await k.t.client.db
    .select({ start: employments.startDate })
    .from(employments)
    .where(eq(employments.continuedByEmploymentId, employmentId));
  return first!.start;
}

describe.skipIf(!gate.available)(
  'a mover leaves later, and gratuity for a month before the move (database)',
  { timeout: 300_000 },
  () => {
    let k: Kit;
    let live = '';
    let joined = '';
    /** Lata's recorded date of joining: a month after her first seat began, before the move. */
    let doj = '';
    /** "Since when has she served" right after the move, before a date of joining is recorded. */
    let serviceBefore: string | undefined;
    const accrualPeople = async (month: string) => {
      const [row] = await k.t.client.db
        .select()
        .from(gratuityAccruals)
        .where(
          and(
            eq(gratuityAccruals.legalEntityId, k.st.team.fx.entityId),
            eq(gratuityAccruals.month, month),
          ),
        );
      const figures = await withScope(k.t.client.db, systemActor(k.t.orgId), (s) =>
        unsealJson<{ people: { personId: string }[] }>(s, SEAL.accrual, row!.figuresEnc),
      );
      return figures.people.map((p) => p.personId);
    };
    let octoberBefore: string[] = [];

    beforeAll(async () => {
      // The story's own clock (5 January 2027) throughout: nothing here runs it backwards.
      k = await startClaimsStory('FNM');
      // October's provision before anybody moved: Lata is in it.
      await as(k.st, k.st.preparer, (s) =>
        computeAccrual(s, {
          legalEntityId: k.st.team.fx.entityId,
          month: '2026-10-01',
          correction: { reason: 'Mover test: before the move.' },
        }),
      );
      octoberBefore = await accrualPeople('2026-10-01');
      // Lata is promoted to another seat on 16 November 2026.
      live = await move(k, 'lead', '2026-11-16');
      joined = await joinedOn(k, live);
      serviceBefore = (
        await withScope(k.t.client.db, systemActor(k.t.orgId), (s) =>
          serviceOf(s, { personId: k.person('lead'), employmentId: live }, '2027-01-05'),
        )
      )?.start;
      // Her recorded date of joining differs from the first seat's start (review: it must still win).
      doj = addDays(joined, 31);
      const updated = await k.t.client.pool.query(
        `update employment_details set date_of_joining = $2 where employment_id = $1`,
        [live, doj],
      );
      expect(updated.rowCount).toBe(1);
    }, 900_000);

    afterAll(async () => {
      pinAllClocks(null);
      await k?.t.drop();
    });

    it('counts the mover in a gratuity accrual and the overview for a date before the move, once', async () => {
      // Setup check: before the move she is in October's provision (she has a wage as at October).
      expect(octoberBefore.filter((p) => p === k.person('lead'))).toHaveLength(1);
      await as(k.st, k.st.preparer, (s) =>
        computeAccrual(s, {
          legalEntityId: k.st.team.fx.entityId,
          month: '2026-10-01',
          correction: { reason: 'Mover test: after the move.' },
        }),
      );
      // Depends on the fix: after the move, October (a month before it) still lists her, once.
      const after = await accrualPeople('2026-10-01');
      expect(after.filter((p) => p === k.person('lead'))).toHaveLength(1);
      expect([...after].sort()).toEqual([...octoberBefore].sort());
      const overview = await as(k.st, k.st.preparer, (s) =>
        gratuityOverview(s, { asOf: '2026-11-01', legalEntityId: k.st.team.fx.entityId }),
      );
      // Depends on the fix: the overview for 1 November (before the move) lists her, once.
      const lata = overview.rows.filter((r) => r.personId === k.person('lead'));
      expect(lata).toHaveLength(1);
      // Gratuity counts from the recorded date of joining, which lies inside her service.
      expect(lata[0]!.joiningDate).toBe(doj);
    });

    it('settles the mover once on the live row, from her date of joining, with the seat held at exit', async () => {
      // Depends on the fix: a last working day before the move is refused with its reason (before
      // it, the live-row filter found no employment).
      expect(
        await refusal(
          as(k.st, k.st.preparer, (s) =>
            startSettlement(s, {
              personId: k.person('lead'),
              lastWorkingDay: '2026-11-10',
              reason: 'resignation',
              noticeServedDays: 30,
              noticeRequiredDays: 30,
            }),
          ),
        ),
      ).toMatch(/beforeSeatMove/);
      const opened = await as(k.st, k.st.preparer, (s) =>
        startSettlement(s, {
          personId: k.person('lead'),
          lastWorkingDay: '2027-02-15',
          reason: 'resignation',
          noticeServedDays: 30,
          noticeRequiredDays: 30,
        }),
      );
      // Regression guards (they passed before the fix too): the live row, once, computed.
      expect(opened.employmentId).toBe(live);
      expect(opened.resultStatus).toBe('ok');
      expect(await settlementsOf(k, 'lead')).toHaveLength(1);
      // Regression guard: without a recorded date of joining, this module and org's helper agree on
      // the first seat's start.
      const helper = await continuousServiceStarts(k.t.client.db, k.t.orgId, [live]);
      expect(serviceBefore).toBe(joined);
      expect(helper.get(live)).toBe(joined);
      // Depends on the fix (review: the date of joining's bound is the seat start, not the folded
      // start): the recorded date of joining wins for her service and her settlement's service.
      const service = await withScope(k.t.client.db, systemActor(k.t.orgId), (s) =>
        serviceOf(s, { personId: k.person('lead'), employmentId: live }, '2027-02-15'),
      );
      expect(service?.start).toBe(doj);
      const [row] = await k.t.client.db
        .select()
        .from(settlements)
        .where(eq(settlements.id, opened.id));
      const result = await withScope(k.t.client.db, systemActor(k.t.orgId), (s) =>
        resultOf(s, row!),
      );
      expect(result?.service.from).toBe(doj);
      // Regression guard: the facts at exit are those of the seat she holds then.
      const facts = await withScope(k.t.client.db, systemActor(k.t.orgId), (s) =>
        employmentFactsList(s, '2027-02-15', 'compensation.payroll_input.read', undefined),
      );
      const atExit = facts.filter((f) => f.employmentId === live);
      expect(atExit).toHaveLength(1);
      expect(atExit[0]!.positionId).toBe(k.st.team.fx.seats.vacant);
    });
  },
);

describe.skipIf(!gate.available)(
  'a mover is paid an earlier pay month’s bonus in a supplementary run computed after the move (database)',
  { timeout: 300_000 },
  () => {
    let k: Kit;

    beforeAll(async () => {
      k = await startClaimsStory('FNB');
      await as(k.st, k.st.approver, (s) => approveBonusRun(s, { runId: k.bonusRunId }));
      // January, the bonus pay month: Head is left out of the regular run, which is locked and paid.
      k.setClock('2027-01-28');
      await k.closeMonth('2026-12-26', '2027-01-25');
      const jan = await k.regularRun('2027-01');
      await as(k.st, k.st.preparer, (s) =>
        excludePerson(s, {
          runId: jan,
          personId: k.person('head'),
          reason: 'Left out (mover test).',
        }),
      );
      await k.approveThrough(jan);
      await k.lock(jan);
      await k.pay(jan, '2027-01-28', 'FNB-JAN');
      // Head is promoted on 10 February 2027.
      k.setClock('2027-02-12');
      await move(k, 'head', '2027-02-10');
    }, 900_000);

    afterAll(async () => {
      pinAllClocks(null);
      await k?.t.drop();
    });

    it('takes the claim in January’s supplementary run and pays it', async () => {
      expect(await k.bonusRow('head')).toMatchObject({ claim: 'none', paidRunId: null });
      const supp = await as(k.st, k.st.preparer, (s) =>
        createRun(s, {
          payGroupId: k.st.team.payGroupId,
          kind: 'supplementary',
          month: '2027-01',
          label: 'January, after the move',
          payDate: '2027-02-12',
        }),
      );
      // Head, left out of January's run, is listed as left out; HR includes them.
      const listed = await as(k.st, k.st.preparer, (s) => listRunPeople(s, { runId: supp.id }));
      expect(listed.map((p) => [p.personId, p.state])).toEqual([[k.person('head'), 'excluded']]);
      await includeListed(k.t.client.db, k.st.preparer, supp.id, [k.person('head')]);
      await k.approveThrough(supp.id);
      expect(await k.bonusRow('head')).toMatchObject({ claim: 'run', runId: supp.id });
      await k.lock(supp.id);
      await k.pay(supp.id, '2027-02-12', 'FNB-SUPP');
      expect(await k.bonusRow('head')).toMatchObject({ paidRunId: supp.id });
    });
  },
);

describe.skipIf(!gate.available)(
  'regression guard: a bonus run spanning a move (database)',
  { timeout: 300_000 },
  () => {
    let k: Kit;
    const registerOf = async () =>
      (
        await as(k.st, k.st.preparer, (s) =>
          getBonusRun(s, { runId: k.bonusRunId, reveal: { reason: 'Mover test check.' } }),
        )
      ).register;

    beforeAll(async () => {
      k = await startClaimsStory('FNE');
    }, 900_000);

    afterAll(async () => {
      pinAllClocks(null);
      await k?.t.drop();
    });

    it('keeps the mover one row, eligible once, not pro-rated for the move', async () => {
      const before = (await registerOf()).filter((r) => r.personId === k.person('director'));
      expect(before).toHaveLength(1);
      // Regression guard (the bonus gather reads compensation's facts list, which already followed
      // the move): the director moved on 16 November 2026, inside the bonus year, at the story's
      // own clock; the run is computed again.
      await move(k, 'director', '2026-11-16');
      await as(k.st, k.st.approver, (s) =>
        sendBackBonusRun(s, { runId: k.bonusRunId, comment: 'Compute after the move.' }),
      );
      await as(k.st, k.st.preparer, (s) => computeBonusRun(s, { runId: k.bonusRunId }));
      const after = (await registerOf()).filter((r) => r.personId === k.person('director'));
      expect(after).toHaveLength(1);
      expect(after[0]).toMatchObject({
        outcome: before[0]!.outcome,
        months: before[0]!.months,
        bonus: before[0]!.bonus,
        exGratia: before[0]!.exGratia,
      });
      // The run goes on as before.
      await as(k.st, k.st.preparer, (s) => sendBonusRun(s, { runId: k.bonusRunId }));
    });
  },
);
