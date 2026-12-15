import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from '@solarhr/db/orm';
import { getFieldCipher, systemActor, withScope, type Actor } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { setClockOverride } from '@solarhr/module-attendance';
import { zonedMs } from '@solarhr/module-attendance/client';
import { registerLeaveSeams, setLeaveClockOverride } from '@solarhr/module-leave';
import { setPeriodCloseClockOverride } from '@solarhr/module-period-close';
import { createRun, runChecks, setPayrollRunClockOverride } from './index';
import { COUNTRY } from './constants';
import { loadEnv, loadMembers, loadRun, taxFactsOf, type RunEnv } from './gather';
import {
  addTeamKyc,
  closeAttendancePeriod,
  createCompStaff,
  createPayrollTeam,
  seedPayrollRunForTest,
  type PayrollTeam,
} from './testing';

/*
 * The joining tax declaration belongs to the tax year the person joined in (joining tax year). Its
 * earlier employer's pay and tax, its declared heads and its regime count in that year only; in a
 * later year the run uses the pack's default regime with nothing declared, and the run's checks name
 * the person with the year their declaration is for. Three invented people of a team, with
 * declarations written straight into the onboarding tables (the onboarding flow is not what is tested):
 *  - Bala joined on 15 November 2025 (tax year 2025-26) with ₹8,00,000 earned and ₹50,000 tax deducted
 *    at an earlier employer, the old regime and ₹1,50,000 declared under savings;
 *  - Chetan was first hired on 15 November 2025 (his onboarding case) and rehired on 10 August 2026
 *    (his employment now): the case's joining date decides the year, not the rehire;
 *  - Asha joined on 20 April 2026 (tax year 2026-27, the run's): her declaration counts as before.
 * The run is August 2026 (tax year 2026-27); the 2025-26 year comes from the same income-tax pack.
 */

const gate = await databaseTestGate();
const TZ = 'Asia/Kolkata';
const at = (date: string, hhmm = '10:00') => new Date(zonedMs(date, hhmm, TZ));
const clock = at('2026-09-28');
const pin = (on: boolean) => {
  const fn = on ? () => clock : null;
  setClockOverride(fn);
  setLeaveClockOverride(fn);
  setPeriodCloseClockOverride(fn);
  setPayrollRunClockOverride(fn);
};

const PREVIOUS = { income: '80000000', taxDeducted: '5000000' };
const HEADS = { savings: '15000000' };

