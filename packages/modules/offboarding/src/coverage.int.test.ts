import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from '@solarhr/db/orm';
import { auditLog, exitCases, people, roleAssignments, roles } from '@solarhr/db';
import {
  approveRequest,
  listInbox,
  loadActor,
  withScope,
  type Actor,
  type ScopedSession,
} from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import { seedAssetsForTest } from '@solarhr/module-assets/testing';
import { gradePolicyFor } from '@solarhr/module-compensation';
import { simplePdf } from '@solarhr/module-joining';
import { seedJoiningForTest } from '@solarhr/module-joining/testing';
import { createPerson, startEmployment } from '@solarhr/module-org';
import { listPersonDocuments } from '@solarhr/module-people';
import { seedSettlementsForTest } from '@solarhr/module-settlements/testing';
import {
  decideExit,
  dismissProposal,
  exitOptions,
  exitWork,
  getExit,
  interviewFor,
  myExit,
  overrideClearance,
  prepareLetters,
  raiseExit,
  reopenSettlementFor,
  requestChange,
  resign,
  resubmitExit,
  runExitLetters,
  runOffboardingDaily,
  setOffboardingClockOverride,
  signOffItem,
  submitInterview,
} from './index';
import { addDays } from './pure/dates';
import { seedOffboardingForTest } from './testing';

/*
 * The rules of WP-54 the story and rule tests did not reach (review): notice by grade, the seeded
 * desk roles as they are, send back, a rejected resignation, a dismissed proposal, a settlement that
 * would not open, a refusal at approval time, the access job around midnight, the interview taken
 * by HR, a pending termination seen by its person, and the words of the letters. Invented people.
 */

const gate = await databaseTestGate();
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const ist = (day: string, time: string) => new Date(`${day}T${time}:00+05:30`);
const refusal = async (promise: PromiseLike<unknown>) => {
  try {
    await promise;
    return 'NOT REFUSED';
  } catch (error) {
    return (error as { code?: string }).code ?? (error as Error).message;
  }
};

