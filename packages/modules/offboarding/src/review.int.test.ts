import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from '@solarhr/db/orm';
import { exitCases, exitEvents, people } from '@solarhr/db';
import {
  approveRequest,
  getRequestDetail,
  insertWorkflowVersion,
  loadActor,
  searchRequests,
  withScope,
  type Actor,
  type ScopedSession,
} from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { clearRuleBookCache } from '@solarhr/module-rules';
import { settlementBlocks } from '@solarhr/module-settlements';
import { seedSettlementsForTest } from '@solarhr/module-settlements/testing';
import {
  decideExit,
  exitWork,
  myExit,
  raiseExit,
  requestChange,
  resign,
  resubmitExit,
  withdrawExit,
} from './index';
import { gradeNoticeDays } from './load';
import { addDays, monthEnd } from './pure/dates';
import { seedOffboardingForTest } from './testing';

/*
 * The second review's guards, each against the database: a notice value that cannot be read, a
 * resignation beside a proposal, a death given a day ahead, pay in lieu after the policy stops
 * paying it, a paid month, hidden requests, and the refusals that had no test. Invented people.
 */

const gate = await databaseTestGate();
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const soon = addDays(today, 5);
const refusal = async (promise: PromiseLike<unknown>) => {
  try {
    await promise;
    return 'NOT REFUSED';
  } catch (error) {
    return (error as { code?: string }).code ?? (error as Error).message;
  }
};

