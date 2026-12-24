import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withScope, type Actor } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { zonedMs } from '@solarhr/module-attendance/client';
import { registerLeaveSeams } from '@solarhr/module-leave';
import {
  addTeamKyc,
  createCompStaff,
  createPayrollTeam,
  type PayrollTeam,
} from '@solarhr/module-payroll-run/testing';
import { getSettlement, recomputeSettlement, startSettlement } from '@solarhr/module-settlements';
import { pinAllClocks, seedSettlementsForTest } from '@solarhr/module-settlements/testing';
import { registerTaxDeclarationsModule } from './index';
import { seedTaxDeclarations } from './seed';

/*
 * A final settlement is a pay calculation: opened by someone who may not read the declaration (an HR
 * administrator) it is blocked, never worked on the default regime with nothing declared; computed by
 * someone who prepares pay it is not blocked for that.
 */

const gate = await databaseTestGate();
const at = (date: string) => new Date(zonedMs(date, '10:00', 'Asia/Kolkata'));

describe.skipIf(!gate.available)('a final settlement and the declaration (database)', () => {
  let t: SeededTestDatabase;
  let team: PayrollTeam;
  let preparer: Actor;
  const as = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(t.client.db, actor, work);

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedSettlementsForTest(t);
    await seedTaxDeclarations(t.client.db, t.orgId);
    registerLeaveSeams();
    registerTaxDeclarationsModule();
    pinAllClocks(at('2026-09-20'));
    team = await createPayrollTeam(t, { prefix: 'TXS', joinerStart: '2026-08-10' });
    await addTeamKyc(t, team, { prefix: 'TXS' });
    preparer = await (
      await createCompStaff(t, { name: 'Prema Preparer Demo-Settle', roleKey: 'payroll' })
    ).actor();
  }, 900_000);
  afterAll(async () => {
    pinAllClocks(null);
    await t?.drop();
  });

  it('blocks a settlement opened by HR until payroll computes it', async () => {
    const opened = await as(team.hr, (s) =>
      startSettlement(s, {
        personId: team.fx.persons.lead,
        lastWorkingDay: '2026-09-18',
        reason: 'resignation',
        noticeServedDays: 30,
        noticeRequiredDays: 30,
      }),
    );
    expect(opened.resultStatus).toBe('blocked');
    const problems = async () =>
      (await as(preparer, (s) => getSettlement(s, { id: opened.id }))).problems;
    expect(await problems()).toContain('DECLARATION_WITHHELD');
    await as(preparer, (s) => recomputeSettlement(s, { id: opened.id }));
    expect(await problems()).not.toContain('DECLARATION_WITHHELD');
  });
});