describe.skipIf(!gate.available)('exit cases, the rest (database)', { timeout: 180_000 }, () => {
  let t: SeededTestDatabase;
  let store: TestObjectStore;
  let hrAdmin: Actor;
  let hrExec: Actor;
  // Beyond every demo grade's notice: no release is needed.
  const farDay = addDays(today, 120);
  const person = (code: string) => t.id(`person:${code}`);
  const as = <R>(actor: Actor, work: (s: ScopedSession) => Promise<R>) =>
    withScope(t.client.db, actor, work);
  const caseRow = async (id: string) =>
    (await t.client.db.select().from(exitCases).where(eq(exitCases.id, id)))[0]!;
  const link = async (code: string, userKey: string) => {
    await t.client.db
      .update(people)
      .set({ userId: null })
      .where(eq(people.userId, t.userId(userKey)));
    await t.client.db
      .update(people)
      .set({ userId: t.userId(userKey) })
      .where(eq(people.id, person(code)));
  };
  const approverFor = async (requestId: string): Promise<Actor> => {
    const { rows } = await t.client.pool.query<{ id: string }>(
      `select approver_id as id from approval_assignments
        where request_id = $1 and status = 'pending' limit 1`,
      [requestId],
    );
    return loadActor(t.client.db, { orgId: t.orgId, userId: rows[0]!.id });
  };
  const decide = async (id: string, action: 'approve' | 'reject' | 'send_back') => {
    const row = await caseRow(id);
    const approver = await approverFor(row.approvalRequestId!);
    await as(approver, (s) =>
      decideExit(s, { caseId: id, action, comment: action === 'approve' ? null : 'Look again' }),
    );
  };
  const raise = async (
    by: Actor,
    code: string,
    reason: 'end_of_contract' | 'termination' = 'end_of_contract',
  ) =>
    (
      await as(by, (s) =>
        raiseExit(s, {
          personId: person(code),
          reason,
          noticeStart: today,
          lastDay: farDay,
          release: 'none',
        }),
      )
    ).id;
  const audits = (entityId: string, action: string) =>
    t.client.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entityId, entityId), eq(auditLog.action, action)));

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    store = await createTestObjectStore();
    await seedSettlementsForTest(t);
    await seedAssetsForTest(t);
    await seedJoiningForTest(t, { store: store.store });
    await seedOffboardingForTest(t);
    hrAdmin = await t.actor('hradmin');
    hrExec = await t.actor('hrexec');
  }, 900_000);
  afterAll(async () => {
    setOffboardingClockOverride(null);
    await store?.cleanup();
    await t?.drop();
  });

  it('asks the notice of each person’s own grade', async () => {
    const { rows } = await t.client.pool.query<{ person_id: string; code: string }>(
      `select e.person_id, g.code from employments e
         join position_versions v on v.position_id = e.position_id and v.effective_to is null
         join grades g on g.id = v.grade_id
        where e.org_id = $1 and e.end_date is null and e.continued_by_employment_id is null
          and (select p.user_id from people p where p.id = e.person_id) is distinct from $2`,
      [t.orgId, hrAdmin.userId],
    );
    const seen = new Map<number, string>();
    for (const row of rows) {
      const policy = await as(hrAdmin, (s) => gradePolicyFor(s, row.code, today));
      seen.set(Number(policy.noticeDays), row.person_id);
    }
    expect(seen.size).toBeGreaterThan(1);
    for (const [days, personId] of seen)
      expect((await as(hrAdmin, (s) => exitOptions(s, { personId }))).noticeDays).toBe(days);
  });

  let first = '';
  it('lets the seeded IT and office roles sign their own item and no other, on the trail', async () => {
    first = await raise(hrExec, 'POS-0005');
    await decide(first, 'approve');
    for (const [userKey, roleKey] of [
      ['interviewer', 'it_support'],
      ['manager', 'office_admin'],
    ] as const) {
      const [role] = await t.client.db
        .select()
        .from(roles)
        .where(and(eq(roles.orgId, t.orgId), eq(roles.key, roleKey)));
      await t.client.db.insert(roleAssignments).values({
        orgId: t.orgId,
        userId: t.userId(userKey),
        roleId: role!.id,
        scopeType: 'all',
        effectiveFrom: '2024-04-01',
      });
    }
    const it = await t.actor('interviewer');
    const office = await t.actor('manager');
    const items = (await as(hrAdmin, (s) => getExit(s, first))).clearance!.items;
    const id = (department: string) => items.find((i) => i.department === department)!.id;
    expect(
      await refusal(
        as(it, (s) => signOffItem(s, { itemId: id('Administration'), status: 'cleared' })),
      ),
    ).toBe('errors.core.notFound');
    await as(it, (s) => signOffItem(s, { itemId: id('IT'), status: 'cleared' }));
    await as(office, (s) => signOffItem(s, { itemId: id('Administration'), status: 'cleared' }));
    const trail = await audits(first, 'offboarding.clearance.cleared');
    expect(trail.map((a) => (a.metadata as { item: string }).item).sort()).toEqual(['admin', 'it']);
  });

  it('records the interview for the person, and audits every other reading of it', async () => {
    const form = await as(hrExec, (s) => interviewFor(s, first));
    const answers = Object.fromEntries(
      form.questions.map((q) => [
        q.key,
        q.kind === 'rating' ? '4' : q.kind === 'yes_no' ? 'yes' : 'Invented answer',
      ]),
    );
    await as(hrExec, (s) => submitInterview(s, { caseId: first, answers }));
    const read = await as(hrAdmin, (s) => interviewFor(s, first));
    expect(read).toMatchObject({ answered: true, onBehalf: true, answers });
    expect(await audits(first, 'offboarding.interview.recorded')).toHaveLength(1);
    expect((await audits(first, 'offboarding.interview.read')).length).toBeGreaterThanOrEqual(1);
  });

  let resent = '';
  it('sends an exit back, takes it again with a new day, and approves it', async () => {
    await link('POS-0007', 'payroll');
    resent = await raise(hrExec, 'POS-0007');
    await decide(resent, 'send_back');
    expect((await caseRow(resent)).stage).toBe('sent_back');
    await as(hrExec, (s) => resubmitExit(s, { caseId: resent, lastDay: addDays(farDay, 5) }));
    expect((await caseRow(resent)).stage).toBe('pending');
    await decide(resent, 'approve');
    expect(await caseRow(resent)).toMatchObject({
      stage: 'approved',
      approvedLastDay: addDays(farDay, 5),
    });
  });

  it('leaves a rejected resignation behind: the person may resign again', async () => {
    await link('POS-0008', 'employee');
    const employee = await t.actor('employee');
    const { id } = await as(employee, (s) => resign(s, {}));
    // Turned down with no comment: refused by the server, and nothing is decided.
    const approver = await approverFor((await caseRow(id)).approvalRequestId!);
    expect(
      await refusal(as(approver, (s) => decideExit(s, { caseId: id, action: 'reject' }))),
    ).toBe('errors.approvals.commentRequired');
    expect((await caseRow(id)).stage).toBe('pending');
    await decide(id, 'reject');
    expect((await caseRow(id)).stage).toBe('rejected');
    expect((await as(employee, (s) => myExit(s))).canResign).toBe(true);
  });

  it('dismisses a proposal, audited', async () => {
    const { rows } = await t.client.pool.query<{ id: string }>(
      `insert into exit_cases (org_id, person_id, employment_id, reason, origin, stage, raised_on,
                               notice_start, proposed_last_day, proposal_key,
                               legal_entity_id, department_id)
       select e.org_id, e.person_id, e.id, 'end_of_contract', 'proposed', 'proposed', $3, $3, $4,
              'test:dismiss', v.legal_entity_id, v.department_id
         from employments e
         join position_versions v on v.position_id = e.position_id and v.effective_to is null
        where e.person_id = $1 and e.org_id = $2 and e.continued_by_employment_id is null
       returning id`,
      [person('POS-0009'), t.orgId, today, farDay],
    );
    const id = rows[0]!.id;
    await as(hrAdmin, (s) => dismissProposal(s, { caseId: id, reason: 'Contract renewed' }));
    expect((await caseRow(id)).stage).toBe('dismissed');
    expect(await audits(id, 'offboarding.exit.dismissed')).toHaveLength(1);
  });

  it('keeps an approval whose settlement would not open, says why, and opens it again later', async () => {
    const id = await raise(hrAdmin, 'POS-0011');
    // A settlement for another day already stands on the employment.
    await t.client.pool.query(
      `insert into settlements (org_id, person_id, employment_id, legal_entity_id, reason,
                                last_working_day, opened_by)
       select org_id, person_id, employment_id, legal_entity_id, 'resignation', $2, $3
         from exit_cases where id = $1`,
      [id, addDays(farDay, -1), hrAdmin.userId],
    );
    await decide(id, 'approve');
    const row = await caseRow(id);
    expect(row).toMatchObject({ stage: 'approved', settlementId: null });
    expect(row.settlementProblem).toBeTruthy();
    await t.client.pool.query(
      `update settlements set status = 'cancelled' where employment_id = $1`,
      [row.employmentId],
    );
    await as(hrAdmin, (s) => reopenSettlementFor(s, id));
    expect((await caseRow(id)).settlementId).not.toBeNull();
  });

  it('refuses a withdrawal at approval time when the seat was filled meanwhile, changing nothing', async () => {
    const id = await raise(hrExec, 'POS-0001');
    await decide(id, 'approve');
    const { id: changeId } = await as(hrExec, (s) =>
      requestChange(s, { caseId: id, kind: 'withdraw', reason: 'Contract renewed' }),
    );
    const { rows } = await t.client.pool.query<{ request: string; position: string }>(
      `select c.approval_request_id as request, e.position_id as position
         from exit_case_changes c join exit_cases x on x.id = c.case_id
         join employments e on e.id = x.employment_id
        where c.id = $1`,
      [changeId],
    );
    const owner = await t.actor('admin');
    await as(owner, async (s) => {
      const hire = await createPerson(s, { fullName: 'Invented New Joiner' });
      await startEmployment(s, {
        personId: hire.id,
        positionId: rows[0]!.position,
        startDate: addDays(farDay, 1),
      });
    });
    const approver = await approverFor(rows[0]!.request);
    expect(await refusal(as(approver, (s) => approveRequest(s, rows[0]!.request)))).toBe(
      'errors.offboarding.seatTaken',
    );
    expect((await caseRow(id)).stage).toBe('approved');
    const after = await t.client.pool.query<{ request: string; change: string }>(
      `select r.status as request, c.status as change from exit_case_changes c
         join approval_requests r on r.id = c.approval_request_id where c.id = $1`,
      [changeId],
    );
    expect(after.rows[0]).toEqual({ request: 'pending', change: 'pending' });
  });

  it('tells the person of a pending termination nothing: no need, no inbox row, no message', async () => {
    await link('POS-0004', 'director');
    const told = async () =>
      (
        await t.client.pool.query<{ n: number }>(
          `select count(*)::int as n from notifications where user_id = $1`,
          [t.userId('director')],
        )
      ).rows[0]!.n;
    const director = await t.actor('director');
    const needs = await as(director, (s) => exitWork(s));
    const before = await told();
    const id = await raise(hrAdmin, 'POS-0004', 'termination');
    expect(await as(director, (s) => exitWork(s))).toEqual(needs);
    expect(await told()).toBe(before);
    expect(JSON.stringify(await as(director, (s) => listInbox(s, {})))).not.toContain(id);
    expect((await as(director, (s) => myExit(s))).exit).toBeNull();
    await decide(id, 'reject');
  });

  it('writes the letter from the template: who, what, since when and until when, never why', async () => {
    await as(hrAdmin, (s) =>
      overrideClearance(s, { caseId: first, reason: 'Letters before the rest is signed' }),
    );
    const after = addDays(farDay, 1);
    setOffboardingClockOverride(() => ist(after, '12:00'));
    await runOffboardingDaily(t.client.db, { now: ist(after, '00:01') });
    const director = await t.actor('director');
    await as(hrExec, (s) => prepareLetters(s, { caseId: first, signerUserId: director.userId! }));
    const drawn: string[] = [];
    const renderer = {
      fontCss: '',
      render: async ({ html }: { html: string }) => {
        drawn.push(html);
        return Buffer.from(simplePdf('Test letter', ['An invented exit letter.']));
      },
    };
    expect(await runExitLetters(t.client.db, { renderer, store: store.store })).toMatchObject({
      ready: 2,
      failed: 0,
    });
    const view = await as(hrAdmin, (s) => getExit(s, first));
    const lastDay = new Intl.DateTimeFormat('en-IN', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(`${farDay}T00:00:00Z`));
    expect(drawn).toHaveLength(2);
    const { rows: held } = await t.client.pool.query<{ designation: string; department: string }>(
      `select coalesce(dz.name, v.title) as designation, d.name as department from employments e
         join position_versions v on v.position_id = e.position_id and v.effective_to is null
         join departments d on d.id = v.department_id
         left join designations dz on dz.id = v.designation_id
        where e.person_id = $1 and e.continued_by_employment_id is null`,
      [person('POS-0005')],
    );
    const designation = held[0]!.designation;
    const department = held[0]!.department.replaceAll('&', '&amp;');
    for (const html of drawn) {
      for (const word of [
        view.person.name,
        view.person.code!,
        // The letter states the designation, not the seat's title; names are escaped in HTML.
        designation,
        department,
        lastDay,
      ])
        expect(html).toContain(word);
      expect(html).not.toMatch(
        /\b(end of contract|terminat\w*|dismiss\w*|resign\w*|retrench\w*|salary|PAN|Aadhaar)\b/i,
      );
      expect(html).not.toContain('{{');
    }
    expect(drawn.some((h) => h.includes('you are relieved of your duties'))).toBe(true);
    expect(drawn.some((h) => h.includes('worked with us from'))).toBe(true);
    // Unsigned, they are in nobody's own documents.
    const theirs = await as(hrAdmin, (s) => listPersonDocuments(s, person('POS-0005')));
    expect(theirs.filter((d) => d.typeKey === 'exit_letter')).toEqual([]);
    setOffboardingClockOverride(null);
  });

  it('ends access at midnight in the organisation’s zone, and catches up after days off', async () => {
    const lastDay = (await caseRow(resent)).approvedLastDay!;
    await runOffboardingDaily(t.client.db, { now: ist(lastDay, '23:59') });
    expect((await caseRow(resent)).stage).toBe('approved');
    // The job did not run for a fortnight: the access still starts the day after the last one.
    await runOffboardingDaily(t.client.db, { now: ist(addDays(lastDay, 14), '00:01') });
    const row = await caseRow(resent);
    expect(row).toMatchObject({ stage: 'left', accessState: 'former' });
    const held = await t.client.db
      .select()
      .from(roleAssignments)
      .where(eq(roleAssignments.id, row.accessRecord!.former!.id));
    expect(held[0]!.effectiveFrom).toBe(addDays(lastDay, 1));
  });
});
