import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from '@solarhr/db/orm';
import {
  approveRequest,
  businessDate,
  findOrgIdBySlug,
  getEnv,
  loadActor,
  withScope,
  type Actor,
  type ScopedSession,
} from '@solarhr/core';
import { databaseTestGate } from '@solarhr/core/testing';
import { createTestDatabase, type TestDatabase } from '@solarhr/db/testing';
import { applyForLeave } from '@solarhr/module-leave';
import { decideExit, requestChange } from '@solarhr/module-offboarding';
import { updateEmploymentDetails } from '@solarhr/module-people';
import { openSettlement } from '@solarhr/module-settlements';
import { addDays, lastDayOf, monthOf, weekday } from './clock';

/*
 * The story decides, changes, pays or makes again only what it made itself. After a first release a
 * visitor uses the demo through the product's own services with the demo logins: asks for leave,
 * opens a settlement for someone, withdraws an exit, rejects a contract end and changes a job
 * record. The next release (same day) leaves every one of those exactly as the visitor left it.
 */

const gate = await databaseTestGate();
const packageDir = fileURLToPath(new URL('../..', import.meta.url));
const TODAY = process.env['DEMO_STORY_TEST_TODAY'] ?? businessDate('Asia/Kolkata');

interface Run {
  status: number | null;
  out: string;
  ms: number;
}

