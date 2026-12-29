import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import {
  approveRun,
  createRun,
  excludePerson,
  getVariance,
  lockRun,
  markReviewed,
  queueCompute,
  runChecks,
  runComputeSweep,
  sendForVerification,
  verifyRun,
} from '@solarhr/module-payroll-run';
import { includeListed } from '@solarhr/module-payroll-run/testing';
import {
  addBank,
  as,
  closeAttendancePeriod,
  pinClocks,
  seedPayrollOutputsForTest,
  startStory,
  type Story,
} from './testing';

/*
 * A supplementary run takes in whoever no locked run had paid when it was made (HR includes anyone
 * left out on purpose), so two made for the same month can both hold a person. Only one of them may
 * be locked with a full row for them.
 * Invented people.
 */

const gate = await databaseTestGate();

describe.skipIf(!gate.available)('one month, two runs (database)', () => {
  let t: SeededTestDatabase;
  let st: Story;
  const runs: string[] = [];

  const compute = async (runId: string) => {
    await as(st, st.preparer, (s) => queueCompute(s, { runId }, { now: st.clock }));
    const swept = await runComputeSweep(t.client.db, { now: st.clock });
    expect(swept.failed).toBe(0);
  };
  const approve = async (runId: string) => {
    await as(st, st.preparer, (s) => sendForVerification(s, { runId }));
    const variance = await as(st, st.verifier, (s) => getVariance(s, { runId }));
    const flagged = variance.people.filter((p) => p.flagged).map((p) => p.personId);
    if (flagged.length > 0)
      await as(st, st.verifier, (s) => markReviewed(s, { runId, personIds: flagged }));
    await as(st, st.verifier, (s) => verifyRun(s, { runId }));
    await as(st, st.approver, (s) => approveRun(s, { runId }));
  };
  const lock = (runId: string) => as(st, st.preparer, (s) => lockRun(s, { runId }));

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedPayrollOutputsForTest(t);
    st = await startStory(t, { prefix: 'TWO' });
    const { team } = st;
    // The story leaves Dev without a bank account on purpose; here the runs must go through.
    await addBank(st, 'dev', 7, 4242);
    await closeAttendancePeriod(st.t, team, {
      from: '2026-07-26',
      to: '2026-08-25',
      holidays: ['2026-08-15'],
      now: st.clock,
    });
    // August's run goes without Bala.
    const regular = await as(st, st.preparer, (s) =>
      createRun(s, { payGroupId: team.payGroupId, kind: 'regular', month: '2026-08' }),
    );
    await as(st, st.preparer, (s) =>
      excludePerson(s, {
        runId: regular.id,
        personId: team.fx.persons.bala,
        reason: 'Paid once the question about him is settled.',
      }),
    );
    await compute(regular.id);
    await approve(regular.id);
    await lock(regular.id);
    for (const label of ['First supplementary', 'Second supplementary']) {
      const run = await as(st, st.preparer, (s) =>
        createRun(s, {
          payGroupId: team.payGroupId,
          kind: 'supplementary',
          month: '2026-08',
          label,
          payDate: '2026-09-28',
        }),
      );
      runs.push(run.id);
      await includeListed(t.client.db, st.preparer, run.id, [team.fx.persons.bala]);
      await compute(run.id);
      await approve(run.id);
    }
  }, 900_000);

  afterAll(async () => {
    pinClocks(null);
    await t?.drop();
  });

  it('refuses the second lock that would pay the month again, naming who', async () => {
    const [first, second] = runs as [string, string];
    await expect(lock(second)).resolves.toMatchObject({ status: 'locked' });
    // A seat move between the two drafts gives the first run's row another employment: it is the
    // person who must not be paid twice.
    const client = await t.client.pool.connect();
    try {
      await client.query('begin');
      await client.query('set local session_replication_role = replica');
      await client.query(
        `update payroll_run_people set employment_id = gen_random_uuid()
          where run_id = $1 and person_id = $2`,
        [first, st.team.fx.persons.bala],
      );
      await client.query('commit');
    } finally {
      client.release();
    }
    await expect(lock(first)).rejects.toMatchObject({
      code: 'errors.payrollRun.monthAlreadyPaid',
      paidNames: [st.team.fx.names.bala],
    });
    const { checks } = await as(st, st.preparer, (s) => runChecks(s, { runId: first }));
    expect(checks.find((c) => c.key === 'month_already_paid')).toMatchObject({
      severity: 'blocking',
      items: [{ personName: st.team.fx.names.bala }],
    });
  });
});
