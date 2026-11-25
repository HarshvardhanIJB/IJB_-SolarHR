import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { businessDate, withScope, type Actor } from '@solarhr/core';
import { createChromiumPdfRenderer, type ChromiumPdfRenderer } from '@solarhr/core/pdf';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import { addDays, listLibrary, requestAcknowledgement } from '@solarhr/module-joining';
import { makeJoiner, type MadeJoiner } from '@solarhr/module-joining/testing';
import { createStaffWithRole, type TestStaff } from '@solarhr/module-recruitment/testing';
import { addBill, createClaim, submitClaim } from '@solarhr/module-expenses';
import { setPeriodCloseClockOverride } from '@solarhr/module-period-close';
import { addEmployeeLogin, createTeamFixture, grantRole, ist, seedHomeForTest } from './testing';
import { calendarEntities, setEntityOwner } from '@solarhr/module-statutory';
import { loadHome, type HomeData } from './index';

/*
 * The rows of "what needs you today" that come from other modules' work (a joiner's tasks, new-joiner
 * files, policies to acknowledge, a payroll run waiting to be locked): for each, who sees it and who
 * does not, with real data made through the modules. The screenshots of the home take these rows out
 * of the picture (other packages' leftovers change them); this file is what proves they appear for the
 * right person.
 */

const gate = await databaseTestGate();
const TODAY = businessDate('Asia/Kolkata');

