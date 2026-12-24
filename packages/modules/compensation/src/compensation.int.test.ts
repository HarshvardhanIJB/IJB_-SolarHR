import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, like, sql } from '@solarhr/db/orm';
import {
  approvalRequests,
  auditLog,
  notifications,
  payAssignments,
  salaryStructureVersions,
} from '@solarhr/db';
import {
  AccessDeniedError,
  approveRequest,
  businessDate,
  getFieldCipher,
  NotFoundError,
  rejectRequest,
  sendBackRequest,
  ValidationError,
  withScope,
  type Actor,
} from '@solarhr/core';
import { databaseTestGate } from '@solarhr/core/testing';
import { computeEmployee } from '@solarhr/payroll';
import { registerPeopleModule, careerTimeline } from '@solarhr/module-people';
import { registerOrgModule, positionIdsByCode } from '@solarhr/module-org';
import {
  checkSalaryBand,
  createRequisition,
  registerSalaryBandCheck,
  resetSalaryBandCheck,
} from '@solarhr/module-recruitment';
import { seedRecruitmentForTest } from '@solarhr/module-recruitment/testing';
import {
  checkBudgetAgainstBand,
  contributionOverview,
  createDraftVersion,
  createStructure,
  entitlementsFor,
  gradePolicyFor,
  listComponents,
  listExceptions,
  listStructures,
  payOverview,
  payrollInputFor,
  policyBook,
  policyMatrix,
  proposeContribution,
  proposeGradeMap,
  proposePayAssignment,
  registerCompensationModule,
  requestException,
  revealException,
  revealPayAssignment,
  salaryBandFor,
  saveComponent,
  saveDraftVersion,
  StructureInvalidError,
  submitStructureVersion,
  validateStoredVersion,
  wageFlagsByCategory,
  computeSample,
  salaryBand,
  type DraftInput,
} from './index';
import {
  actorByEmail,
  createCompStaff,
  REVIEWER_EMAIL,
  seedCompensationForTest,
  type TestStaff,
} from './testing';
import { createSeededTestDatabase, type SeededTestDatabase } from '@solarhr/core/testing';

registerOrgModule();
registerPeopleModule();
registerCompensationModule();
const gate = await databaseTestGate();
const errorOf = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: unknown) => error,
  );

