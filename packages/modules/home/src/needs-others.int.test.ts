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
import { grantRole, seedHomeForTest } from './testing';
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
});