/** `pnpm release` on a database, as a deployment runs it (the story draws its PDFs itself). */
function releaseOn(url: string, today: string): Run {
  const started = Date.now();
  const result = spawnSync(process.execPath, ['--import', 'tsx', 'src/release-run.ts'], {
    cwd: packageDir,
    encoding: 'utf8',
    env: {
      ...process.env,
      DATABASE_URL: url,
      DEMO_MODE: 'true',
      NODE_ENV: 'development',
      DEMO_STORY_TODAY: today,
      DEMO_STORY_RENDER: 'true',
    },
    timeout: 900_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  return {
    status: result.status,
    out: `${result.stdout}\n${result.stderr}`,
    ms: Date.now() - started,
  };
}

const workingDayFrom = (date: string, step: 1 | -1) => {
  let d = date;
  while (weekday(d) === 0 || weekday(d) === 6) d = addDays(d, step);
  return d;
};

describe.skipIf(!gate.available)('what a visitor changed stays changed', () => {
  let t: TestDatabase;
  let orgId: string;
  let first: Run;
  let second: Run;
  /** What the visitor made or changed, by id. */
  const seen = {
    leaveId: '',
    settlementId: '',
    hetalCase: '',
    sunilCase: '',
    sunilEmployment: '',
  };

  const rows = async <T>(query: string): Promise<T[]> =>
    (await t.client.db.execute(sql.raw(query))).rows as T[];
  const actor = async (key: string): Promise<Actor> => {
    const [user] = await rows<{ id: string }>(
      `select id from users where email = '${key}@demo.solarhr.test'`,
    );
    if (!user) throw new Error(`no demo login ${key}`);
    return loadActor(t.client.db, { orgId, userId: user.id, on: TODAY });
  };
  const asKey = async <R>(key: string, work: (s: ScopedSession) => Promise<R>) =>
    withScope(t.client.db, await actor(key), work);
  /** The approver the engine assigned to a request's open step. */
  const assignee = async (requestId: string): Promise<Actor> => {
    const [row] = await rows<{ id: string }>(
      `select approver_id as id from approval_assignments
        where request_id = '${requestId}' and status = 'pending' limit 1`,
    );
    if (!row) throw new Error(`nobody is assigned to ${requestId}`);
    return loadActor(t.client.db, { orgId, userId: row.id, on: TODAY });
  };
  const caseOf = async (name: string, reason: string) =>
    rows<{ id: string; stage: string; request: string | null; employment: string }>(
      `select c.id, c.stage, c.approval_request_id as request, c.employment_id as employment
         from exit_cases c join people p on p.id = c.person_id
        where p.full_name = '${name}' and c.reason = '${reason}'
        order by c.created_at`,
    );

  beforeAll(async () => {
    t = await createTestDatabase(getEnv().DATABASE_URL, { migrate: false });
    first = releaseOn(t.url, TODAY);
    if (first.status !== 0) throw new Error(first.out.slice(-4000));
    orgId = await findOrgIdBySlug(t.client.db, getEnv().AUTH_ORG_SLUG);

    // (a) Sameer asks for a casual leave day next week; nobody decides it.
    const [leaveType] = await rows<{ id: string }>(
      `select id from leave_types where org_id = '${orgId}' and code = 'CL'`,
    );
    const day = workingDayFrom(addDays(TODAY, 8), 1);
    const leave = await asKey('employee', (s) =>
      applyForLeave(s, {
        leaveTypeId: leaveType!.id,
        fromDate: day,
        toDate: day,
        startPortion: 'full',
        endPortion: 'full',
        reason: 'A family function in the village.',
      }),
    );
    seen.leaveId = leave.id;

    // (b) HR opens a settlement for Ganesh, leaving at the end of this month, and leaves it a draft.
    const [ganesh] = await rows<{ person: string; employment: string }>(
      `select p.id as person, e.id as employment
         from people p join employments e on e.person_id = p.id
        where p.full_name = 'Ganesh Demo-More' and e.end_date is null`,
    );
    const monthEnd = workingDayFrom(lastDayOf(monthOf(TODAY)), -1);
    const settlement = await asKey('hradmin', (s) =>
      openSettlement(s, {
        personId: ganesh!.person,
        employmentId: ganesh!.employment,
        lastWorkingDay: monthEnd >= TODAY ? monthEnd : TODAY,
        reason: 'resignation',
        noticeServedDays: 30,
        noticeRequiredDays: 30,
      }),
    );
    seen.settlementId = settlement.id;

    // (c) Hetal takes her resignation back (after approval: a withdrawal, approved by HR).
    const [hetal] = await caseOf('Hetal Demo-Mehta', 'resignation');
    if (!hetal) throw new Error('the first release left no exit for Hetal');
    seen.hetalCase = hetal.id;
    const change = await asKey('hetal.mehta', (s) =>
      requestChange(s, {
        caseId: hetal.id,
        kind: 'withdraw',
        reason: 'My family’s plans changed; I would like to stay.',
      }),
    );
    const [changeRow] = await rows<{ request: string }>(
      `select approval_request_id as request from exit_case_changes where id = '${change.id}'`,
    );
    await withScope(t.client.db, await assignee(changeRow!.request), (s) =>
      approveRequest(s, changeRow!.request, { comment: 'Glad you are staying.' }),
    );

    // (d) The contract end is rejected by the approver the engine assigned.
    const [sunil] = await caseOf('Sunil Demo-Bhati', 'end_of_contract');
    if (!sunil?.request) throw new Error('the first release left no contract end for Sunil');
    seen.sunilCase = sunil.id;
    seen.sunilEmployment = sunil.employment;
    await withScope(t.client.db, await assignee(sunil.request), (s) =>
      decideExit(s, {
        caseId: sunil.id,
        action: 'reject',
        comment: 'The contract is being renewed for another season.',
      }),
    );

    // (e) HR records Sunil as permanent.
    await asKey('hradmin', (s) =>
      updateEmploymentDetails(s, sunil.employment, { employmentType: 'permanent' }),
    );

    second = releaseOn(t.url, TODAY);
    console.info(
      `[visitor test] releases ${(first.ms / 1000).toFixed(1)} s + ${(second.ms / 1000).toFixed(1)} s`,
    );
  }, 2_400_000);
  afterAll(() => t?.drop());

  it('the second release completes', () => {
    expect(second.status, second.out.slice(-4000)).toBe(0);
  });

  it("(a) Sameer's leave request is still pending", async () => {
    const [leave] = await rows<{ status: string }>(
      `select status from leave_requests where id = '${seen.leaveId}'`,
    );
    expect(leave?.status).toBe('pending');
  });

  it('(b) the settlement HR opened for Ganesh is still a draft', async () => {
    const [row] = await rows<{ status: string }>(
      `select status from settlements where id = '${seen.settlementId}'`,
    );
    expect(row?.status).toBe('draft');
  });

  it("(c) Hetal's exit is still withdrawn, and no new one was raised for her", async () => {
    const cases = await rows<{ id: string; stage: string }>(
      `select c.id, c.stage from exit_cases c join people p on p.id = c.person_id
        where p.full_name = 'Hetal Demo-Mehta'`,
    );
    expect(cases).toEqual([{ id: seen.hetalCase, stage: 'withdrawn' }]);
  });

  it('(d) the contract end is still rejected, and no new one was raised', async () => {
    const cases = await caseOf('Sunil Demo-Bhati', 'end_of_contract');
    expect(cases.map((c) => [c.id, c.stage])).toEqual([[seen.sunilCase, 'rejected']]);
  });

  it('(e) Sunil is still permanent', async () => {
    const [details] = await rows<{ type: string }>(
      `select employment_type as type from employment_details
        where employment_id = '${seen.sunilEmployment}'`,
    );
    expect(details?.type).toBe('permanent');
  });
});