describe.skipIf(!gate.available)('the joining tax declaration by tax year (database)', () => {
  let t: SeededTestDatabase;
  let team: PayrollTeam;
  let preparer: Actor;
  let runId: string;
  let env2026: RunEnv;
  let env2025: RunEnv;
  const db = () => t.client.db;
  const system = <R>(work: Parameters<typeof withScope<R>>[2]) =>
    withScope(db(), systemActor(t.orgId), work);

  /** A declaration as onboarding stores it (sealed amounts), for a person who joined on `joined`. */
  const declare = async (personId: string, joined: string) => {
    const cipher = getFieldCipher();
    const caseId = randomUUID();
    const heads = await cipher.encrypt(JSON.stringify(HEADS), {
      orgId: t.orgId,
      purpose: 'onboarding_tax.heads',
    });
    const previous = await cipher.encrypt(JSON.stringify(PREVIOUS), {
      orgId: t.orgId,
      purpose: 'onboarding_tax.previous',
    });
    await db().transaction(async (tx) => {
      // The case's links (application, offer, candidate, seat) are not what is tested.
      await tx.execute(sql`set local session_replication_role = replica`);
      await tx.execute(sql`
        insert into onboarding_cases (id, org_id, application_id, offer_id, candidate_id, person_id,
          position_id, grade_id, department_id, joining_date, due_date, facts, status)
        values (${caseId}, ${t.orgId}, ${randomUUID()}, ${randomUUID()}, ${randomUUID()}, ${personId},
          ${randomUUID()}, ${randomUUID()}, ${randomUUID()}, ${joined}, ${joined}, '{}'::jsonb, 'verified')`);
      await tx.execute(sql`
        insert into onboarding_tax (org_id, case_id, regime, regime_as_of, heads_enc,
          has_previous_employer, previous_enc, previous_employer_name)
        values (${t.orgId}, ${caseId}, 'old', ${joined}, ${heads}, true, ${previous},
          'Demo Earlier Employer')`);
    });
  };

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedPayrollRunForTest(t);
    registerLeaveSeams();
    pin(true);
    team = await createPayrollTeam(t, { prefix: 'JTY', joinerStart: '2026-08-10' });
    await addTeamKyc(t, team, { prefix: 'JTY', noBank: ['dev'] });
    preparer = await (
      await createCompStaff(t, { name: 'Prema Preparer Demo-Tax', roleKey: 'payroll' })
    ).actor();
    await declare(team.fx.persons.bala, '2025-11-15');
    await declare(team.fx.persons.chetan, '2025-11-15');
    await declare(team.fx.persons.asha, '2026-04-20');
    await closeAttendancePeriod(t, team, {
      from: '2026-07-26',
      to: '2026-08-25',
      holidays: ['2026-08-15'],
      now: clock,
    });
    const run = await withScope(db(), preparer, (s) =>
      createRun(s, { payGroupId: team.payGroupId, kind: 'regular', month: '2026-08' }),
    );
    runId = run.id;
    env2026 = await system(async (s) =>
      loadEnv(s, await loadRun(s, runId), { withSnapshot: false }),
    );
    // The same pack's tax year 2025-26 (a run of the joining year, as far as the tax facts go).
    const r = env2026.book.resolve('income_tax', {
      date: '2025-11-30',
      scope: { country: COUNTRY },
    });
    env2025 = {
      ...env2026,
      taxYear: {
        start: r.date('tax_year_start'),
        end: r.date('tax_year_end'),
        label: r.text('tax_year'),
      },
      defaultRegime: r.text('default_regime') === 'old' ? 'old' : 'new',
    };
  }, 600_000);
  afterAll(async () => {
    pin(false);
    await t?.drop();
  });

  const factsOf = async (env: RunEnv, key: 'asha' | 'bala' | 'chetan') =>
    system(async (s) => {
      const run = await loadRun(s, runId);
      const member = (await loadMembers(s, run)).find((m) => m.personId === team.fx.persons[key])!;
      return taxFactsOf(s, env, member, run);
    });

  it('counts the earlier employer, the heads and the regime in the joining year only', async () => {
    expect(env2026.taxYear.label).toBe('2026-27');
    expect(env2025.taxYear.label).toBe('2025-26');
    // Bala's joining year: the declaration as declared.
    const joiningYear = await factsOf(env2025, 'bala');
    expect(joiningYear.regime).toBe('old');
    expect(joiningYear.claims).toEqual({ savings: 15000000n });
    expect(joiningYear.previousEmployers).toEqual([
      { grossSalary: 80000000n, exemptions: 0n, professionalTax: 0n, tds: 5000000n },
    ]);
    // The next year: no earlier employer again, nothing declared, the pack's default regime.
    const nextYear = await factsOf(env2026, 'bala');
    expect(nextYear.previousEmployers).toEqual([]);
    expect(nextYear.claims).toEqual({});
    expect(nextYear.regime).toBe(env2026.defaultRegime);
    expect(nextYear.taxYear).toBe('2026-27');
  });

  it('a joiner of the run’s own tax year keeps the declaration exactly as before', async () => {
    const asha = await factsOf(env2026, 'asha');
    expect(asha.regime).toBe('old');
    expect(asha.claims).toEqual({ savings: 15000000n });
    expect(asha.previousEmployers).toHaveLength(1);
  });

  it('a rehire: the year is the onboarding case’s joining date, not the new employment’s start', async () => {
    // Chetan's employment in this run starts on 10 August 2026 (tax year 2026-27), but his
    // declaration was made when he first joined, on 15 November 2025: it is not his for 2026-27.
    const chetan = await factsOf(env2026, 'chetan');
    expect(chetan.previousEmployers).toEqual([]);
    expect(chetan.claims).toEqual({});
    expect(chetan.regime).toBe(env2026.defaultRegime);
    expect((await factsOf(env2025, 'chetan')).previousEmployers).toHaveLength(1);
  });

  it('the run’s checks name the people whose declaration is from an earlier year, with that year', async () => {
    const checks = await withScope(db(), preparer, (s) => runChecks(s, { runId }));
    const old = checks.checks.find((c) => c.key === 'old_tax_declaration');
    expect(old).toBeDefined();
    expect(old!.severity).toBe('warning');
    expect(old!.items.map((i) => [i.personName, i.detail]).sort()).toEqual(
      [
        [team.fx.names.bala, '2025-26'],
        [team.fx.names.chetan, '2025-26'],
      ].sort(),
    );
    // A warning: the run can still go on.
    expect(
      checks.checks.some((c) => c.severity === 'blocking' && c.key === 'old_tax_declaration'),
    ).toBe(false);
  });
});