describe.skipIf(!gate.available)('second review guards (database)', { timeout: 180_000 }, () => {
  let t: SeededTestDatabase;
  let hr: Actor;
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
  /** Writes with the guards off: a state no service would make. */
  const rewrite = async (text: string, values: unknown[]) => {
    const client = await t.client.pool.connect();
    try {
      await client.query('begin');
      await client.query(`set local session_replication_role = replica`);
      await client.query(text, values);
      await client.query('commit');
    } finally {
      client.release();
    }
    clearRuleBookCache(t.orgId);
  };
  const approverFor = async (requestId: string): Promise<Actor> => {
    const { rows } = await t.client.pool.query<{ id: string }>(
      `select approver_id as id from approval_assignments
        where request_id = $1 and status = 'pending' limit 1`,
      [requestId],
    );
    return loadActor(t.client.db, { orgId: t.orgId, userId: rows[0]!.id });
  };
  const decide = async (
    id: string,
    action: 'approve' | 'send_back',
    extra: { lastDay?: string; release?: 'in_lieu' | 'waiver'; releaseReason?: string } = {},
  ) => {
    const approver = await approverFor((await caseRow(id)).approvalRequestId!);
    await as(approver, (s) =>
      decideExit(s, {
        caseId: id,
        action,
        comment: action === 'approve' ? null : 'Look again',
        ...extra,
      }),
    );
  };
  const raise = async (
    code: string,
    reason: 'termination' | 'retrenchment' | 'end_of_contract' | 'retirement',
    release: 'waiver' | 'in_lieu' = 'waiver',
    lastDay = soon,
  ) =>
    (
      await as(hr, (s) =>
        raiseExit(s, {
          personId: person(code),
          reason,
          noticeStart: today,
          lastDay,
          release,
          releaseReason: 'Said at the desk (invented)',
        }),
      )
    ).id;
  const death = (code: string, lastDay: string) =>
    as(hr, (s) =>
      raiseExit(s, { personId: person(code), reason: 'death', noticeStart: today, lastDay }),
    );
  const changeRequest = async (changeId: string) =>
    (
      await t.client.pool.query<{ id: string }>(
        `select approval_request_id as id from exit_case_changes where id = $1`,
        [changeId],
      )
    ).rows[0]!.id;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedSettlementsForTest(t);
    await seedOffboardingForTest(t);
    hr = await t.actor('hradmin');
  }, 900_000);
  afterAll(async () => {
    await t?.drop();
  });

  it('refuses a notice it cannot read, never zero, and tells the person and HR', async () => {
    await link('POS-0005', 'employee');
    const employee = await t.actor('employee');
    const { rows } = await t.client.pool.query<{ code: string }>(
      `select g.code from employments e
         join position_versions v on v.position_id = e.position_id and v.effective_to is null
         join grades g on g.id = v.grade_id
        where e.person_id = $1 and e.continued_by_employment_id is null`,
      [person('POS-0005')],
    );
    const grade = rows[0]!.code;
    const read = () => as(hr, (s) => gradeNoticeDays(s, grade, today));
    expect(await read()).toBeGreaterThan(0);
    const { rows: kept } = await t.client.pool.query<{
      id: string;
      values: unknown;
      status: string;
    }>(
      `select id, "values", status from rule_versions where org_id = $1 and pack_key = 'grade_policy'`,
      [t.orgId],
    );
    const restore = async () => {
      for (const v of kept)
        await rewrite(`update rule_versions set "values" = $2, status = $3 where id = $1`, [
          v.id,
          JSON.stringify(v.values),
          v.status,
        ]);
    };
    const pack = `where org_id = $1 and pack_key = 'grade_policy'`;
    const broken: [string, string][] = [
      [
        'a missing value',
        `update rule_versions set "values" = jsonb_set("values", '{notice_days,rows}', '[]') ${pack}`,
      ],
      [
        'a value out of range',
        `update rule_versions set "values" = jsonb_set("values", '{notice_days,rows}',
           (select jsonb_agg(jsonb_set(r, '{value}', '"400"'))
              from jsonb_array_elements("values" #> '{notice_days,rows}') r)) ${pack}`,
      ],
      ['a lookup that fails', `update rule_versions set status = 'draft' ${pack}`],
    ];
    for (const [what, text] of broken) {
      await rewrite(text, [t.orgId]);
      expect(await refusal(read()), what).toBe('errors.offboarding.noNotice');
      await restore();
    }
    await rewrite(broken[0]![1], [t.orgId]);
    expect(await as(employee, (s) => myExit(s))).toMatchObject({
      canResign: true,
      noticeDays: null,
    });
    expect(await refusal(as(employee, (s) => resign(s, {})))).toBe('errors.offboarding.noNotice');
    expect((await as(hr, (s) => exitWork(s))).noticeMissing).toBeGreaterThan(0);
    await restore();
    expect((await as(hr, (s) => exitWork(s))).noticeMissing).toBe(0);
  });

  it('lets a resignation go past a proposal nobody raised, looking like any other', async () => {
    const employee = await t.actor('employee');
    const seen = async () => {
      const mine = await as(employee, (s) => myExit(s));
      return {
        canResign: mine.canResign,
        noticeDays: mine.noticeDays,
        exit: mine.exit && {
          ...mine.exit,
          id: '',
          approvalRequestId: mine.exit.approvalRequestId !== null,
        },
      };
    };
    const before = await seen();
    const plain = await as(employee, (s) => resign(s, {}));
    const resigned = await seen();
    await as(employee, (s) => withdrawExit(s, plain.id));

    const { rows } = await t.client.pool.query<{ id: string }>(
      `insert into exit_cases (org_id, person_id, employment_id, reason, origin, stage, raised_on,
                               notice_start, proposed_last_day, proposal_key)
       select e.org_id, e.person_id, e.id, 'end_of_contract', 'proposed', 'proposed', $2, $2, $3,
              'test:superseded'
         from employments e
        where e.person_id = $1 and e.continued_by_employment_id is null
       returning id`,
      [person('POS-0005'), today, addDays(today, 40)],
    );
    const proposal = rows[0]!.id;
    expect(await seen()).toEqual(before);
    const beside = await as(employee, (s) => resign(s, {}));
    expect(await seen()).toEqual(resigned);
    expect(await caseRow(proposal)).toMatchObject({ stage: 'dismissed', proposalKey: null });
    const events = await t.client.db
      .select()
      .from(exitEvents)
      .where(and(eq(exitEvents.caseId, proposal), eq(exitEvents.action, 'superseded')));
    expect(events).toHaveLength(1);
    // Their own resignation, which they can see, does refuse a second.
    expect(await refusal(as(employee, (s) => resign(s, {})))).toBe('errors.offboarding.caseOpen');
    await as(employee, (s) => withdrawExit(s, beside.id));
  });

  // One live case per employment is held by the unique index; the service's own look first only
  // spares a failed insert, and gives the same words.
  it('refuses a second case, and a case for someone already leaving', async () => {
    const id = await raise('POS-0007', 'end_of_contract');
    expect(await refusal(raise('POS-0007', 'end_of_contract'))).toBe('errors.offboarding.caseOpen');
    await link('POS-0007', 'employee');
    const employee = await t.actor('employee');
    // A request they cannot see does not refuse their resignation (set-aside.int.test.ts).
    await decide(id, 'approve');
    expect(await refusal(raise('POS-0007', 'end_of_contract'))).toBe(
      'errors.offboarding.alreadyLeaving',
    );
    expect(await refusal(as(employee, (s) => resign(s, {})))).toBe(
      'errors.offboarding.alreadyLeaving',
    );
  });

  it('never gives a death a day ahead: raised, sent again, decided, approved or changed', async () => {
    const ahead = addDays(today, 3);
    const badDate = 'errors.offboarding.badDate';
    expect(await refusal(death('POS-0009', ahead))).toBe(badDate);
    const { id } = await death('POS-0009', today);
    await decide(id, 'send_back');
    expect(await refusal(as(hr, (s) => resubmitExit(s, { caseId: id, lastDay: ahead })))).toBe(
      badDate,
    );
    await as(hr, (s) => resubmitExit(s, { caseId: id, lastDay: today }));
    expect(await refusal(decide(id, 'approve', { lastDay: ahead }))).toBe(badDate);
    // A day ahead that reached the row some other way is still not approved.
    await rewrite(`update exit_cases set proposed_last_day = $2 where id = $1`, [id, ahead]);
    expect(await refusal(decide(id, 'approve'))).toBe(badDate);
    await rewrite(`update exit_cases set proposed_last_day = $2 where id = $1`, [id, today]);
    await decide(id, 'approve');
    expect(
      await refusal(
        as(hr, (s) =>
          requestChange(s, {
            caseId: id,
            kind: 'change_date',
            newLastDay: ahead,
            reason: 'The date was wrong',
          }),
        ),
      ),
    ).toBe(badDate);
  });

  it('refuses an approval over a month payroll has already locked', async () => {
    const id = await raise('POS-0008', 'end_of_contract', 'waiver', today);
    const { rows: group } = await t.client.pool.query<{ id: string; le: string }>(
      `select id, legal_entity_id as le from payroll_pay_groups where org_id = $1 limit 1`,
      [t.orgId],
    );
    const { rows: run } = await t.client.pool.query<{ id: string }>(
      `insert into payroll_runs (org_id, pay_group_id, legal_entity_id, period_from, period_to, pay_date, status)
       values ($1, $2, $3, $4, $5, $5, 'approved') returning id`,
      [t.orgId, group[0]!.id, group[0]!.le, `${today.slice(0, 8)}01`, monthEnd(today)],
    );
    const row = await caseRow(id);
    await t.client.pool.query(
      `insert into payroll_run_people (org_id, run_id, person_id, employment_id, legal_entity_id)
       values ($1, $2, $3, $4, $5)`,
      [t.orgId, run[0]!.id, row.personId, row.employmentId, group[0]!.le],
    );
    await t.client.pool.query(`update payroll_runs set status = 'locked' where id = $1`, [
      run[0]!.id,
    ]);
    expect(await refusal(decide(id, 'approve'))).toBe('errors.offboarding.lastDayPaid');
    expect((await caseRow(id)).stage).toBe('pending');
  });

  const held: Record<string, string> = {};
  it('refuses pay in lieu at every step once the settlement policy stops paying it', async () => {
    held.approval = await raise('POS-0011', 'termination', 'in_lieu');
    held.resubmit = await raise('POS-0012', 'termination', 'in_lieu');
    await decide(held.resubmit, 'send_back');
    held.decision = await raise('POS-0001', 'termination');
    held.change = await raise('POS-0003', 'retrenchment');
    await decide(held.change, 'approve');
    held.apply = await raise('POS-0004', 'retrenchment');
    await decide(held.apply, 'approve');
    const change = (caseId: string) =>
      as(hr, (s) =>
        requestChange(s, {
          caseId,
          kind: 'change_date',
          newLastDay: addDays(today, 8),
          release: 'in_lieu',
          releaseReason: 'Said at the desk (invented)',
          reason: 'A later day was agreed',
        }),
      );
    const asked = await changeRequest((await change(held.apply)).id);

    await rewrite(
      `update rule_versions set "values" = jsonb_set("values", '{pay_notice_shortfall,value}', 'false')
        where org_id = $1 and pack_key = 'settlement_policy'`,
      [t.orgId],
    );
    const unpaid = 'errors.offboarding.inLieuNotPaid';
    expect(await refusal(decide(held.approval, 'approve')), 'approval').toBe(unpaid);
    expect(
      await refusal(as(hr, (s) => resubmitExit(s, { caseId: held.resubmit! }))),
      'resubmit',
    ).toBe(unpaid);
    expect(
      await refusal(
        decide(held.decision, 'approve', {
          lastDay: soon,
          release: 'in_lieu',
          releaseReason: 'Said at the desk (invented)',
        }),
      ),
      'decide',
    ).toBe(unpaid);
    expect(await refusal(change(held.change)), 'change request').toBe(unpaid);
    const approver = await approverFor(asked);
    expect(await refusal(as(approver, (s) => approveRequest(s, asked))), 'change apply').toBe(
      unpaid,
    );
  });

  it('keeps a sent-back and a withdrawn termination hidden from its person', async () => {
    const id = held.resubmit!;
    const request = (await caseRow(id)).approvalRequestId!;
    await link('POS-0012', 'director');
    const director = await t.actor('director');
    const sees = async () => ({
      detail: await refusal(as(director, (s) => getRequestDetail(s, request))),
      search: (await as(director, (s) => searchRequests(s, { limit: 500 }))).some(
        (r) => r.id === request,
      ),
      exit: (await as(director, (s) => myExit(s))).exit,
    });
    const nothing = { detail: 'errors.core.notFound', search: false, exit: null };
    expect((await caseRow(id)).stage).toBe('sent_back');
    expect(await sees()).toEqual(nothing);
    await as(hr, (s) => withdrawExit(s, id));
    expect((await caseRow(id)).stage).toBe('withdrawn');
    expect(await sees()).toEqual(nothing);
  });

  it('hides a pending retirement or contract end from its subject, as the exit screens do', async () => {
    const { rows } = await t.client.pool.query<{ request: string }>(
      `select approval_request_id as request from exit_cases
        where person_id = $1 and stage = 'pending'`,
      [person('POS-0008')],
    );
    await link('POS-0008', 'director');
    const director = await t.actor('director');
    expect(await refusal(as(director, (s) => getRequestDetail(s, rows[0]!.request)))).toBe(
      'errors.core.notFound',
    );
    const found = await as(director, (s) => searchRequests(s, { limit: 500 }));
    expect(found.map((r) => r.id)).not.toContain(rows[0]!.request);
  });

  it('links the exit from a blocked settlement only for someone who can open it', async () => {
    const row = await caseRow(held.apply!);
    const blocks = (actor: Actor) =>
      as(actor, (s) =>
        settlementBlocks(s, { personId: row.personId, employmentId: row.employmentId }),
      );
    expect(await blocks(hr)).toEqual([
      { code: 'CLEARANCE_PENDING', href: `/staff/people/exits/${row.id}` },
    ]);
    const outsider: Actor = { ...(await t.actor('interviewer')), grants: [] };
    expect(await blocks(outsider)).toEqual([{ code: 'CLEARANCE_PENDING', href: null }]);
  });

  it('words a refusal that only the organisation’s reopen can give', async () => {
    const row = await caseRow(held.change!);
    // Someone rewrote the end's reason: only reopenEmployment compares it.
    await rewrite(`update employments set end_reason = 'Corrected by hand' where id = $1`, [
      row.employmentId,
    ]);
    const { id: changeId } = await as(hr, (s) =>
      requestChange(s, { caseId: row.id, kind: 'withdraw', reason: 'Reviewed again' }),
    );
    const request = await changeRequest(changeId);
    const approver = await approverFor(request);
    expect(await refusal(as(approver, (s) => approveRequest(s, request)))).toBe(
      'errors.offboarding.endChanged',
    );
    expect((await caseRow(row.id)).stage).toBe('approved');
  });

  // Last in the file: it changes the termination route for whatever is raised after it.
  it('refuses unpaid pay in lieu at HR’s own step, where the route has a step after it', async () => {
    await insertWorkflowVersion(t.client.db, t.orgId, {
      entityType: 'offboarding.termination',
      name: 'HR, then a director (a test route)',
      effectiveFrom: new Date(),
      fallbackRoleKey: 'hr_admin',
      steps: [
        { name: 'HR', approver: { kind: 'role', ref: 'hr_admin' } },
        { name: 'Director', approver: { kind: 'role', ref: 'director' } },
      ],
    });
    await rewrite(
      `update rule_versions set "values" = jsonb_set("values", '{pay_notice_shortfall,value}', 'false')
        where org_id = $1 and pack_key = 'settlement_policy'`,
      [t.orgId],
    );
    // The one refused above, taken back and raised again so that it takes the new route.
    await as(hr, (s) => withdrawExit(s, held.decision!));
    const id = await raise('POS-0001', 'termination');
    expect(
      await refusal(
        decide(id, 'approve', {
          lastDay: soon,
          release: 'in_lieu',
          releaseReason: 'Said at the desk (invented)',
        }),
      ),
    ).toBe('errors.offboarding.inLieuNotPaid');
    expect(await caseRow(id)).toMatchObject({ stage: 'pending', release: 'waiver' });
  });
});
