import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, desc, eq } from '@solarhr/db/orm';
import { approvalRequests } from '@solarhr/db';
import { approveRequest, withScope, type Actor } from '@solarhr/core';
import { createMemoryObjectStore } from '@solarhr/core/storage';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { setClockOverride } from '@solarhr/module-attendance';
import { zonedMs } from '@solarhr/module-attendance/client';
import { registerLeaveSeams, setLeaveClockOverride } from '@solarhr/module-leave';
import { setPeriodCloseClockOverride } from '@solarhr/module-period-close';
import {
  createRun,
  getPersonSheet,
  listAdjustmentTypes,
  queueCompute,
  requestAdjustment,
  runComputeSweep,
  savePayGroupSettings,
  setPayrollRunClockOverride,
} from '@solarhr/module-payroll-run';
import {
  addTeamKyc,
  closeAttendancePeriod,
  createCompStaff,
  createPayrollTeam,
  seedPayrollRunForTest,
  type PayrollTeam,
} from '@solarhr/module-payroll-run/testing';
import {
  decideProof,
  getDeclarationRecord,
  proposeWindow,
  registerTaxDeclarationsModule,
  saveDraft,
  submitDeclaration,
} from './index';
import { seedTaxDeclarations } from './seed';
import { uploadProofForTest } from './testing';

/*
 * The payment date decides, not the month paid for: a pay group that pays August on 5 September,
 * with September the first month of accepted amounts only, counts August's pay on what was accepted;
 * an off-cycle payment counts what its own date says.
 */

const gate = await databaseTestGate();
const at = (date: string) => new Date(zonedMs(date, '10:00', 'Asia/Kolkata'));
const clock = at('2026-09-28');
const pin = (on: boolean) => {
  const fn = on ? () => clock : null;
  setClockOverride(fn);
  setLeaveClockOverride(fn);
  setPeriodCloseClockOverride(fn);
  setPayrollRunClockOverride(fn);
};

describe.skipIf(!gate.available)('the declaration and the payment date (database)', () => {
  let t: SeededTestDatabase;
  let team: PayrollTeam;
  let preparer: Actor;
  const store = createMemoryObjectStore();
  const db = () => t.client.db;
  const as = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(db(), actor, work);

  const decide = async (actor: Actor, entityType: string, entityId: string) => {
    const [approval] = await db()
      .select()
      .from(approvalRequests)
      .where(
        and(eq(approvalRequests.entityType, entityType), eq(approvalRequests.entityId, entityId)),
      )
      .orderBy(desc(approvalRequests.createdAt));
    await as(actor, (s) => approveRequest(s, approval!.id, { comment: null }, { now: clock }));
  };

  const tax = async (runId: string) => {
    await as(preparer, (s) => queueCompute(s, { runId }, { now: clock }));
    expect((await runComputeSweep(db(), { now: clock })).failed).toBe(0);
    const sheet = await as(preparer, (s) =>
      getPersonSheet(s, { runId, personId: team.fx.persons.director }),
    );
    const old = sheet.tax!.regimes.find((r) => r.regime === 'old')!;
    return {
      payDate: sheet.period.payDate,
      proofsOnly: sheet.tax!.proofsOnly,
      investments: old.lines.find((l) => l.key === 'deduction.investments')?.amount,
      health: old.lines.find((l) => l.key === 'deduction.health_self')?.amount ?? '0',
    };
  };

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedPayrollRunForTest(t);
    await seedTaxDeclarations(db(), t.orgId);
    registerLeaveSeams();
    registerTaxDeclarationsModule();
    pin(true);
    team = await createPayrollTeam(t, { prefix: 'TXP', joinerStart: '2026-08-10' });
    await addTeamKyc(t, team, { prefix: 'TXP' });
    const staff = async (name: string) =>
      (await createCompStaff(t, { name, roleKey: 'payroll' })).actor();
    preparer = await staff('Prema Preparer Demo-Paid');
    const verifier = await staff('Vikram Verifier Demo-Paid');
    await as(team.hr, (s) =>
      savePayGroupSettings(s, {
        payGroupId: team.payGroupId,
        settings: {
          effectiveFrom: '2026-08-01',
          payDate: { kind: 'days_after_end', days: 5 },
          attendanceRule: 'period_ending_in_month',
        },
      }),
    );
    const window = await as(preparer, (s) =>
      proposeWindow(s, {
        taxYear: '2026-27',
        declareOpens: '2026-04-01',
        declareCloses: '2026-09-30',
        proofOpens: '2026-04-01',
        proofCloses: '2027-01-31',
        verifiedOnlyFrom: '2026-09',
      }),
    );
    await decide(team.hr, 'tax.declaration_window', window.id);
    const director = team.managers.director;
    await as(director, (s) =>
      saveDraft(s, {
        taxYear: '2026-27',
        regime: 'old',
        data: { claims: { investments: '15000000', health_self: '2500000' } },
      }),
    );
    await as(director, (s) => submitDeclaration(s, { taxYear: '2026-27' }));
    await uploadProofForTest(db(), director, store, {
      taxYear: '2026-27',
      itemKey: 'investments',
    });
    const personId = team.fx.persons.director;
    const record = await as(verifier, (s) => getDeclarationRecord(s, { personId }));
    await as(verifier, (s) =>
      decideProof(s, {
        personId,
        taxYear: '2026-27',
        versionNo: record.inForce!.versionNo,
        itemKey: 'investments',
        proofIds: record.items.find((i) => i.key === 'investments')!.proofs.map((p) => p.id),
        outcome: 'accepted',
        amount: '10000000',
      }),
    );
    await closeAttendancePeriod(t, team, {
      from: '2026-07-26',
      to: '2026-08-25',
      holidays: ['2026-08-15'],
      now: clock,
    });
  }, 600_000);
  afterAll(async () => {
    pin(false);
    await t?.drop();
  });

  it('counts August paid in September on accepted amounts only', async () => {
    const run = await as(preparer, (s) =>
      createRun(s, { payGroupId: team.payGroupId, kind: 'regular', month: '2026-08' }),
    );
    expect(await tax(run.id)).toEqual({
      payDate: '2026-09-05',
      proofsOnly: true,
      investments: '10000000',
      health: '0',
    });
  });

  it('counts an off-cycle payment by its own date, either side of the cut-off', async () => {
    const award = (await as(preparer, (s) => listAdjustmentTypes(s))).find(
      (x) => x.key === 'spot_award',
    )!.id;
    const offCycle = async (payDate: string) => {
      const run = await as(preparer, (s) =>
        createRun(s, {
          payGroupId: team.payGroupId,
          kind: 'off_cycle',
          label: `Award ${payDate}`,
          payDate,
          personIds: [team.fx.persons.director],
        }),
      );
      const asked = await as(preparer, (s) =>
        requestAdjustment(s, {
          runId: run.id,
          personId: team.fx.persons.director,
          typeId: award,
          amount: '5000000',
          reason: 'An invented award for the test.',
        }),
      );
      await decide(team.reviewer, 'payroll.adjustment', asked.id);
      return tax(run.id);
    };
    expect(await offCycle('2026-08-31')).toEqual({
      payDate: '2026-08-31',
      proofsOnly: false,
      investments: '15000000',
      health: '2500000',
    });
    expect(await offCycle('2026-09-10')).toEqual({
      payDate: '2026-09-10',
      proofsOnly: true,
      investments: '10000000',
      health: '0',
    });
  });
});