describe.skipIf(!gate.available)('compensation (database)', () => {
  let t: SeededTestDatabase;
  let reviewer: Actor;
  let hr2: TestStaff;
  const as = async <R>(
    who: string | Actor | TestStaff,
    work: Parameters<typeof withScope<R>>[2],
  ) => {
    const actor =
      typeof who === 'string'
        ? await t.actor(who)
        : 'actor' in who && typeof who.actor === 'function'
          ? await who.actor()
          : (who as Actor);
    return withScope(t.client.db, actor, work);
  };
  const employment = (seat: string) => t.id(`employment:${seat}`);
  const approve = (who: Actor, requestId: string) => as(who, (s) => approveRequest(s, requestId));
  const NEHA = 'POS-0012'; // Site Engineer, L6, DHP, no demo pay
  const SAMEER = 'POS-0005'; // Senior Design Engineer, L4, has demo pay

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedCompensationForTest(t);
    await seedRecruitmentForTest(t);
    reviewer = await actorByEmail(t, REVIEWER_EMAIL);
    hr2 = await createCompStaff(t, { name: 'Hema Demo-Second', roleKey: 'hr_admin' });
  }, 600_000);
  afterAll(() => t?.drop());

  // ------------------------------------------------------------------ seeded policy and structures

  it('serves the grade policy matrix, bands and entitlements from the policy packs', async () => {
    const matrix = await as('hradmin', (s) => policyMatrix(s, '2026-06-01'));
    expect(matrix.map((r) => r.grade.code)).toEqual([
      'C-SUITE',
      'L1',
      'L2',
      'L3',
      'L4',
      'L5',
      'L6',
      'L7',
      'L8',
      'L9',
    ]);
    for (const row of matrix) {
      expect(row.policy.band!.minPaise).toBeLessThan(row.policy.band!.maxPaise);
      expect(row.policy.noticeDays).not.toBeNull();
      expect(row.allowances.find((a) => a.key === 'hra')!.paise).not.toBeNull();
    }
    // Before the first version the grade has no band: nothing is made up.
    const early = await as('hradmin', (s) => salaryBandFor(s, 'L4', '2020-01-01'));
    expect(early).toBeNull();
    const policy = await as('hradmin', (s) => gradePolicyFor(s, 'L4', '2026-06-01'));
    expect(policy.travelClass).toBeTruthy();
    const ent = await as('hradmin', (s) => entitlementsFor(s, 'L4', '2026-06-01'));
    expect(ent.find((e) => e.key === 'daily')!.byTier).toBeTruthy();
  });

  it('derives PF, ESI and bonus flags per category from the wage definition', async () => {
    const { flags } = await as('hradmin', (s) => wageFlagsByCategory(s, '2026-06-01'));
    expect(flags.basic).toMatchObject({ pf: true, esi: true, bonus: true });
    expect(flags.hra!.pf).toBe(false);
  });

  it('maps every grade to the seeded structure by date', async () => {
    const list = await as('hradmin', (s) => listStructures(s));
    const std = list.find((x) => x.code === 'STD')!;
    expect(std.gradeCodes).toHaveLength(10);
    expect(std.openVersion).toBeNull();
  });

  // ------------------------------------------------------------------ structures

  const components = async () => {
    const library = await as('hradmin', (s) => listComponents(s));
    const pick = (code: string) => {
      const c = library.find((x) => x.code === code)!;
      return {
        code: c.code,
        revision: c.revision,
        label: c.label,
        category: c.category,
        formula: c.formula,
        eligibility: c.eligibility,
        paid: c.paid,
        taxable: c.taxable,
        prorate: c.prorate,
      };
    };
    return pick;
  };

  it('refuses to submit a structure that breaks the wage rule, naming the components and the amount', async () => {
    const pick = await components();
    const structure = await as('hradmin', (s) =>
      createStructure(s, { code: 'BAD', name: 'Heavy allowances' }),
    );
    const input: DraftInput = {
      effectiveFrom: '2026-06-01',
      grades: ['L3', 'L4'],
      components: [
        { ...pick('basic'), formula: 'round_rupee(annual_pay * 15% / 12)' },
        { ...pick('hra'), formula: 'round_rupee(annual_pay * 55% / 12)' },
        pick('conveyance'),
        pick('mobile'),
        pick('special'),
      ],
    };
    const draft = await as('hradmin', (s) => createDraftVersion(s, structure.id, input));
    expect(draft.report.ok).toBe(false);
    const thrown = await errorOf(as('hradmin', (s) => submitStructureVersion(s, draft.id)));
    expect(thrown).toBeInstanceOf(StructureInvalidError);
    const report = (thrown as StructureInvalidError).report;
    const finding = report.findings[0]!;
    expect(finding.components.map((c) => c.code)).toContain('hra');
    expect(finding.excessPaise).toBeGreaterThan(0n);
    expect(finding.capSharePercent).not.toBeNull();
    // Nothing was sent for approval and the draft is still a draft.
    const [row] = await t.client.db
      .select()
      .from(salaryStructureVersions)
      .where(eq(salaryStructureVersions.id, draft.id));
    expect(row!.status).toBe('draft');

    // Fix it, save, submit: the maker cannot approve; a second person does.
    await as('hradmin', (s) =>
      saveDraftVersion(s, draft.id, {
        ...input,
        components: [
          { ...pick('basic'), formula: 'round_rupee(annual_pay * 50% / 12)' },
          { ...pick('hra'), formula: 'round_rupee(basic * 40%)' },
          pick('conveyance'),
          pick('mobile'),
          pick('special'),
        ],
      }),
    );
    expect((await as('hradmin', (s) => validateStoredVersion(s, draft.id))).ok).toBe(true);
    const submitted = await as('hradmin', (s) => submitStructureVersion(s, draft.id));
    expect(
      await errorOf(approve(await t.actor('hradmin'), submitted.approvalRequestId)),
    ).toBeInstanceOf(AccessDeniedError);
    await approve(reviewer, submitted.approvalRequestId);
    const [approved] = await t.client.db
      .select()
      .from(salaryStructureVersions)
      .where(eq(salaryStructureVersions.id, draft.id));
    expect(approved!.status).toBe('active');

    // An approved version is never edited: the database refuses.
    const edit = await errorOf(
      t.client.pool.query(
        `update salary_structure_versions set components = '[]'::jsonb where id = $1`,
        [draft.id],
      ),
    );
    expect(String(edit)).toMatch(/never edited/);
    // Mapping it to a grade needs approval too, and re-checks the wage rule against that band.
    const grade = t.id('grade:L3');
    const map = await as('hradmin', (s) =>
      proposeGradeMap(s, {
        gradeId: grade,
        structureId: structure.id,
        effectiveFrom: '2026-06-01',
      }),
    );
    await approve(reviewer, map.approvalRequestId);
  });

  it('sends a structure back to draft, lets the maker change it and resubmit it', async () => {
    const pick = await components();
    const structure = await as('hradmin', (s) =>
      createStructure(s, { code: 'SB1', name: 'Send back' }),
    );
    const input: DraftInput = {
      effectiveFrom: '2026-07-01',
      grades: ['L2'],
      components: [pick('basic'), pick('hra'), pick('conveyance'), pick('mobile'), pick('special')],
    };
    const draft = await as('hradmin', (s) => createDraftVersion(s, structure.id, input));
    const sub = await as('hradmin', (s) => submitStructureVersion(s, draft.id));
    await as(reviewer, (s) =>
      sendBackRequest(s, sub.approvalRequestId, { comment: 'Please add a note first.' }),
    );
    const [back] = await t.client.db
      .select()
      .from(salaryStructureVersions)
      .where(eq(salaryStructureVersions.id, draft.id));
    expect(back!.status).toBe('draft');
    await as('hradmin', (s) =>
      saveDraftVersion(s, draft.id, { ...input, changeNote: 'Note added.' }),
    );
    const again = await as('hradmin', (s) => submitStructureVersion(s, draft.id));
    expect(again.approvalRequestId).toBe(sub.approvalRequestId); // same request, next round
    await as(reviewer, (s) =>
      rejectRequest(s, again.approvalRequestId, { comment: 'Not needed any more.' }),
    );
    const [rejected] = await t.client.db
      .select()
      .from(salaryStructureVersions)
      .where(eq(salaryStructureVersions.id, draft.id));
    expect(rejected!.status).toBe('rejected');
  });

  it('keeps structure versions effective-dated: a new approved version ends the one before it', async () => {
    const pick = await components();
    const list = await as('hradmin', (s) => listStructures(s));
    const std = list.find((x) => x.code === 'STD')!;
    const draft = await as('hradmin', (s) =>
      createDraftVersion(s, std.id, {
        effectiveFrom: '2026-10-01',
        grades: ['L4'],
        changeNote: 'Second version.',
        components: [
          pick('basic'),
          pick('hra'),
          pick('conveyance'),
          pick('mobile'),
          pick('special'),
        ],
      }),
    );
    const sub = await as('hradmin', (s) => submitStructureVersion(s, draft.id));
    await approve(reviewer, sub.approvalRequestId);
    const rows = await t.client.db
      .select({
        no: salaryStructureVersions.versionNo,
        from: salaryStructureVersions.effectiveFrom,
        to: salaryStructureVersions.effectiveTo,
        status: salaryStructureVersions.status,
      })
      .from(salaryStructureVersions)
      .where(eq(salaryStructureVersions.structureId, std.id))
      .orderBy(salaryStructureVersions.versionNo);
    expect(rows).toEqual([
      { no: 1, from: '2026-04-01', to: '2026-09-30', status: 'superseded' },
      { no: 2, from: '2026-10-01', to: null, status: 'active' },
    ]);
    // Two approved versions can never cover the same day.
    const overlap = await errorOf(
      t.client.pool.query(
        `insert into salary_structure_versions (org_id, structure_id, version_no, effective_from, status, components)
         values ($1, $2, 9, '2026-08-01', 'active', '[]')`,
        [t.orgId, std.id],
      ),
    );
    expect(String(overlap)).toMatch(/approved row covering/);
  });

  // ------------------------------------------------------------------ pay assignments

  const ANNUAL_NEHA = '70000000'; // ₹7,00,000 a year (invented), inside the L6 band

  it('assigns pay: sealed at rest, masked everywhere, a second person approves, the previous row ends', async () => {
    const proposed = await as('hradmin', (s) =>
      proposePayAssignment(s, employment(NEHA), {
        annualPay: ANNUAL_NEHA,
        effectiveFrom: '2026-06-01',
        reason: 'joining',
        note: 'Test.',
      }),
    );
    // Sealed at rest: the row holds an envelope, not the figure.
    const [row] = await t.client.db
      .select()
      .from(payAssignments)
      .where(eq(payAssignments.id, proposed.id));
    expect(row!.annualPayEnc).toMatch(/^v1\./);
    expect(JSON.stringify(row)).not.toContain(ANNUAL_NEHA);
    expect(JSON.stringify(row)).not.toContain('700000');
    const clear = await getFieldCipher().decrypt(row!.annualPayEnc, {
      orgId: t.orgId,
      purpose: 'pay_assignments.annual_pay',
    });
    expect(clear).toBe(ANNUAL_NEHA);

    // The maker cannot approve their own proposal; the second person can.
    expect(
      await errorOf(approve(await t.actor('hradmin'), proposed.approvalRequestId)),
    ).toBeInstanceOf(AccessDeniedError);
    await approve(reviewer, proposed.approvalRequestId);

    const overview = await as('hradmin', (s) => payOverview(s, employment(NEHA)));
    expect(overview.current!.amount).toBe('••••••');
    expect(overview.current!.place).toMatchObject({ state: 'within' });
    expect(JSON.stringify(overview)).not.toContain('700000');
    expect(overview.canReveal).toBe(true);
  });

  it('puts no amount in the audit log, approval titles, facts or notifications', async () => {
    const db = t.client.db;
    const audit = await db.select().from(auditLog).where(eq(auditLog.orgId, t.orgId));
    const approvals = await db
      .select()
      .from(approvalRequests)
      .where(like(approvalRequests.entityType, 'compensation.%'));
    const notes = await db.select().from(notifications).where(eq(notifications.orgId, t.orgId));
    const text = JSON.stringify([audit, approvals, notes], (_k, v) =>
      typeof v === 'bigint' ? v.toString() : v,
    );
    for (const figure of [ANNUAL_NEHA, '700000', '7,00,000']) expect(text).not.toContain(figure);
    // Nor any demo pay: the seeded amounts are sealed the same way.
    expect(approvals.every((a) => !/\d{6,}/.test(a.title))).toBe(true);
  });

  it('reveals the amount only with permission, a reason and an audit row written first', async () => {
    const view = await as('hradmin', (s) => payOverview(s, employment(NEHA)));
    const id = view.current!.id;
    expect(await errorOf(as('hradmin', (s) => revealPayAssignment(s, id, '')))).toMatchObject({
      code: 'errors.compensation.reasonRequired',
    });
    // hr_executive may manage pay but holds no reveal permission.
    const execAll = await createCompStaff(t, { name: 'Eli Demo-Exec', roleKey: 'hr_executive' });
    expect(
      await errorOf(as(execAll, (s) => revealPayAssignment(s, id, 'Checking the offer letter'))),
    ).toBeInstanceOf(AccessDeniedError);
    const before = await t.client.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.action, 'reveal'), eq(auditLog.entityType, 'compensation.pay')));
    const revealed = await as('hradmin', (s) =>
      revealPayAssignment(s, id, 'Checking the offer letter'),
    );
    expect(revealed.annualPayPaise).toBe(ANNUAL_NEHA);
    expect(revealed.monthlyPaise).toBe('5833333');
    const after = await t.client.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.action, 'reveal'), eq(auditLog.entityType, 'compensation.pay')));
    expect(after.length).toBe(before.length + 1);
    const entry = after.at(-1)!;
    expect(
      JSON.stringify(entry, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)),
    ).not.toContain(ANNUAL_NEHA);
    expect(entry.metadata).toMatchObject({ kind: 'salary', reason: 'Checking the offer letter' });
  });

  it('a manager cannot read a report’s pay unless a role grants it; scope holds', async () => {
    // Farhan (POS-0004) manages Sameer (POS-0005). The hiring manager role holds no pay permission.
    expect(await errorOf(as('manager', (s) => payOverview(s, employment(SAMEER))))).toBeInstanceOf(
      AccessDeniedError,
    );
    expect(await errorOf(as('employee', (s) => payOverview(s, employment(SAMEER))))).toBeInstanceOf(
      AccessDeniedError,
    );
    // An entity-scoped HR executive sees only their entity (DHE): Neha is in DHP.
    const dhe = await createCompStaff(t, {
      name: 'Esha Demo-Entity',
      roleKey: 'hr_executive',
      scope: { entity: 'DHE' },
    });
    expect(await errorOf(as(dhe, (s) => payOverview(s, employment(NEHA))))).toBeInstanceOf(
      NotFoundError,
    );
    expect((await as(dhe, (s) => payOverview(s, employment(SAMEER)))).current).not.toBeNull();
    // A role that does grant it (here at team scope for hiring managers) shows the masked pay of a
    // report, still without the reveal permission.
    await t.client.pool.query(
      `insert into role_permissions (org_id, role_id, permission, scope_limit)
       select $1, r.id, p, 'team' from roles r, unnest(array['compensation.pay.read']) p where r.org_id = $1 and r.key = 'hiring_manager'`,
      [t.orgId],
    );
    const seen = await as('manager', (s) => payOverview(s, employment(SAMEER)));
    expect(seen.current!.amount).toBe('••••••');
    expect(seen.canReveal).toBe(false);
    expect(
      await errorOf(
        as('manager', (s) => revealPayAssignment(s, seen.current!.id, 'Curious about it')),
      ),
    ).toBeInstanceOf(AccessDeniedError);
    // …but not a peer’s: Neha is not in Farhan’s team.
    expect(await errorOf(as('manager', (s) => payOverview(s, employment(NEHA))))).toBeInstanceOf(
      NotFoundError,
    );
    await t.client.pool.query(
      `delete from role_permissions where org_id = $1 and permission = 'compensation.pay.read' and scope_limit = 'team'`,
      [t.orgId],
    );
  });

  it('keeps pay rows effective-dated without overlaps', async () => {
    // A new row must start after the latest approved one.
    expect(
      await errorOf(
        as('hradmin', (s) =>
          proposePayAssignment(s, employment(NEHA), {
            annualPay: ANNUAL_NEHA,
            effectiveFrom: '2026-06-01',
            reason: 'revision',
          }),
        ),
      ),
    ).toMatchObject({ code: 'errors.compensation.overlap' });
    const second = await as('hradmin', (s) =>
      proposePayAssignment(s, employment(NEHA), {
        annualPay: '90000000',
        effectiveFrom: '2026-09-01',
        reason: 'revision',
      }),
    );
    // Only one pending change per employment.
    expect(
      await errorOf(
        as('hradmin', (s) =>
          proposePayAssignment(s, employment(NEHA), {
            annualPay: '91000000',
            effectiveFrom: '2026-10-01',
            reason: 'revision',
          }),
        ),
      ),
    ).toMatchObject({ code: 'errors.compensation.changePending' });
    await approve(reviewer, second.approvalRequestId);
    const rows = await t.client.db
      .select({
        from: payAssignments.effectiveFrom,
        to: payAssignments.effectiveTo,
        status: payAssignments.status,
      })
      .from(payAssignments)
      .where(eq(payAssignments.employmentId, employment(NEHA)))
      .orderBy(payAssignments.effectiveFrom);
    expect(rows).toEqual([
      { from: '2026-06-01', to: '2026-08-31', status: 'superseded' },
      { from: '2026-09-01', to: null, status: 'active' },
    ]);
    const clash = await errorOf(
      t.client.pool.query(
        `insert into pay_assignments (org_id, employment_id, structure_version_id, annual_pay_enc, effective_from, reason, status)
         select org_id, employment_id, structure_version_id, annual_pay_enc, '2026-07-01', 'revision', 'active' from pay_assignments limit 1`,
      ),
    );
    expect(String(clash)).toMatch(/approved row covering/);
  });

  it('refuses pay that breaks the wage rule for the structure, and dates outside the employment', async () => {
    const err = await errorOf(
      as('hradmin', (s) =>
        proposePayAssignment(s, employment('POS-0007'), {
          annualPay: '1',
          effectiveFrom: '2020-01-01',
          reason: 'joining',
        }),
      ),
    );
    expect(err).toBeInstanceOf(ValidationError);
    expect(
      await errorOf(
        as('hradmin', (s) =>
          proposePayAssignment(s, employment('POS-0007'), {
            annualPay: 'abc',
            effectiveFrom: '2026-06-01',
            reason: 'joining',
          }),
        ),
      ),
    ).toBeInstanceOf(ValidationError);
  });

  // ------------------------------------------------------------------ contribution settings

  it('records contribution settings with approval and mirrors them into payroll input', async () => {
    const c = await as('hradmin', (s) =>
      proposeContribution(s, employment(NEHA), {
        effectiveFrom: '2026-06-01',
        pfMember: true,
        pfRestrictToCeiling: false,
        pfEpsMember: true,
        pfVoluntary: { kind: 'percent', percent: '2' },
        stateCode: 'GJ',
        ptIsWoman: true,
        lwfApplicable: true,
        minWage: null,
      }),
    );
    expect(await errorOf(approve(await t.actor('hradmin'), c.approvalRequestId))).toBeInstanceOf(
      AccessDeniedError,
    );
    await approve(reviewer, c.approvalRequestId);
    const view = await as('hradmin', (s) => contributionOverview(s, employment(NEHA)));
    expect(view.current).toMatchObject({
      pfRestrictToCeiling: false,
      stateCode: 'GJ',
      ptIsWoman: true,
    });
    expect(view.current!.pfVoluntary).toEqual({ kind: 'percent', percent: '2' });
  });

  // ------------------------------------------------------------------ payroll input

  it('payrollInputFor runs through the engine and reproduces the designer’s breakdown', async () => {
    const period = { from: '2026-10-01', to: '2026-10-31', payDate: '2026-10-31' };
    const parts = await as('payroll', (s) => payrollInputFor(s, employment(NEHA), period));
    expect(parts.problems).toEqual([]);
    expect(parts.scope).toMatchObject({ country: 'IN', state: 'GJ', grade: 'L6' });
    expect(parts.salary).toHaveLength(1);
    expect(parts.statutory!.pf).toMatchObject({
      restrictToCeiling: false,
      voluntary: { percent: '2' },
    });

    const book = await as('payroll', (s) => policyBook(s));
    const input = {
      employeeId: 'E1',
      period,
      scope: parts.scope,
      employment: { joiningDate: '2026-06-01' },
      salary: parts.salary,
      statutory: parts.statutory!,
      time: { lopDays: '0' },
      oneOffEarnings: [],
      deductions: [],
      carryForwards: [],
      tax: {
        regime: 'new' as const,
        ageBand: 'below_60' as const,
        resident: true,
        ytdTaxableSalary: 0n,
        ytdTds: 0n,
      },
      ytd: { professionalTax: 0n, ptBasisGrossBefore: 0n },
      policy: (await import('./preview')).PREVIEW_POLICY,
      history: [],
    };
    const real = computeEmployee(book, input);
    expect(real.lines.some((l) => l.code === 'earning.basic')).toBe(true);

    // The designer's sample for the same structure, pay and settings gives the same lines.
    const list = await as('hradmin', (s) => listStructures(s));
    const std = list.find((x) => x.code === 'STD')!;
    const { getStructure } = await import('./structures');
    const detail = await as('hradmin', (s) => getStructure(s, std.id));
    const version = detail.versions.find((v) => v.versionNo === 2)!;
    const sample = computeSample({
      book,
      components: version.components,
      annualPaise: BigInt('90000000'),
      gradeCode: 'L6',
      date: '2026-10-15',
      state: 'GJ',
      statutory: parts.statutory!,
    });
    const shape = (r: typeof real) => r.lines.map((l) => [l.code, l.amount.toString()]);
    expect(shape(sample)).toEqual(shape(real));
    expect(sample.totals.gross).toBe(real.totals.gross);
    // Monthly pay is the twelfth of the annual figure, split by the structure.
    const gross = real.lines
      .filter((l) => l.section === 'earnings')
      .reduce((a, l) => a + l.amount, 0n);
    expect(gross).toBe(7500000n); // a twelfth of ₹9,00,000
  });

  it('payrollInputFor needs its own permission and reports what is missing', async () => {
    expect(
      await errorOf(
        as('hrexec', (s) =>
          payrollInputFor(s, employment(NEHA), {
            from: '2026-10-01',
            to: '2026-10-31',
            payDate: '2026-10-31',
          }),
        ),
      ),
    ).toBeInstanceOf(AccessDeniedError);
    const parts = await as('payroll', (s) =>
      payrollInputFor(s, employment('POS-0012'), {
        from: '2026-05-01',
        to: '2026-05-31',
        payDate: '2026-05-31',
      }),
    );
    expect(parts.problems).toContain('NO_PAY_ASSIGNMENT');
    expect(parts.problems).toContain('NO_CONTRIBUTION_SETTINGS');
    expect(parts.statutory).toBeNull();
  });

  // ------------------------------------------------------------------ exceptions

  it('decides an allowance exception through the approval engine, amount masked', async () => {
    const e = await as('hradmin', (s) =>
      requestException(s, employment(SAMEER), {
        allowanceKey: 'conveyance',
        amount: '99900000',
        reason: 'Site visits three days a week this quarter.',
        fromDate: '2026-07-01',
        toDate: '2026-09-30',
      }),
    );
    expect(await errorOf(approve(await t.actor('hradmin'), e.approvalRequestId))).toBeInstanceOf(
      AccessDeniedError,
    );
    const list = await as('hradmin', (s) =>
      listExceptions(s, { employmentId: employment(SAMEER) }),
    );
    expect(list[0]).toMatchObject({ amount: '••••••', aboveEntitlement: true, status: 'pending' });
    await approve(reviewer, e.approvalRequestId);
    expect((await as('hradmin', (s) => listExceptions(s))).find((x) => x.id === e.id)!.status).toBe(
      'active',
    );
    expect(
      (await as('hradmin', (s) => revealException(s, e.id, 'Reviewing the request'))).amountPaise,
    ).toBe('99900000');
  });

  // ------------------------------------------------------------------ band check and timeline

  it('checks a requisition budget against the band of its grade', async () => {
    registerSalaryBandCheck(async (s, input) =>
      checkBudgetAgainstBand(s, {
        gradeCode: input.gradeCode,
        minPaise: input.minPaise,
        maxPaise: input.maxPaise,
        asOf: input.asOf,
      }),
    );
    try {
      const book = await as('hradmin', (s) => policyBook(s));
      // A requisition refuses a joining date that has passed, so it is worked out from today.
      const joining = businessDate('Asia/Kolkata', new Date(Date.now() + 60 * 86_400_000));
      const band = salaryBand(book, 'L6', joining)!;
      const ids = await as('hradmin', (s) => positionIdsByCode(s, ['POS-0006']));
      const draft = (min: bigint, max: bigint) => ({
        positionId: ids.get('POS-0006')!,
        budgetMinPaise: min.toString(),
        budgetMaxPaise: max.toString(),
        targetJoinDate: joining,
        justification: 'Needed to keep project designs on schedule this year.',
      });
      expect(
        await errorOf(
          as('hradmin', (s) => createRequisition(s, draft(band.minPaise, band.maxPaise + 100n))),
        ),
      ).toMatchObject({ code: 'errors.compensation.budgetAboveBand' });
      expect(
        await errorOf(
          as('hradmin', (s) => createRequisition(s, draft(band.minPaise - 100n, band.maxPaise))),
        ),
      ).toMatchObject({ code: 'errors.compensation.budgetBelowBand' });
      const ok = await as('hradmin', (s) =>
        createRequisition(s, draft(band.minPaise, band.maxPaise)),
      );
      expect(ok.state).toBe('draft');
      // A requisition that declares only an upper limit (the minimum is stored as 0) is judged on the maximum.
      const analyst = (await as('hradmin', (s) => positionIdsByCode(s, ['POS-0010']))).get(
        'POS-0010',
      )!;
      const sales = salaryBand(book, 'L3', joining)!; // the seat's grade
      const maxOnly = (max: bigint) => ({
        positionId: analyst,
        budgetMaxPaise: max.toString(),
        targetJoinDate: joining,
        justification: 'Needed to keep the analysis work on schedule this year.',
      });
      expect(
        await errorOf(as('hradmin', (s) => createRequisition(s, maxOnly(sales.maxPaise + 100n)))),
      ).toMatchObject({ code: 'errors.compensation.budgetAboveBand' });
      expect(
        (await as('hradmin', (s) => createRequisition(s, maxOnly(sales.maxPaise / 2n)))).state,
      ).toBe('draft');
      // A grade with no band in force is not blocked: there is nothing to check against.
      const early = await as('hradmin', (s) =>
        checkSalaryBand(s, {
          gradeId: t.id('grade:L6'),
          gradeCode: 'L6',
          gradeRank: 6,
          minPaise: 1n,
          maxPaise: 2n,
          asOf: '2020-01-01',
          departmentId: t.id('department:ENG'),
          legalEntityId: null,
        }),
      );
      expect(early).toEqual({ ok: true });
    } finally {
      resetSalaryBandCheck();
    }
  });

  it('judges a declared budget against the band: a missing minimum is not judged, the maximum always is', async () => {
    const book = await as('hradmin', (s) => policyBook(s));
    const band = salaryBand(book, 'L6', '2027-01-15')!;
    const check = (min: bigint, max: bigint) =>
      as('hradmin', (s) =>
        checkBudgetAgainstBand(s, {
          gradeCode: 'L6',
          minPaise: min,
          maxPaise: max,
          asOf: '2027-01-15',
        }),
      );
    const mid = (band.minPaise + band.maxPaise) / 2n;
    expect(await check(0n, mid)).toEqual({ ok: true }); // max only, inside
    expect(await check(band.minPaise, band.maxPaise)).toEqual({ ok: true }); // inside
    expect(await check(0n, band.maxPaise + 1n)).toMatchObject({
      code: 'errors.compensation.budgetAboveBand',
    }); // max above
    expect(await check(0n, band.minPaise - 1n)).toMatchObject({
      code: 'errors.compensation.budgetBelowBand',
    }); // max below the band
    expect(await check(band.minPaise - 1n, mid)).toMatchObject({
      code: 'errors.compensation.budgetBelowBand',
    }); // min below
    expect(await check(mid, band.maxPaise)).toEqual({ ok: true });
  });

  it('shows pay revisions on the career timeline without amounts, restricted for others', async () => {
    const personId = t.id(`person:${NEHA}`);
    const full = await as('hradmin', (s) => careerTimeline(s, personId));
    const pay = full.filter((e) => e.source === 'compensation');
    expect(pay.map((e) => e.date)).toEqual(expect.arrayContaining(['2026-06-01', '2026-09-01']));
    expect(JSON.stringify(pay)).not.toMatch(/\d{5,}/);
    // A viewer who may read the full record but not pay sees one restricted row, no detail.
    await t.client.pool.query(
      `insert into role_permissions (org_id, role_id, permission) select $1, r.id, 'people.profile.read' from roles r where r.org_id = $1 and r.key = 'interviewer' on conflict do nothing`,
      [t.orgId],
    );
    const records = await createCompStaff(t, { name: 'Hari Demo-Records', roleKey: 'interviewer' });
    const limited = (await as(records, (s) => careerTimeline(s, personId))).filter(
      (e) => e.source === 'compensation',
    );
    expect(limited).toHaveLength(1);
    expect(limited[0]).toMatchObject({ kind: 'restricted', placeholder: true });
  });

  // ------------------------------------------------------------------ permissions everywhere

  it('every service checks permission: a user with no compensation role is refused', async () => {
    const nobody = await createCompStaff(t, { name: 'Nina Demo-Nobody', roleKey: 'interviewer' });
    const e = employment(SAMEER);
    const calls: [string, () => Promise<unknown>][] = [
      ['listComponents', () => as(nobody, (s) => listComponents(s))],
      [
        'saveComponent',
        () =>
          as(nobody, (s) =>
            saveComponent(s, {
              code: 'x1',
              label: 'X',
              category: 'basic',
              formula: '₹1',
              paid: true,
              taxable: true,
              prorate: true,
            }),
          ),
      ],
      ['listStructures', () => as(nobody, (s) => listStructures(s))],
      ['createStructure', () => as(nobody, (s) => createStructure(s, { code: 'ZZ', name: 'Zed' }))],
      ['policyMatrix', () => as(nobody, (s) => policyMatrix(s, '2026-06-01'))],
      ['salaryBandFor', () => as(nobody, (s) => salaryBandFor(s, 'L4', '2026-06-01'))],
      ['wageFlagsByCategory', () => as(nobody, (s) => wageFlagsByCategory(s))],
      ['payOverview', () => as(nobody, (s) => payOverview(s, e))],
      [
        'proposePayAssignment',
        () =>
          as(nobody, (s) =>
            proposePayAssignment(s, e, {
              annualPay: '100',
              effectiveFrom: '2027-01-01',
              reason: 'revision',
            }),
          ),
      ],
      [
        'revealPayAssignment',
        () => as(nobody, (s) => revealPayAssignment(s, t.id('x'), 'Looking it up')),
      ],
      ['contributionOverview', () => as(nobody, (s) => contributionOverview(s, e))],
      [
        'proposeContribution',
        () =>
          as(nobody, (s) =>
            proposeContribution(s, e, {
              effectiveFrom: '2027-01-01',
              pfMember: true,
              pfRestrictToCeiling: true,
              pfEpsMember: true,
              stateCode: 'MH',
            }),
          ),
      ],
      ['listExceptions', () => as(nobody, (s) => listExceptions(s))],
      [
        'requestException',
        () =>
          as(nobody, (s) =>
            requestException(s, e, {
              allowanceKey: 'hra',
              amount: '100',
              reason: 'Because of reasons.',
              fromDate: '2027-01-01',
              toDate: '2027-02-01',
            }),
          ),
      ],
      [
        'payrollInputFor',
        () =>
          as(nobody, (s) =>
            payrollInputFor(s, e, { from: '2026-10-01', to: '2026-10-31', payDate: '2026-10-31' }),
          ),
      ],
    ];
    for (const [name, call] of calls) {
      const err = await errorOf(call());
      expect(err, name).toBeInstanceOf(AccessDeniedError);
    }
  });

  it('the structure and component libraries refuse bad input', async () => {
    expect(
      await errorOf(
        as('hradmin', (s) =>
          saveComponent(s, {
            code: 'bad1',
            label: 'Bad',
            category: 'nonsense',
            formula: '₹1',
            paid: true,
            taxable: true,
            prorate: true,
          }),
        ),
      ),
    ).toMatchObject({ code: 'errors.compensation.unknownCategory' });
    expect(
      await errorOf(
        as('hradmin', (s) =>
          saveComponent(s, {
            code: 'bad2',
            label: 'Bad',
            category: 'basic',
            formula: 'nope +',
            paid: true,
            taxable: true,
            prorate: true,
          }),
        ),
      ),
    ).toMatchObject({ code: 'errors.compensation.invalidFormula' });
    expect(
      await errorOf(
        as('hradmin', (s) =>
          saveComponent(s, {
            code: 'Bad Code',
            label: 'Bad',
            category: 'basic',
            formula: '₹1',
            paid: true,
            taxable: true,
            prorate: true,
          }),
        ),
      ),
    ).toMatchObject({ code: 'errors.compensation.invalidComponent' });
    // A revision is a new row; the library keeps the history.
    const before = (await as('hradmin', (s) => listComponents(s))).find((c) => c.code === 'basic')!;
    const revised = await as('hradmin', (s) =>
      saveComponent(s, {
        code: before.code,
        label: before.label,
        category: before.category,
        formula: 'round_rupee(annual_pay * 45% / 12)',
        paid: before.paid,
        taxable: before.taxable,
        prorate: before.prorate,
      }),
    );
    expect(revised.revision).toBe(before.revision + 1);
    void sql;
    void hr2;
  });
});
