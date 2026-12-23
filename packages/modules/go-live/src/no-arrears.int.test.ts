import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asc, eq } from '@solarhr/db/orm';
import { payAssignments } from '@solarhr/db';
import { withScope, type Actor } from '@solarhr/core';
import { runImport } from '@solarhr/core/excel';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { setClockOverride } from '@solarhr/module-attendance';
import { zonedMs } from '@solarhr/module-attendance/client';
import { registerLeaveSeams, setLeaveClockOverride } from '@solarhr/module-leave';
import { createCompStaff } from '@solarhr/module-compensation/testing';
import { payHistoryImportSpec } from '@solarhr/module-compensation';
import {
  approveRun,
  createRun,
  getPersonSheet,
  lockRun,
  markReviewed,
  getVariance,
  queueCompute,
  runComputeSweep,
  sendForVerification,
  setPayrollRunClockOverride,
  verifyRun,
} from '@solarhr/module-payroll-run';
import {
  addTeamKyc,
  closeAttendancePeriod,
  createPayrollTeam,
  seedPayrollRunForTest,
  type PayrollTeam,
} from '@solarhr/module-payroll-run/testing';
import { setPeriodCloseClockOverride } from '@solarhr/module-period-close';
import { seedGoLive } from './seed';
import { filledTemplate } from './testing';

/*
 * Imported past pay creates no arrears in the first pay run. The payroll engine corrects only the
 * months that an earlier locked run of this system paid; a company that goes live has none, so the
 * history brought over from the earlier records (dated before the pay already set up) is history and
 * nothing more. Proved with a real run: computed, verified, approved and locked.
 */

const gate = await databaseTestGate();
const TZ = 'Asia/Kolkata';
const clock = new Date(zonedMs('2026-09-28', '10:00', TZ));
const pin = (on: boolean) => {
  const fn = on ? () => clock : null;
  setClockOverride(fn);
  setLeaveClockOverride(fn);
  setPeriodCloseClockOverride(fn);
  setPayrollRunClockOverride(fn);
};

describe.skipIf(!gate.available)('imported pay history and the first pay run (database)', () => {
  let t: SeededTestDatabase;
  let team: PayrollTeam;
  let preparer: Actor;
  let verifier: Actor;
  const db = () => t.client.db;
  const as = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(db(), actor, work);

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedPayrollRunForTest(t);
    await seedGoLive(db(), t.orgId);
    registerLeaveSeams();
    pin(true);
    team = await createPayrollTeam(t, {
      prefix: 'UMIGRAT',
      joinerStart: '2026-08-10',
      payFrom: '2026-06-01',
    });
    await addTeamKyc(t, team, { prefix: 'UMIGRAT', noBank: [] });
    const staff = (name: string) =>
      createCompStaff(t, { name, roleKey: 'payroll' }).then((x) => x.actor());
    preparer = await staff('Priya Preparer Demo-Migrate');
    verifier = await staff('Varun Verifier Demo-Migrate');
  }, 600_000);
  afterAll(async () => {
    pin(false);
    await t?.drop();
  });

  it('brings in pay dated before the pay already set up, and the first run has no arrears', async () => {
    const hr = await t.actor('hradmin');
    const codes = ['UMIGRAT004', 'UMIGRAT005']; // Asha and Bala
    const bytes = await as(hr, (s) =>
      filledTemplate(
        s,
        'compensation.pay_history',
        codes.flatMap((code) => [
          {
            'Employee code': code,
            'Effective from': '2026-04-01',
            'Annual pay (rupees)': 700000,
            Reason: 'joining',
          },
          {
            'Employee code': code,
            'Effective from': '2026-05-01',
            'Annual pay (rupees)': 720000,
            Reason: 'revision',
          },
        ]),
      ),
    );
    const outcome = await runImport(db(), hr, payHistoryImportSpec, {
      fileName: 'history.xlsx',
      bytes,
    });
    expect(
      outcome.status,
      outcome.status === 'rejected' ? JSON.stringify(outcome.report.errors) : '',
    ).toBe('committed');
    for (const key of ['asha', 'bala'] as const) {
      const rows = await db()
        .select()
        .from(payAssignments)
        .where(eq(payAssignments.employmentId, team.employments[key]))
        .orderBy(asc(payAssignments.effectiveFrom));
      expect(rows.map((r) => [r.effectiveFrom, r.effectiveTo, r.status])).toEqual([
        ['2026-04-01', '2026-04-30', 'superseded'],
        ['2026-05-01', '2026-05-31', 'superseded'],
        ['2026-06-01', null, 'active'],
      ]);
    }
    // The same file again changes nothing.
    const again = await runImport(db(), hr, payHistoryImportSpec, {
      fileName: 'history.xlsx',
      bytes,
    });
    expect(again.status).toBe('already_imported');

    await closeAttendancePeriod(t, team, {
      from: '2026-07-26',
      to: '2026-08-25',
      holidays: ['2026-08-15'],
      now: clock,
    });
    const run = await as(preparer, (s) =>
      createRun(s, { payGroupId: team.payGroupId, kind: 'regular', month: '2026-08' }),
    );
    await as(preparer, (s) => queueCompute(s, { runId: run.id }, { now: clock }));
    expect((await runComputeSweep(db(), { now: clock })).failed).toBe(0);
    await as(preparer, (s) => sendForVerification(s, { runId: run.id }));
    const variance = await as(verifier, (s) => getVariance(s, { runId: run.id }));
    const flagged = variance.people.filter((p) => p.flagged).map((p) => p.personId);
    if (flagged.length > 0)
      await as(verifier, (s) => markReviewed(s, { runId: run.id, personIds: flagged }));
    await as(verifier, (s) => verifyRun(s, { runId: run.id }));
    await as(team.reviewer, (s) => approveRun(s, { runId: run.id }));
    await as(preparer, (s) => lockRun(s, { runId: run.id }));

    for (const key of ['asha', 'bala'] as const) {
      const sheet = await as(preparer, (s) =>
        getPersonSheet(s, { runId: run.id, personId: team.fx.persons[key] }),
      );
      const lines = sheet.sections.flatMap((x) => x.lines);
      expect(lines.length).toBeGreaterThan(0);
      expect(
        lines.filter((l) => l.code.startsWith('arrears.')),
        key,
      ).toEqual([]);
    }

    // Once a run is locked, pay dated inside a paid month is no longer history: it would be corrected
    // next month as arrears, so the file is refused, naming the date.
    const late = await as(hr, (s) =>
      filledTemplate(s, 'compensation.pay_history', [
        {
          'Employee code': 'UMIGRAT004',
          'Effective from': '2026-08-05',
          'Annual pay (rupees)': 760000,
          Reason: 'revision',
        },
      ]),
    );
    const refused = await runImport(db(), hr, payHistoryImportSpec, {
      fileName: 'late.xlsx',
      bytes: late,
    });
    expect(refused.status).toBe('rejected');
    expect(JSON.stringify(refused.status === 'rejected' ? refused.report.errors : [])).toMatch(
      /already been paid by a locked pay run/,
    );
  }, 900_000);
});
