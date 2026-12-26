import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, desc, eq, sql } from '@solarhr/db/orm';
import { approvalRequests, payrollPayGroupVersions, payrollRuns } from '@solarhr/db';
import { approveRequest, getFieldCipher, withScope, type Actor } from '@solarhr/core';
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
import { addEmployeeLogin } from '@solarhr/module-period-close/testing';
import {
  approveRun,
  createRun,
  getPersonSheet,
  getRun,
  lockRun,
  previewPersonPay,
  registerTaxDeclarationSource,
  resetTaxDeclarationSource,
  sendBackRun,
  queueCompute,
  runChecks,
  runComputeSweep,
  sendForVerification,
  setPayrollRunClockOverride,
  verifyRun,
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
  compareRegimes,
  decideProof,
  getDeclarationRecord,
  proposeWindow,
  registerTaxDeclarationsModule,
  saveDraft,
  submitDeclaration,
} from './index';
import { seedTaxDeclarations } from './seed';
import { declarationSource } from './source';
import { uploadProofForTest, withoutIds } from './testing';
import type { DeclarationDataInput } from './data';

/*
 * The pay run reads the yearly declaration: declared amounts before the proof cut-off, verified
 * amounts from it, under each regime, to the paise. The year is 2026-27; the cut-off is September,
 * so the locked August run counts what was declared (although payroll has already decided the
 * proofs) and the September run counts what was accepted.
 *  - the director: old regime; investments, health insurance, rent and home-loan interest; accepted
 *    lower, rejected, accepted lower and never proved;
 *  - the department head: new regime; employer pension contribution and an earlier employer, both
 *    accepted lower;
 *  - Bala: a joining declaration from 2025-26 and a declaration for this year (second tax year).
 * The slab arithmetic below is the test's own, so the run's figures are checked and not repeated.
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

/* The demo pack's figures for 2026-27, in paise, below 60 and resident. */
const L = 10_000_000n; // ₹1,00,000
const half = (n: bigint, d: bigint) => (n + d / 2n) / d;
const roundTen = (x: bigint) => half(x, 1_000n) * 1_000n;
const bands = (income: bigint, table: [bigint | null, bigint][]) => {
  let tax = 0n;
  let from = 0n;
  for (const [upTo, percent] of table) {
    const top = upTo === null || income < upTo ? income : upTo;
    if (top > from) tax += (top - from) * percent;
    if (upTo === null || income <= upTo) break;
    from = upTo;
  }
  return half(tax, 100n);
};
const OLD: [bigint | null, bigint][] = [
  [250n * (L / 100n), 0n],
  [5n * L, 5n],
  [10n * L, 20n],
  [null, 30n],
];
const NEW: [bigint | null, bigint][] = [
  [4n * L, 0n],
  [8n * L, 5n],
  [12n * L, 10n],
  [16n * L, 15n],
  [20n * L, 20n],
  [24n * L, 25n],
  [null, 30n],
];
/** Tax for a year on a taxable income above the rebate limits and below any surcharge. */
const taxOn = (taxable: bigint, table: [bigint | null, bigint][]) => {
  const slab = bands(taxable, table);
  return roundTen(slab + half(slab * 4n, 100n));
};
const rupeeUp = (x: bigint) => ((x + 99n) / 100n) * 100n;

/*
 * The director's rent is declared from August, the first month this system paid them: rent for a
 * month with no pay on record blocks the person (the engine cannot work out the exemption).
 */
const RENT = {
  from: '2026-08-01',
  to: '2027-03-31',
  city: 'mumbai',
  monthlyRent: '3000000',
  landlordPan: 'ZZZPZ0001Z',
} as const;
const DIRECTOR: DeclarationDataInput = {
  claims: { investments: '15000000', health_self: '2500000' },
  rent: [RENT],
  homeLoanInterest: '20000000',
};

