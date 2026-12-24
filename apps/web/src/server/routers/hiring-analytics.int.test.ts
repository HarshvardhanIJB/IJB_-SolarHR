import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TRPCError } from '@trpc/server';
import ExcelJS from 'exceljs';
import { withScope } from '@solarhr/core';
import { sql } from '@solarhr/db/orm';
import { orgs } from '@solarhr/db';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import {
  createStaffWithRole,
  seedRecruitmentForTest,
  type TestStaff,
} from '@solarhr/module-recruitment/testing';
import { createCallerFactory, type Context, type SessionUser } from '../trpc';
import { appRouter } from './_app';

/*
 * Hiring analytics (WP-19) over a real database: who sees which requisitions' figures, that a list
 * is exactly what its figure counted, the hold clock, costs, the export, permissions and the number
 * of queries. The rows are written directly, with fixed days, so every figure is known.
 */

const createCaller = createCallerFactory(appRouter);
const gate = await databaseTestGate();

const ID = '00000000-0000-4000-8000-000000000001';
const PERIOD = { from: '2026-03-01', to: '2026-05-31' };
const at = (day: string) => `${day}T10:00:00+05:30`;

describe.skipIf(!gate.available)('hiring analytics (database)', () => {
  let t: SeededTestDatabase;
  let qaManager: TestStaff;
  let recruiter: TestStaff;
  const reqs: Record<string, string> = {};
  const apps: Record<string, string> = {};
  let serial = 0;

  const q = async (text: string, values: unknown[] = []) =>
    (await t.client.pool.query(text, values)).rows as Record<string, string>[];
  const one = async (text: string, values: unknown[] = []) => (await q(text, values))[0]!.id!;

  /** An approved requisition with an opening and its stages. */
  async function requisition(
    key: string,
    input: { department: string; approved: string; manager?: string; recruiter?: string },
  ) {
    const org = t.orgId;
    const grade = t.id('grade:L6');
    const department = t.id(`department:${input.department}`);
    const entity = await one(`select id from legal_entities where org_id = $1 and code = 'DHE'`, [
      org,
    ]);
    const seat = await one(`select id from positions where org_id = $1 and code = 'POS-0006'`, [
      org,
    ]);
    const id = await one(
      `insert into requisitions (org_id, number, proposed_seat, state, reason, title, department_id,
         grade_id, legal_entity_id, budget_min_paise, budget_max_paise, target_join_date,
         justification, hiring_manager_user_id, recruiter_user_id, decided_at)
       values ($1, $2, '{}'::jsonb, 'approved', 'new_seat', $3, $4, $5, $6, 1, 2, '2026-07-01',
         'Test seat for analytics', $7, $8, $9) returning id`,
      [
        org,
        `REQ/AN/${key}`,
        `Analytics seat ${key}`,
        department,
        grade,
        entity,
        input.manager ?? null,
        input.recruiter ?? null,
        at(input.approved),
      ],
    );
    const opening = await one(
      `insert into job_openings (org_id, requisition_id, position_id, department_id,
         legal_entity_id, public_title, summary, location_label)
       values ($1, $2, $3, $4, $5, $6, 'Invented', 'Pune') returning id`,
      [org, id, seat, department, entity, `Analytics seat ${key}`],
    );
    const stages = ['new', 'screening', 'interview', 'offer', 'hired', 'rejected'];
    for (const [position, kind] of stages.entries()) {
      await q(
        `insert into opening_stages (org_id, opening_id, key, name, kind, position)
         values ($1, $2, $3, $3, $3, $4)`,
        [org, opening, kind, position],
      );
    }
    reqs[key] = id;
    return { id, opening, department, entity, seat, grade };
  }

  async function application(
    key: string,
    r: Awaited<ReturnType<typeof requisition>>,
    input: {
      source: 'career_page' | 'job_board';
      received: string;
      moves?: [string, string][];
      offer?: { state: 'accepted' | 'declined' | 'sent'; on: string };
    },
  ) {
    const org = t.orgId;
    serial += 1;
    const name = `Applicant ${key} Demo`;
    const source = await one(
      `select id from recruitment_source_types where org_id = $1 and key = $2`,
      [org, input.source],
    );
    const id = await one(
      `insert into applications (org_id, number, opening_id, requisition_id, department_id,
         legal_entity_id, full_name, phone, email, source_type_id, consent_purpose, consent_text,
         consent_version, consent_method, consented_at, submitted_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'p', 't', 'v', 'verbal', $11, $11)
       returning id`,
      [
        org,
        `APP/AN/${String(serial).padStart(5, '0')}`,
        r.opening,
        r.id,
        r.department,
        r.entity,
        name,
        `+9190000${String(77000 + serial)}`,
        `analytics${serial}@example.test`,
        source,
        at(input.received),
      ],
    );
    const candidate = await one(
      `insert into candidates (org_id, full_name) values ($1, $2) returning id`,
      [org, name],
    );
    const stage = async (kind: string) =>
      one(`select id from opening_stages where opening_id = $1 and kind = $2`, [r.opening, kind]);
    const moves: [string, string][] = [['new', input.received], ...(input.moves ?? [])];
    for (const [kind, day] of moves) {
      await q(
        `insert into application_stage_events (org_id, application_id, opening_id, to_stage_id,
           to_kind, to_name, via, created_at)
         values ($1, $2, $3, $4, $5, $5, 'board', $6)`,
        [org, id, r.opening, await stage(kind), kind, at(day)],
      );
    }
    await q(
      `insert into application_pipeline (application_id, org_id, opening_id, candidate_id, stage_id)
       values ($1, $2, $3, $4, $5)`,
      [id, org, r.opening, candidate, await stage(moves.at(-1)![0])],
    );
    if (input.offer) {
      const { state, on } = input.offer;
      await q(
        `insert into offers (org_id, application_id, candidate_id, opening_id, requisition_id,
           position_id, grade_id, department_id, legal_entity_id, state, sent_at, responded_at,
           accepted_version_id)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12,
           case when $13::boolean then gen_random_uuid() end)`,
        [
          org,
          id,
          candidate,
          r.opening,
          r.id,
          r.seat,
          r.grade,
          r.department,
          r.entity,
          state,
          at(input.received),
          state === 'sent' ? null : at(on),
          state === 'accepted',
        ],
      );
    }
    apps[key] = id;
  }

  const holdRow = (requisitionId: string, action: 'hold' | 'resume', day: string) =>
    q(
      `insert into audit_log (org_id, actor_type, action, entity_type, entity_id, occurred_at)
       values ($1, 'system', $2, 'recruitment.requisition', $3, $4)`,
      [t.orgId, `recruitment.requisition.${action}`, requisitionId, at(day)],
    );

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await t.client.db.update(orgs).set({ requireStaffMfa: false });
    await seedRecruitmentForTest(t);
    qaManager = await createStaffWithRole(t, {
      name: 'Qadir Demo-Manager',
      roleKey: 'hiring_manager',
      scope: { department: 'QA' },
    });
    recruiter = await createStaffWithRole(t, {
      name: 'Rekha Demo-Recruiter',
      roleKey: 'hiring_manager',
      scope: { department: 'ENG' },
    });

    // A: the Engineering manager's. Approved 1 March, held 5 to 15 March, accepted 31 March.
    const a = await requisition('A', {
      department: 'ENG',
      approved: '2026-03-01',
      manager: t.userId('manager'),
    });
    await holdRow(a.id, 'hold', '2026-03-05');
    await holdRow(a.id, 'resume', '2026-03-15');
    await application('A1', a, {
      source: 'career_page',
      received: '2026-03-02',
      moves: [
        ['screening', '2026-03-04'],
        ['interview', '2026-03-06'],
      ],
      offer: { state: 'accepted', on: '2026-03-31' },
    });
    await application('A2', a, {
      source: 'job_board',
      received: '2026-03-03',
      moves: [['rejected', '2026-03-08']],
    });
    // B: the Quality manager's. Approved 1 April, accepted 11 April, another declined.
    const b = await requisition('B', {
      department: 'QA',
      approved: '2026-04-01',
      manager: qaManager.id,
    });
    await application('B1', b, {
      source: 'job_board',
      received: '2026-04-02',
      moves: [['screening', '2026-04-05']],
      offer: { state: 'accepted', on: '2026-04-11' },
    });
    await application('B2', b, {
      source: 'job_board',
      received: '2026-04-02',
      offer: { state: 'declined', on: '2026-04-12' },
    });
    // C: in Engineering, but nobody's own except its recruiter's. An offer is still open.
    const c = await requisition('C', {
      department: 'ENG',
      approved: '2026-04-01',
      recruiter: recruiter.id,
    });
    await application('C1', c, {
      source: 'career_page',
      received: '2026-04-03',
      offer: { state: 'sent', on: '2026-04-20' },
    });
  }, 180_000);
  afterAll(() => t?.drop());

  const contextFor = (session: SessionUser | null): Context => ({
    pingDb: () => t.client.ping(),
    getDb: () => t.client.db,
    getSessionUser: async () => session,
    request: { requestId: 'test-request', ipAddress: '10.1.1.1' },
  });
  const caller = (userId: string, userType: 'staff' | 'candidate' = 'staff') =>
    createCaller(contextFor({ userId, orgId: t.orgId, userType, twoFactorEnabled: true }));
  const as = (key: string) => caller(t.userId(key), key === 'candidate' ? 'candidate' : 'staff');
  const code = async (promise: Promise<unknown>) => {
    try {
      await promise;
      return 'OK';
    } catch (error) {
      return error instanceof TRPCError ? error.code : String(error);
    }
  };
  const report = (who: ReturnType<typeof caller>, extra: { requisitionId?: string } = {}) =>
    who.hiringAnalytics.report({ ...PERIOD, ...extra });
  const sorted = (keys: string[]) => keys.map((k) => apps[k]!).sort();

  it('gives each viewer their own totals: HR all, a manager and a recruiter their own', async () => {
    const hr = await report(as('hradmin'));
    expect(hr.timeToFill.medianDays).toBe(15);
    expect(hr.timeToFill.rows.map((r) => [r.requisitionId, r.heldDays, r.days])).toEqual([
      [reqs.B, 0, 10],
      [reqs.A, 10, 20],
    ]);
    expect(Object.keys(hr.applications).sort()).toEqual(sorted(['A1', 'A2', 'B1', 'B2', 'C1']));

    const manager = await report(as('manager'));
    expect(manager.timeToFill.medianDays).toBe(20);
    expect(Object.keys(manager.applications).sort()).toEqual(sorted(['A1', 'A2']));
    expect(manager.applications[apps.A1!]!.name).toBe('Applicant A1 Demo');

    const quality = await report(caller(qaManager.id));
    expect(quality.timeToFill.medianDays).toBe(10);
    expect(Object.keys(quality.applications).sort()).toEqual(sorted(['B1', 'B2']));

    const theirs = await report(caller(recruiter.id));
    expect(Object.keys(theirs.applications)).toEqual([apps.C1]);
    expect(theirs.timeToFill.rows).toEqual([]);
  });

  it("does not open another viewer's rows, by filter, list or export", async () => {
    const manager = as('manager');
    const other = await report(manager, { requisitionId: reqs.B! });
    expect(other.timeToFill.rows).toEqual([]);
    expect(other.applications).toEqual({});
    expect(other.requisitions).toEqual({});
    const exported = await manager.hiringAnalytics.export({
      ...PERIOD,
      requisitionId: reqs.B!,
      pick: 'stage:new:entered',
    });
    expect(exported.rows).toBe(0);
    const options = await manager.hiringAnalytics.options();
    expect(options.requisitions.map((r) => r.id)).toContain(reqs.A);
    expect(options.requisitions.map((r) => r.id)).not.toContain(reqs.B);
    expect(options.requisitions.map((r) => r.id)).not.toContain(reqs.C);
  });

  it('counts stages, sources and offers from the history', async () => {
    const hr = await report(as('hradmin'));
    const stage = hr.conversion.find((s) => s.kind === 'new')!;
    expect(stage.entered).toHaveLength(5);
    expect([...stage.advanced].sort()).toEqual(sorted(['A1', 'B1']));
    // A1 two days, B1 three, A2 five before it was rejected.
    expect(stage.medianDays).toBe(3);
    expect(hr.sources.map((s) => [s.name, s.applications.length, s.offers.length])).toEqual([
      ['Job board', 3, 2],
      ['Career page', 2, 2],
    ]);
    expect(hr.acceptance.accepted).toHaveLength(2);
    expect(hr.acceptance.declined).toEqual([apps.B2]);
    expect(hr.acceptance.rate).toBeCloseTo(2 / 3);
  });

  it('records costs per requisition, voids them, and keeps them as written', async () => {
    const hr = as('hrexec');
    const first = await hr.hiringAnalytics.costs.record({
      requisitionId: reqs.A!,
      kind: 'job_board',
      amountPaise: '800000',
      incurredOn: '2026-03-02',
    });
    const second = await hr.hiringAnalytics.costs.record({
      requisitionId: reqs.B!,
      kind: 'agency_fee',
      amountPaise: '200000',
      incurredOn: '2026-04-02',
      note: 'Invented agency',
    });
    expect((await report(as('hradmin'))).cost).toMatchObject({
      totalPaise: '1000000',
      perHirePaise: '500000',
      withoutCost: 0,
    });
    // A manager's figures hold their own requisition's costs only.
    expect((await report(as('manager'))).cost.totalPaise).toBe('800000');
    expect(await as('manager').hiringAnalytics.costs.list({ requisitionId: reqs.B! })).toEqual([]);

    await hr.hiringAnalytics.costs.void({ id: second.id, reason: 'Billed elsewhere' });
    expect(
      await code(hr.hiringAnalytics.costs.void({ id: second.id, reason: 'Billed elsewhere' })),
    ).toBe('CONFLICT');
    expect((await report(as('hradmin'))).cost).toMatchObject({
      totalPaise: '800000',
      perHirePaise: '400000',
      withoutCost: 1,
    });
    expect(
      await code(
        hr.hiringAnalytics.costs.record({
          requisitionId: reqs.A!,
          kind: 'job_board',
          amountPaise: '100',
          incurredOn: '2099-01-01',
        }),
      ),
    ).toBe('BAD_REQUEST');

    const audit = await q(
      `select action from audit_log where entity_type = 'recruitment.requisition_cost'
        order by seq`,
    );
    expect(audit.map((r) => r.action)).toEqual([
      'recruitment.cost.record',
      'recruitment.cost.record',
      'recruitment.cost.void',
    ]);
    const actor = await t.actor('hradmin');
    const asApp = (statement: ReturnType<typeof sql>) =>
      withScope(t.client.db, actor, (s) => s.tx.execute(statement));
    await expect(
      asApp(sql`delete from requisition_costs where id = ${first.id}`),
    ).rejects.toThrow();
    await expect(
      asApp(sql`update requisition_costs set amount_paise = 1 where id = ${first.id}`),
    ).rejects.toThrow();
  });

  it('exports the listed rows, without a phone number or e-mail', async () => {
    const hr = as('hradmin');
    const exported = await hr.hiringAnalytics.export({ ...PERIOD, pick: 'stage:new:entered' });
    expect(exported.rows).toBe(5);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Buffer.from(exported.fileBase64, 'base64') as never);
    const cells: string[] = [];
    for (const sheet of workbook.worksheets) {
      sheet.eachRow((row) => row.eachCell((cell) => cells.push(String(cell.text))));
    }
    const text = cells.join('\n');
    expect(text).toContain('Applicant A1 Demo');
    expect(text).not.toContain('+9190000770');
    expect(text).not.toMatch(/analytics\d@example\.test/);
    expect((await hr.hiringAnalytics.export({ ...PERIOD, pick: 'timeToFill' })).rows).toBe(2);
    expect(await code(hr.hiringAnalytics.export({ ...PERIOD, pick: 'everything' }))).toBe(
      'NOT_FOUND',
    );
    const audited = await q(
      `select id from audit_log where action = 'excel.export'
        and entity_id = 'recruitment.hiring_analytics'`,
    );
    expect(audited.length).toBeGreaterThanOrEqual(2);
  });

  it('refuses a period that runs backwards', async () => {
    expect(
      await code(as('hradmin').hiringAnalytics.report({ from: '2026-05-01', to: '2026-04-01' })),
    ).toBe('BAD_REQUEST');
  });

  const calls: Record<string, (c: ReturnType<typeof caller>) => Promise<unknown>> = {
    'hiringAnalytics.report': (c) => c.hiringAnalytics.report(PERIOD),
    'hiringAnalytics.options': (c) => c.hiringAnalytics.options(),
    'hiringAnalytics.export': (c) => c.hiringAnalytics.export({ ...PERIOD, pick: 'timeToFill' }),
    'hiringAnalytics.costs.list': (c) => c.hiringAnalytics.costs.list({}),
    'hiringAnalytics.costs.record': (c) =>
      c.hiringAnalytics.costs.record({
        requisitionId: ID,
        kind: 'job_board',
        amountPaise: '100',
        incurredOn: '2026-03-01',
      }),
    'hiringAnalytics.costs.void': (c) =>
      c.hiringAnalytics.costs.void({ id: ID, reason: 'Entered twice' }),
  };

  it('has a permission case for every procedure, and refuses everyone without the permission', async () => {
    const paths = Object.keys(appRouter._def.procedures).filter((k) =>
      k.startsWith('hiringAnalytics.'),
    );
    expect(paths.sort()).toEqual(Object.keys(calls).sort());
    for (const path of paths) {
      expect(await code(calls[path]!(createCaller(contextFor(null)))), path).toBe('UNAUTHORIZED');
      for (const who of ['employee', 'interviewer', 'director', 'candidate']) {
        expect(await code(calls[path]!(as(who))), `${who} ${path}`).toBe('FORBIDDEN');
      }
    }
    // A hiring manager reads and exports; recording a cost is HR's.
    for (const path of paths) {
      const result = await code(calls[path]!(as('manager')));
      const records = path.endsWith('.record') || path.endsWith('.void');
      expect(result, path).toBe(records ? 'FORBIDDEN' : 'OK');
    }
  });

  it('records hold and resume under the names the clock reads', async () => {
    const hr = as('hradmin');
    await hr.hiring.requisitions.hold({ id: reqs.C! });
    await hr.hiring.requisitions.resume({ id: reqs.C! });
    const rows = await q(
      `select action from audit_log where entity_id = $1 and action like '%requisition.%'
        order by seq`,
      [reqs.C],
    );
    expect(rows.map((r) => r.action)).toEqual([
      'recruitment.requisition.hold',
      'recruitment.requisition.resume',
    ]);
  });

  it('makes the same number of queries however many rows there are', async () => {
    const hr = as('hradmin');
    async function countQueries(work: () => Promise<unknown>): Promise<number> {
      // Every connection of the pool shares this prototype: count what goes over any of them.
      const client = await t.client.pool.connect();
      const prototype = Object.getPrototypeOf(client) as { query: (...args: unknown[]) => unknown };
      client.release();
      const original = prototype.query;
      let count = 0;
      prototype.query = function counted(this: unknown, ...args: unknown[]) {
        count += 1;
        return original.apply(this, args);
      };
      try {
        await work();
      } finally {
        prototype.query = original;
      }
      return count;
    }
    const before = await countQueries(() => report(hr));
    for (const key of ['D', 'E', 'F']) {
      const r = await requisition(key, { department: 'ENG', approved: '2026-03-10' });
      for (const n of [1, 2, 3]) {
        await application(`${key}${n}`, r, {
          source: 'job_board',
          received: '2026-03-11',
          offer: { state: 'declined', on: '2026-03-20' },
        });
      }
    }
    let grown = 0;
    const after = await countQueries(async () => {
      grown = Object.keys((await report(hr)).applications).length;
    });
    expect(grown).toBe(14);
    expect(before).toBeGreaterThan(8);
    expect(after).toBe(before);
    expect(after).toBeLessThanOrEqual(30);
  });
});