describe.skipIf(!gate.available)('rows from other modules’ work (database)', () => {
  let t: SeededTestDatabase;
  let storage: TestObjectStore;
  let renderer: ChromiumPdfRenderer;
  let hr: TestStaff;
  let approver: TestStaff;
  let itSupport: TestStaff;
  let plain: TestStaff;
  let sameer: Actor;
  let joiner: MadeJoiner;
  const as = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(t.client.db, actor, work);
  const home = (actor: Actor) => as(actor, (s) => loadHome(s));
  const rows = (data: HomeData, kind: string) => data.needsOrdered.filter((n) => n.kind === kind);
  const q = async <R = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    (await t.client.pool.query(sql, params)).rows as R[];

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedHomeForTest(t);
    storage = await createTestObjectStore();
    renderer = createChromiumPdfRenderer();
    hr = await createStaffWithRole(t, { name: 'Hana Demo-Prep', roleKey: 'hr_executive' });
    approver = await createStaffWithRole(t, { name: 'Anil Demo-Approve', roleKey: 'hr_admin' });
    itSupport = await createStaffWithRole(t, { name: 'Ila Demo-Support', roleKey: 'it_support' });
    plain = await createStaffWithRole(t, { name: 'Nikhil Demo-Plain', roleKey: 'employee' });
    sameer = await grantRole(t, 'employee', 'employee');
    joiner = await makeJoiner(
      {
        db: t.client.db,
        pool: t.client.pool,
        orgId: t.orgId,
        hr: await hr.actor(),
        approver: await approver.actor(),
        renderer,
        deps: { store: storage.store },
        prefix: 'HMN',
      },
      'open',
      {
        name: 'Uma Demo-Joiner',
        phone: '9000240001',
        joiningDate: addDays(TODAY, 10),
        validUntil: addDays(TODAY, 7),
        verified: false,
      },
    );
  }, 300_000);
  afterAll(async () => {
    setPeriodCloseClockOverride(null);
    await renderer?.close();
    await storage?.cleanup?.();
    await t?.drop();
  });

  it('joining task: a joiner’s role tasks reach the people who hold that role, and an assigned one only its assignee', async () => {
    const it = await home(await itSupport.actor());
    const tasks = rows(it, 'joining_task');
    expect(tasks.length).toBeGreaterThan(0);
    expect(tasks.every((row) => row.href === '/staff/joining/tasks')).toBe(true);
    expect(tasks.some((row) => row.detail?.startsWith('Uma Demo-Joiner:'))).toBe(true);
    // Someone with no part in it sees none of them.
    expect(rows(await home(await plain.actor()), 'joining_task')).toEqual([]);
    expect(rows(await home(sameer), 'joining_task')).toEqual([]);
    // Given to a person by name, a task is theirs alone.
    const [task] = await q<{ id: string }>(
      `select id from joining_tasks where joining_id = $1 and status = 'open' and key = 'sim_card'`,
      [joiner.joiningId],
    );
    await q(`update joining_tasks set assignee_user_id = $2 where id = $1`, [task!.id, plain.id]);
    expect(rows(await home(await plain.actor()), 'joining_task')).toHaveLength(1);
    expect(rows(await home(sameer), 'joining_task')).toEqual([]);
  });

  it('onboarding: new-joiner files waiting on HR show for the onboarding desk and for nobody else', async () => {
    await q(
      `update onboarding_items set status = 'submitted'
        where id = (select id from onboarding_items where case_id = $1 and status in ('not_started', 'in_progress') limit 1)`,
      [joiner.caseId],
    );
    const desk = rows(await home(await approver.actor()), 'onboarding');
    expect(desk).toHaveLength(1);
    expect(desk[0]).toMatchObject({ href: '/staff/hiring/onboarding' });
    expect(desk[0]!.count).toBeGreaterThan(0);
    expect(rows(await home(sameer), 'onboarding')).toEqual([]);
    expect(rows(await home(await itSupport.actor()), 'onboarding')).toEqual([]);
  });

  it('acknowledgement: a policy HR asked a person to acknowledge shows for that person only', async () => {
    const hrAdmin = await approver.actor();
    const library = await as(hrAdmin, (s) => listLibrary(s));
    const policy = library.policies.find((p) => p.versionId)!;
    const asked = await as(hrAdmin, (s) =>
      requestAcknowledgement(s, {
        policyVersionId: policy.versionId!,
        personIds: [t.id('person:POS-0005')],
      }),
    );
    expect(asked.asked).toBe(1);
    const mine = rows(await home(sameer), 'acknowledgement');
    expect(mine).toHaveLength(1);
    expect(mine[0]!.count).toBeGreaterThan(0);
    expect(rows(await home(await plain.actor()), 'acknowledgement')).toEqual([]);
  });

  it('payroll stage: an approved run waits for someone to lock it, never the person who approved it', async () => {
    const [group] = await q<{ id: string; legal_entity_id: string }>(
      `select id, legal_entity_id from payroll_pay_groups where org_id = $1 limit 1`,
      [t.orgId],
    );
    const approverUser = t.userId('hradmin');
    const [run] = await q<{ id: string }>(
      `insert into payroll_runs (org_id, pay_group_id, legal_entity_id, kind, period_from, period_to, pay_date, status, approved_by, approved_at)
       values ($1, $2, $3, 'regular', '2031-01-01', '2031-01-31', '2031-01-31', 'approved', $4, now()) returning id`,
      [t.orgId, group!.id, group!.legal_entity_id, approverUser],
    );
    const lock = rows(await home(await t.actor('payroll')), 'payroll_stage');
    expect(lock).toHaveLength(1);
    expect(lock[0]).toMatchObject({
      href: `/staff/payroll/runs/${run!.id}`,
      params: { action: 'lock' },
    });
    // The person who approved the run may not lock it; people with no payroll rights see nothing.
    expect(rows(await home(await t.actor('hradmin')), 'payroll_stage')).toEqual([]);
    expect(rows(await home(sameer), 'payroll_stage')).toEqual([]);
    // A locked run waits for the payment to be recorded, by someone other than who locked it.
    await q(`update payroll_runs set status = 'locked', locked_by = $2 where id = $1`, [
      run!.id,
      t.userId('payroll'),
    ]);
    expect(rows(await home(await t.actor('payroll')), 'payroll_stage')).toEqual([]);
  });

  it('filings due: the owner of an overdue statutory filing sees one row (HR by default), and naming another owner moves it', async () => {
    const hrAdmin = await t.actor('hradmin');
    const mine = rows(await home(hrAdmin), 'filings_due');
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ href: '/staff/compliance', overdue: true });
    expect(mine[0]!.count).toBeGreaterThan(0);
    // Nobody else owns anything yet, and a person with no calendar right sees nothing.
    expect(rows(await home(await t.actor('payroll')), 'filings_due')).toEqual([]);
    expect(rows(await home(sameer), 'filings_due')).toEqual([]);
    const entities = await as(hrAdmin, (s) => calendarEntities(s));
    for (const entity of entities)
      await as(hrAdmin, (s) =>
        setEntityOwner(s, {
          legalEntityId: entity.id,
          kind: null,
          owner: { type: 'role', ref: 'payroll' },
        }),
      );
    expect(rows(await home(await t.actor('payroll')), 'filings_due')).toHaveLength(1);
    expect(rows(await home(hrAdmin), 'filings_due')).toEqual([]);
    for (const entity of entities)
      await as(hrAdmin, (s) =>
        setEntityOwner(s, { legalEntityId: entity.id, kind: null, owner: null }),
      );
  });

  it('verification: a manager is asked to confirm their team after the period ends, until the cut-off passes it turns urgent; HR is asked to close a ready period; nobody else', async () => {
    // The fixture's cycle runs 26 September to 25 October 2026 with the cut-off on 30 October.
    const NOW = ist('2026-10-27', '10:00');
    setPeriodCloseClockOverride(() => NOW);
    const fx = await createTeamFixture(t.client.db, t.orgId, { prefix: 'HMV' });
    const lead = await addEmployeeLogin(t, {
      name: fx.names.lead,
      personId: fx.persons.lead,
      roleKey: 'hiring_manager',
    });
    const dev = await addEmployeeLogin(t, {
      name: fx.names.dev,
      personId: fx.persons.dev,
      roleKey: 'employee',
    });
    const at = (actor: Actor, now: Date) => as(actor, (s) => loadHome(s, { now }));
    const forPeriod = (data: HomeData) =>
      rows(data, 'verification').filter((r) => r.params?.from === '2026-09-26');
    const mine = forPeriod(await at(lead, NOW));
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({
      count: 3, // Asha, Bala and Chetan
      dueOn: '2026-10-30',
      overdue: false,
      href: '/staff/attendance/verification',
      params: { work: 'verify', from: '2026-09-26', to: '2026-10-25' },
    });
    // Past the cut-off the same row is urgent.
    const late = ist('2026-10-31', '10:00');
    setPeriodCloseClockOverride(() => late);
    expect(forPeriod(await at(lead, late))[0]).toMatchObject({ overdue: true });
    setPeriodCloseClockOverride(() => NOW);
    // Nobody reports to Dev; an employee with no verification right and an HR person see no confirm row.
    expect(rows(await at(dev, NOW), 'verification')).toEqual([]);
    expect(rows(await at(sameer, NOW), 'verification')).toEqual([]);
    expect(rows(await at(await approver.actor(), NOW), 'verification')).toEqual([]);
    // Once every level has confirmed, the period is ready and the people who may close it are asked.
    await q(
      `update period_close_periods set status = 'ready' where legal_entity_id = $1 and from_date = '2026-09-26'`,
      [fx.entityId],
    );
    const close = rows(await at(await t.actor('hradmin'), NOW), 'verification').filter(
      (r) => r.params?.work === 'close',
    );
    expect(close).toHaveLength(1);
    expect(close[0]!.href).toMatch(/^\/staff\/attendance\/periods\/[0-9a-f-]+\/close$/);
    expect(forPeriod(await at(lead, NOW))).toEqual([]);
    expect(rows(await at(sameer, NOW), 'verification')).toEqual([]);
  });

  it('probation: a review waits for the manager of the line, a recorded review for whoever decides, nothing for people with no part in it', async () => {
    const personId = t.id('person:POS-0005');
    const [employment] = await q<{ id: string }>(
      `select id from employments where person_id = $1 limit 1`,
      [personId],
    );
    await q(`update employment_details set confirmation_date = null where employment_id = $1`, [
      employment!.id,
    ]);
    await q(
      `insert into joining_probation_periods (org_id, employment_id, person_id, start_date, end_date, effective_from, source)
       values ($1, $2, $3, $4, $5, $4, 'conversion')`,
      [t.orgId, employment!.id, personId, addDays(TODAY, -80), addDays(TODAY, 3)],
    );
    const manager = await grantRole(t, 'manager', 'hiring_manager');
    const review = rows(await home(manager), 'probation');
    expect(review.map((r) => r.params?.work)).toEqual(['review']);
    expect(review[0]).toMatchObject({
      count: 1,
      dueOn: addDays(TODAY, 3),
      overdue: false,
      href: '/staff/people/probation',
    });
    // The person themself, and an employee who is no one's manager, are not asked.
    expect(rows(await home(sameer), 'probation')).toEqual([]);
    expect(rows(await home(await plain.actor()), 'probation')).toEqual([]);
    // A recorded review turns it into a decision for the people who may decide; the manager's row is gone.
    const [period] = await q<{ id: string }>(
      `select id from joining_probation_periods where employment_id = $1`,
      [employment!.id],
    );
    await q(
      `insert into joining_probation_reviews (org_id, employment_id, person_id, period_id, recommendation, reason, status, recorded_by)
       values ($1, $2, $3, $4, 'confirm', 'Doing well.', 'awaiting_decision', $5)`,
      [t.orgId, employment!.id, personId, period!.id, t.userId('manager')],
    );
    const decide = rows(await home(await t.actor('hradmin')), 'probation');
    expect(decide.map((r) => r.params?.work)).toContain('decision');
    expect(rows(await home(manager), 'probation').map((r) => r.params?.work)).not.toContain(
      'review',
    );
    expect(rows(await home(sameer), 'probation')).toEqual([]);
  });

  it('expenses: claims to check wait for the desk, approved ones for a payer; never for the claimant, the people with no part in it or the approver', async () => {
    const claim = await as(sameer, async (s) => {
      const made = await createClaim(s, { purpose: 'Home row check' });
      await addBill(s, made.id, {
        billDate: TODAY,
        categoryCode: 'LOCAL_TRAVEL',
        vendor: 'Demo Cabs',
        description: 'Cab to the office',
        amountPaise: 15_000n,
      });
      await submitClaim(s, made.id);
      return made;
    });
    const desk = rows(await home(await hr.actor()), 'expense_verify');
    expect(desk).toHaveLength(1);
    expect(desk[0]).toMatchObject({
      count: 1,
      href: '/staff/expenses/verify',
      dueOn: TODAY,
    });
    // The claimant, a plain employee and a payer who may not verify are not asked.
    expect(rows(await home(sameer), 'expense_verify')).toEqual([]);
    expect(rows(await home(await plain.actor()), 'expense_verify')).toEqual([]);
    expect(rows(await home(await hr.actor()), 'expense_pay')).toEqual([]);
    // Approved (by someone else): a payer is asked; the approver and the claimant are not.
    const payer = await createStaffWithRole(t, { name: 'Pia Demo-Payer', roleKey: 'payroll' });
    const approverId = (await approver.actor()).userId;
    const verifierId = (await hr.actor()).userId;
    await q(
      `update expense_claims set status = 'verified', verifier_id = $2, verified_paise = claimed_paise where id = $1`,
      [claim.id, verifierId],
    );
    await q(
      `update expense_claims set status = 'approved', approver_id = $2, approved_paise = claimed_paise where id = $1`,
      [claim.id, approverId],
    );
    expect(rows(await home(await hr.actor()), 'expense_verify')).toEqual([]);
    const pay = rows(await home(await payer.actor()), 'expense_pay');
    expect(pay).toHaveLength(1);
    expect(pay[0]).toMatchObject({ count: 1, href: '/staff/expenses/payments' });
    expect(rows(await home(sameer), 'expense_pay')).toEqual([]);
    expect(rows(await home(await approver.actor()), 'expense_pay')).toEqual([]);
    // A claim set to be paid with salary waits for the payroll run, not for a payer.
    await q(`update expense_claims set route = 'salary' where id = $1`, [claim.id]);
    expect(rows(await home(await payer.actor()), 'expense_pay')).toEqual([]);
  });
});