describe.skipIf(!gate.available)('the pay run and the yearly declaration (database)', () => {
  let t: SeededTestDatabase;
  let team: PayrollTeam;
  let preparer: Actor;
  let verifier: Actor;
  let director: Actor;
  let head: Actor;
  let bala: Actor;
  let augRun: string;
  let sepRun: string;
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

  const declare = async (
    actor: Actor,
    regime: 'new' | 'old',
    data: DeclarationDataInput,
  ): Promise<void> => {
    await as(actor, (s) => saveDraft(s, { taxYear: '2026-27', regime, data }));
    await as(actor, (s) => submitDeclaration(s, { taxYear: '2026-27' }));
  };

  const compute = async (id: string) => {
    await as(preparer, (s) => queueCompute(s, { runId: id }, { now: clock }));
    const swept = await runComputeSweep(db(), { now: clock });
    expect(swept.failed).toBe(0);
    return as(preparer, (s) => getRun(s, { runId: id }));
  };

  const toApproved = async (runId: string) => {
    await as(preparer, (s) => sendForVerification(s, { runId }));
    await as(verifier, (s) => verifyRun(s, { runId }));
    await as(team.reviewer, (s) => approveRun(s, { runId }));
  };

  const sheetOf = async (runId: string, key: 'director' | 'head' | 'bala') => {
    const sheet = await as(preparer, (s) =>
      getPersonSheet(s, { runId, personId: team.fx.persons[key] }),
    );
    const tax = sheet.tax!;
    const line = (regime: 'new' | 'old', name: string) =>
      BigInt(
        tax.regimes.find((r) => r.regime === regime)!.lines.find((l) => l.key === name)?.amount ??
          '0',
      );
    const tds = (name: string) => BigInt(tax.tds.lines.find((l) => l.key === name)?.amount ?? '0');
    const month = (code: string) =>
      BigInt(sheet.sections.flatMap((x) => x.lines).find((l) => l.code === code)!.amount);
    const gross = BigInt(sheet.totals.gross);
    return { tax, line, tds, month, gross, amount: BigInt(tax.tds.amount) };
  };

  /**
   * The year's house rent exemption, worked out here: the least of the allowance received, the rent
   * over a tenth of basic pay, and half of basic pay (Mumbai). The team joined the payroll in August,
   * so eight months of pay (August to March) carry the allowance, the basic pay and the rent.
   */
  const rentExemption = (
    basic: bigint,
    hra: bigint,
    monthlyRent: bigint,
    rentMonths: bigint,
  ): bigint => {
    const overBasic = rentMonths * monthlyRent - half(8n * basic * 10n, 100n);
    const limbs = [8n * hra, overBasic > 0n ? overBasic : 0n, half(8n * basic * 50n, 100n)];
    return limbs.reduce((least, x) => (x < least ? x : least));
  };

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedPayrollRunForTest(t);
    await seedTaxDeclarations(db(), t.orgId);
    registerLeaveSeams();
    pin(true);
    team = await createPayrollTeam(t, { prefix: 'TXD', joinerStart: '2026-08-10' });
    await addTeamKyc(t, team, { prefix: 'TXD' });
    const staff = async (name: string) =>
      (await createCompStaff(t, { name, roleKey: 'payroll' })).actor();
    preparer = await staff('Prema Preparer Demo-Declare');
    verifier = await staff('Vikram Verifier Demo-Declare');
    director = team.managers.director;
    head = team.managers.head;
    bala = await addEmployeeLogin(t, {
      name: team.fx.names.bala,
      personId: team.fx.persons.bala,
      roleKey: 'employee',
    });
    // Bala's joining declaration, from the year before, as onboarding stores it.
    const heads = await getFieldCipher().encrypt(JSON.stringify({ savings: '15000000' }), {
      orgId: t.orgId,
      purpose: 'onboarding_tax.heads',
    });
    const caseId = randomUUID();
    await db().transaction(async (tx) => {
      await tx.execute(sql`set local session_replication_role = replica`);
      await tx.execute(sql`
        insert into onboarding_cases (id, org_id, application_id, offer_id, candidate_id, person_id,
          position_id, grade_id, department_id, joining_date, due_date, facts, status)
        values (${caseId}, ${t.orgId}, ${randomUUID()}, ${randomUUID()}, ${randomUUID()},
          ${team.fx.persons.bala}, ${randomUUID()}, ${randomUUID()}, ${randomUUID()}, '2025-11-15',
          '2025-11-15', '{}'::jsonb, 'verified')`);
      await tx.execute(sql`
        insert into onboarding_tax (org_id, case_id, regime, regime_as_of, heads_enc,
          has_previous_employer)
        values (${t.orgId}, ${caseId}, 'old', '2025-11-15', ${heads}, false)`);
    });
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
    await closeAttendancePeriod(t, team, {
      from: '2026-07-26',
      to: '2026-08-25',
      holidays: ['2026-08-15'],
      now: clock,
    });
    augRun = (
      await as(preparer, (s) =>
        createRun(s, { payGroupId: team.payGroupId, kind: 'regular', month: '2026-08' }),
      )
    ).id;
  }, 600_000);
  afterAll(async () => {
    pin(false);
    await t?.drop();
  });

  it('pays and taxes a person with no declaration exactly as before this package', async () => {
    const chetan = team.fx.persons.chetan;
    const measure = async () => {
      await compute(augRun);
      const sheet = await as(preparer, (s) =>
        getPersonSheet(s, { runId: augRun, personId: chetan }),
      );
      const [run] = await db()
        .select({ fingerprint: payrollRuns.fingerprint })
        .from(payrollRuns)
        .where(eq(payrollRuns.id, augRun));
      const preview = await as(preparer, (s) =>
        previewPersonPay(s, { payGroupId: team.payGroupId, month: '2026-08', personId: chetan }),
      );
      return {
        lines: sheet.sections,
        tax: sheet.tax,
        totals: sheet.totals,
        issues: sheet.issues,
        paySignature: (run!.fingerprint as { pay: Record<string, string> }).pay[chetan],
        preview: { signature: preview.signature, input: preview.input },
      };
    };
    // The product as it was: no declaration source at all.
    resetTaxDeclarationSource();
    const before = await measure();
    registerTaxDeclarationsModule();
    expect(before.tax!.tds.amount).toBeDefined();
    expect(await measure()).toEqual(before);
  });

  it('names a second-year person until they declare for the year, and then not', async () => {
    const named = async () =>
      (await as(preparer, (s) => runChecks(s, { runId: augRun }))).checks
        .find((c) => c.key === 'old_tax_declaration')
        ?.items.map((i) => i.personName) ?? [];
    expect(await named()).toEqual([team.fx.names.bala]);
    await declare(bala, 'old', { claims: { investments: '12000000' } });
    expect(await named()).toEqual([]);
  });

  it('August, before the cut-off, takes the declared amounts under each regime', async () => {
    await declare(director, 'old', DIRECTOR);
    await declare(head, 'new', {
      claims: { nps_employer: '5000000' },
      previousEmployer: {
        name: 'Demo Earlier Employer',
        income: '40000000',
        taxDeducted: '2000000',
        exemptions: '1000000',
        professionalTax: '250000',
      },
    });
    // Proofs, and payroll's decisions, already made before August is computed.
    const rent = `rent:${RENT.from}:${RENT.to}:${RENT.city}`;
    for (const itemKey of ['investments', 'health_self', rent])
      await uploadProofForTest(db(), director, store, { taxYear: '2026-27', itemKey });
    for (const itemKey of ['nps_employer', 'previous_employer'])
      await uploadProofForTest(db(), head, store, { taxYear: '2026-27', itemKey });
    const verify = async (
      personId: string,
      itemKey: string,
      outcome: 'accepted' | 'rejected',
      amount?: string,
      parts: { exemptions?: string; professionalTax?: string } = {},
    ) => {
      const record = await as(verifier, (s) => getDeclarationRecord(s, { personId }));
      const proofIds = record.items.find((i) => i.key === itemKey)!.proofs.map((p) => p.id);
      await as(verifier, (s) =>
        decideProof(s, {
          personId,
          taxYear: '2026-27',
          versionNo: record.inForce!.versionNo,
          itemKey,
          proofIds,
          outcome,
          ...(amount ? { amount, ...parts } : { reason: 'The receipt is for an earlier year.' }),
        }),
      );
    };
    await verify(team.fx.persons.director, 'investments', 'accepted', '10000000');
    await verify(team.fx.persons.director, 'health_self', 'rejected');
    await verify(team.fx.persons.director, rent, 'accepted', '2000000');
    await verify(team.fx.persons.head, 'nps_employer', 'accepted', '2000000');
    // Each of the earlier employer's figures is accepted up to what was declared of it.
    await expect(
      verify(team.fx.persons.head, 'previous_employer', 'accepted', '1500000', {
        exemptions: '2000000',
        professionalTax: '100000',
      }),
    ).rejects.toThrow('errors.tax.moreThanDeclared');
    await verify(team.fx.persons.head, 'previous_employer', 'accepted', '1500000', {
      exemptions: '400000',
      professionalTax: '100000',
    });

    const done = await compute(augRun);
    expect(done.stale).toEqual([]);

    const d = await sheetOf(augRun, 'director');
    expect(d.tax.proofsOnly).toBe(false);
    expect(d.tax.regime.applied).toBe('old');
    expect(d.line('old', 'deduction.investments')).toBe(15_000_000n);
    expect(d.line('old', 'deduction.health_self')).toBe(2_500_000n);
    expect(d.line('old', 'income.house_property')).toBe(-20_000_000n);
    const basic = d.month('earning.basic');
    const hra = d.month('earning.hra');
    const exempt = rentExemption(basic, hra, 3_000_000n, 8n);
    expect(exempt).toBeGreaterThan(0n);
    expect(d.line('old', 'exempt.hra.1')).toBe(exempt);
    expect(d.line('old', 'salary.gross')).toBe(8n * d.gross);
    expect(d.line('old', 'salary.net')).toBe(
      8n * d.gross -
        exempt -
        d.line('old', 'exempt.allowances') -
        d.line('old', 'deduction.professional_tax'),
    );
    const oldTaxable = roundTen(
      d.line('old', 'salary.net') - 5_000_000n - 20_000_000n - 17_500_000n,
    );
    expect(d.line('old', 'income.taxable')).toBe(oldTaxable);
    expect(oldTaxable).toBeGreaterThan(10n * L);
    expect(d.line('old', 'tax.annual')).toBe(taxOn(oldTaxable, OLD));
    // August is the fifth month: eight pay months are left, August included.
    expect(d.amount).toBe(rupeeUp((taxOn(oldTaxable, OLD) + 7n) / 8n));

    const h = await sheetOf(augRun, 'head');
    expect(h.tax.regime.applied).toBe('new');
    // Salary less the exemptions the earlier employer states, as declared.
    expect(h.line('new', 'salary.previous_employer')).toBe(39_000_000n);
    expect(h.line('new', 'deduction.nps_employer')).toBe(5_000_000n);
    const newTaxable = roundTen(h.line('new', 'salary.net') - 7_500_000n - 5_000_000n);
    expect(h.line('new', 'income.taxable')).toBe(newTaxable);
    expect(newTaxable).toBeGreaterThan(13n * L);
    expect(h.line('new', 'tax.annual')).toBe(taxOn(newTaxable, NEW));
    expect(h.tds('tds.deducted_previous')).toBe(2_000_000n);
    expect(h.amount).toBe(rupeeUp((taxOn(newTaxable, NEW) - 2_000_000n + 7n) / 8n));
  });

  it('refuses to lock a run when a declaration was made or changed after it was computed', async () => {
    const lead = team.managers.lead;
    const lock = () => as(preparer, (s) => lockRun(s, { runId: augRun }));
    const again = async () => {
      await as(preparer, (s) =>
        sendBackRun(s, { runId: augRun, comment: 'A tax declaration changed.' }),
      );
      await compute(augRun);
      await toApproved(augRun);
    };
    await toApproved(augRun);
    // A first declaration.
    await declare(lead, 'new', { claims: {} });
    await expect(lock()).rejects.toThrow('errors.payrollRun.stale');
    await again();
    // A changed one.
    await declare(lead, 'new', { claims: { health_self: '100000' } });
    await expect(lock()).rejects.toThrow('errors.payrollRun.stale');
    await again();
    expect((await lock()).status).toBe('locked');
  });

  it('shows a director and HR the totals on the calculation sheet, never what was claimed', async () => {
    const claimant = team.fx.persons.director;
    const open = (actor: Actor) =>
      as(actor, (s) => getPersonSheet(s, { runId: augRun, personId: claimant }));
    const full = await open(verifier);
    const fullOld = full.tax!.regimes.find((r) => r.regime === 'old')!;
    expect(fullOld.lines.map((l) => l.key)).toEqual(
      expect.arrayContaining(['deduction.investments', 'exempt.hra.1', 'income.house_property']),
    );
    const boss = await (
      await createCompStaff(t, { name: 'Dev Director Demo-Declare', roleKey: 'director' })
    ).actor();
    for (const actor of [boss, team.hr]) {
      const sheet = await open(actor);
      const old = sheet.tax!.regimes.find((r) => r.regime === 'old')!;
      const amount = (key: string) => old.lines.find((l) => l.key === key)?.amount;
      expect(
        old.lines.map((l) => l.key).filter((k) => /investments|health|hra|house/.test(k)),
      ).toEqual([]);
      // ₹1,50,000 + ₹25,000 of heads and ₹2,00,000 of home-loan interest, in one figure.
      expect(amount('deduction.total')).toBe('37500000');
      expect(BigInt(amount('exempt.total')!)).toBeGreaterThan(0n);
      expect(amount('income.taxable')).toBe(
        fullOld.lines.find((l) => l.key === 'income.taxable')!.amount,
      );
      expect(old.annualTax).toBe(fullOld.annualTax);
      expect(sheet.tax!.tds.amount).toBe(full.tax!.tds.amount);
      // Nothing anywhere on the sheet names the rent, the loan or the landlord.
      expect(withoutIds(JSON.stringify(sheet))).not.toMatch(/80C|80D|mumbai|Demo Landlord/i);
    }
    // The same totals for someone who declared nothing: one salary figure, the same tax.
    const plain = (actor: Actor) =>
      as(actor, (s) => getPersonSheet(s, { runId: augRun, personId: team.fx.persons.chetan }));
    const [theirs, asVerifier] = [await plain(boss), await plain(verifier)];
    for (const [i, regime] of theirs.tax!.regimes.entries()) {
      const seen = asVerifier.tax!.regimes[i]!;
      expect(
        regime.lines.filter((l) =>
          /^salary\.current\.|^salary\.previous|^exempt\.(?!total)|^deduction\.(?!total|professional|standard)/.test(
            l.key,
          ),
        ),
      ).toEqual([]);
      for (const key of ['salary.gross', 'salary.net', 'income.taxable', 'tax.annual'])
        expect(regime.lines.find((l) => l.key === key)?.amount, key).toBe(
          seen.lines.find((l) => l.key === key)?.amount,
        );
      expect(regime.annualTax).toBe(seen.annualTax);
    }
    expect(theirs.tax!.tds.amount).toBe(asVerifier.tax!.tds.amount);
  });

  it('September, after the cut-off, takes only what was accepted under each regime', async () => {
    await closeAttendancePeriod(t, team, {
      from: '2026-08-26',
      to: '2026-09-25',
      now: clock,
    });
    sepRun = (
      await as(preparer, (s) =>
        createRun(s, { payGroupId: team.payGroupId, kind: 'regular', month: '2026-09' }),
      )
    ).id;
    const augDirector = await sheetOf(augRun, 'director');
    const augHead = await sheetOf(augRun, 'head');
    await compute(sepRun);

    const d = await sheetOf(sepRun, 'director');
    expect(d.tax.proofsOnly).toBe(true);
    expect(d.line('old', 'deduction.investments')).toBe(10_000_000n);
    expect(d.line('old', 'deduction.health_self')).toBe(0n);
    // The home-loan interest was never proved: it counts as nothing.
    expect(d.line('old', 'income.house_property')).toBe(0n);
    // The rent accepted: ₹20,000 a month of the ₹30,000 declared.
    const exempt = rentExemption(d.month('earning.basic'), d.month('earning.hra'), 2_000_000n, 8n);
    expect(d.line('old', 'exempt.hra.1')).toBe(exempt);
    expect(exempt).toBeLessThan(augDirector.line('old', 'exempt.hra.1'));
    expect(d.line('old', 'salary.net')).toBe(
      8n * d.gross -
        exempt -
        d.line('old', 'exempt.allowances') -
        d.line('old', 'deduction.professional_tax'),
    );
    const oldTaxable = roundTen(d.line('old', 'salary.net') - 5_000_000n - 10_000_000n);
    expect(d.line('old', 'income.taxable')).toBe(oldTaxable);
    expect(d.line('old', 'tax.annual')).toBe(taxOn(oldTaxable, OLD));
    expect(d.tds('tds.deducted_here')).toBe(augDirector.amount);
    // Seven pay months are left: the shortfall is recovered over them.
    expect(d.amount).toBe(rupeeUp((taxOn(oldTaxable, OLD) - augDirector.amount + 6n) / 7n));
    expect(d.amount).toBeGreaterThan(augDirector.amount);

    const h = await sheetOf(sepRun, 'head');
    // Only what was accepted of the earlier employer's exemptions.
    expect(h.line('new', 'salary.previous_employer')).toBe(39_600_000n);
    expect(h.line('new', 'deduction.nps_employer')).toBe(2_000_000n);
    const newTaxable = roundTen(h.line('new', 'salary.net') - 7_500_000n - 2_000_000n);
    expect(h.line('new', 'tax.annual')).toBe(taxOn(newTaxable, NEW));
    expect(h.tds('tds.deducted_previous')).toBe(1_500_000n);
    expect(h.amount).toBe(
      rupeeUp((taxOn(newTaxable, NEW) - augHead.amount - 1_500_000n + 6n) / 7n),
    );
  });

  it('shows the employee the same deduction the run takes, month by month', async () => {
    const seen = await as(director, (s) => compareRegimes(s, { taxYear: '2026-27' }));
    if (seen.status !== 'ok') throw new Error(seen.status);
    const month = (key: string) => BigInt(seen.old.months.find((m) => m.month === key)!.tds);
    expect(seen.applied).toBe('old');
    expect(month('2026-08')).toBe((await sheetOf(augRun, 'director')).amount);
    expect(month('2026-09')).toBe((await sheetOf(sepRun, 'director')).amount);
    expect(seen.old.months).toHaveLength(8);
  });

  it('a declaration changed after the run was computed makes it stale until computed again', async () => {
    await declare(director, 'old', { ...DIRECTOR, parentsSenior: true });
    const stale = (await as(preparer, (s) => getRun(s, { runId: sepRun }))).stale;
    expect(stale).toEqual([
      {
        reason: 'declaration_changed',
        people: [{ id: team.fx.persons.director, name: team.fx.names.director }],
      },
    ]);
    expect((await compute(sepRun)).stale).toEqual([]);
  });

  /** Payroll accepts a rent line: September counts accepted amounts only. */
  const acceptRent = async (line: NonNullable<DeclarationDataInput['rent']>[number]) => {
    const personId = team.fx.persons.director;
    const itemKey = `rent:${line.from}:${line.to}:${line.city}`;
    await uploadProofForTest(db(), director, store, { taxYear: '2026-27', itemKey });
    const record = await as(verifier, (s) => getDeclarationRecord(s, { personId }));
    await as(verifier, (s) =>
      decideProof(s, {
        personId,
        taxYear: '2026-27',
        versionNo: record.inForce!.versionNo,
        itemKey,
        proofIds: record.items.find((i) => i.key === itemKey)!.proofs.map((p) => p.id),
        outcome: 'accepted',
        amount: line.monthlyRent,
      }),
    );
  };

  /** What blocks the director in the September run, computed again. */
  const blockedInSeptember = async () => {
    await compute(sepRun);
    const { checks } = await as(preparer, (s) => runChecks(s, { runId: sepRun }));
    return (checks.find((c) => c.key === 'engine_blocked')?.items ?? []).filter(
      (i) => i.personName === team.fx.names.director,
    );
  };

  /** The earlier months the director's comparison says will stop the run. */
  const warnedMonths = async () => {
    const seen = await as(director, (s) => compareRegimes(s, { taxYear: '2026-27' }));
    if (seen.status !== 'ok') throw new Error(seen.status);
    return seen.rentMonthsWithoutPay;
  };

  it('rent declared for a month with no pay on record stops the run for that person', async () => {
    const april = { ...RENT, from: '2026-04-01' };
    await declare(director, 'old', { ...DIRECTOR, rent: [april] });
    await acceptRent(april);
    expect(await blockedInSeptember()).toEqual([
      expect.objectContaining({ detail: 'TAX_HISTORY_INCOMPLETE' }),
    ]);
    await expect(as(preparer, (s) => sendForVerification(s, { runId: sepRun }))).rejects.toThrow(
      'errors.payrollRun.blockingChecks',
    );
    // April to July: rent declared, nothing paid by this system.
    expect(await warnedMonths()).toBe(4);

    await declare(director, 'old', DIRECTOR);
    expect(await blockedInSeptember()).toEqual([]);
    expect(await warnedMonths()).toBe(0);
  });

  it('counts a month in no pay group with the months not paid here', async () => {
    // The group's settings start in May: in April the director is in no pay group.
    const settingsFrom = (effectiveFrom: string) =>
      db()
        .update(payrollPayGroupVersions)
        .set({ effectiveFrom })
        .where(eq(payrollPayGroupVersions.payGroupId, team.payGroupId));
    await settingsFrom('2026-05-01');
    try {
      // Both causes: April in no group, May to July not paid by this system.
      await declare(director, 'old', { ...DIRECTOR, rent: [{ ...RENT, from: '2026-04-01' }] });
      expect(await blockedInSeptember()).toHaveLength(1);
      expect(await warnedMonths()).toBe(4);

      // The only gap in the rent is the month in no pay group.
      const aprilOnly = { ...RENT, from: '2026-04-01', to: '2026-04-30' };
      await declare(director, 'old', { ...DIRECTOR, rent: [aprilOnly, RENT] });
      await acceptRent(aprilOnly);
      expect(await blockedInSeptember()).toEqual([
        expect.objectContaining({ detail: 'TAX_NO_PAY_GROUP' }),
      ]);
      expect(await warnedMonths()).toBe(1);
    } finally {
      await settingsFrom('2026-01-01');
      await declare(director, 'old', DIRECTOR);
    }
    expect(await blockedInSeptember()).toEqual([]);
  });

  it('never turns a declaration it may not read into a quiet, wrong tax', async () => {
    // A run being computed: a refusal blocks the person, by name.
    // The real source, asked as someone the database refuses (another employee) while it reads.
    const asUser = (s: Parameters<typeof declarationSource.declarationFor>[0], userId: string) =>
      s.tx.execute(sql`select set_config('app.user_id', ${userId}, true)`);
    let refused = 0;
    registerTaxDeclarationSource({
      ...declarationSource,
      declarationFor: async (s, query) => {
        await asUser(s, bala.userId!);
        const answer = await declarationSource.declarationFor(s, query);
        await asUser(s, s.actor.userId!);
        if (answer === 'withheld') refused += 1;
        return answer;
      },
    });
    await compute(sepRun);
    expect(refused).toBeGreaterThan(0);
    const blocked = (await as(preparer, (s) => runChecks(s, { runId: sepRun }))).checks.find(
      (c) => c.key === 'engine_blocked',
    )!;
    expect(blocked.items).toContainEqual(
      expect.objectContaining({
        personName: team.fx.names.director,
        detail: 'DECLARATION_WITHHELD',
      }),
    );
    await expect(as(preparer, (s) => sendForVerification(s, { runId: sepRun }))).rejects.toThrow(
      'errors.payrollRun.blockingChecks',
    );
    registerTaxDeclarationsModule();
    await compute(sepRun);
    // A preview by someone who may not compute runs (the benefits package previews pay from an
    // employee's or an HR user's session, adding the one right to read pay).
    const previewing = (actor: Actor): Actor => ({
      ...actor,
      grants: [
        ...actor.grants,
        {
          permission: 'payroll.result.read',
          scopeType: 'all',
          scopeRef: null,
          departmentIds: [],
          roleKey: 'preview',
        },
      ],
    });
    const preview = (actor: Actor) =>
      as(previewing(actor), (s) =>
        previewPersonPay(s, {
          payGroupId: team.payGroupId,
          month: '2026-09',
          personId: team.fx.persons.director,
        }),
      );
    const own = await preview(director);
    expect(own.declarationWithheld).toBeUndefined();
    expect(own.input!.tax.regime).toBe('old');
    expect(own.input!.tax.details!.claims).toHaveProperty('investments');
    for (const actor of [head, team.hr]) {
      const other = await preview(actor);
      expect(other.declarationWithheld).toBe(true);
      expect(other.input!.tax.regime).toBe('new');
      expect(other.input!.tax.details?.claims).toBeUndefined();
    }
  });

  it('tells a run computed before the migration to compute again, and leaves a locked one', async () => {
    const folder = new URL('../../../db/migrations/', import.meta.url);
    const statement = readdirSync(folder)
      .filter((name) => name.endsWith('.sql'))
      .flatMap((name) =>
        readFileSync(new URL(name, folder), 'utf8').split('--> statement-breakpoint'),
      )
      .find((part) => part.includes('computed-before-tax-declarations'))!;
    const locked = async () =>
      (
        await db()
          .select({ fingerprint: payrollRuns.fingerprint })
          .from(payrollRuns)
          .where(eq(payrollRuns.id, augRun))
      )[0];
    const before = await locked();
    const stale = async () => (await as(preparer, (s) => getRun(s, { runId: sepRun }))).stale;
    expect(await stale()).toEqual([]);
    await db().execute(sql.raw(statement));
    const [finding] = await stale();
    expect(finding!.reason).toBe('declaration_changed');
    expect(finding!.people.map((p) => p.id)).toContain(team.fx.persons.chetan);
    expect(await locked()).toEqual(before);
    expect((await compute(sepRun)).stale).toEqual([]);
  });
});
