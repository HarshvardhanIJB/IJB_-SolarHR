import { randomUUID } from 'node:crypto';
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
import { seedCompensationForTest } from '@solarhr/module-compensation/testing';
import {
  createStaffWithRole,
  seedRecruitmentForTest,
  type TestStaff,
} from '@solarhr/module-recruitment/testing';
import { respondWithExport } from '../hiring-export-route';
import { createCallerFactory, type Context, type SessionUser } from '../trpc';
import { appRouter } from './_app';

/*
 * Hiring analytics (WP-19) over a real database: who sees which requisitions' figures, that a list
 * is exactly what its figure counted, the hold clock, outcomes over an offer's versions, days in the
 * organisation's time zone, costs, the download, permissions, and that neither the queries nor what
 * the browser is sent grow with the number of applications. The rows are written directly, with
 * fixed days, so every figure is known.
 */

const createCaller = createCallerFactory(appRouter);
const gate = await databaseTestGate();

const ID = '00000000-0000-4000-8000-000000000001';
const PERIOD = { from: '2026-03-01', to: '2026-05-31' };
const JUNE = { from: '2026-06-01', to: '2026-06-30' };
/** A time of day in India; `2026-10-01` at 00:30 is still 30 September in UTC. */
const at = (day: string, time = '10:00') => `${day}T${time}:00+05:30`;

interface Offer {
  state: 'accepted' | 'declined' | 'sent' | 'expired' | 'withdrawn' | 'draft';
  /** Versions in order; one with no `sent` day is a draft that never went out. */
  versions: { sent?: string; validUntil: string }[];
  /** The candidate's answer: its day, and for an acceptance which version. */
  answered?: { day: string; time?: string; accepted?: number };
  events?: { kind: 'expired' | 'withdrawn'; version?: number; day: string }[];
}

/** One version, sent, and accepted or declined or waiting. */
const sent = (state: 'accepted' | 'declined' | 'sent', on: string, answered?: string): Offer => ({
  state,
  versions: [{ sent: on, validUntil: '2026-12-31' }],
  ...(answered
    ? { answered: { day: answered, ...(state === 'accepted' ? { accepted: 1 } : {}) } }
    : {}),
});

describe.skipIf(!gate.available)('hiring analytics (database)', () => {
  let t: SeededTestDatabase;
  let qaManager: TestStaff;
  let recruiter: TestStaff;
  let raiser: TestStaff;
  let structure: string;
  const reqs: Record<string, string> = {};
  const apps: Record<string, string> = {};
  let serial = 0;

  const q = async (text: string, values: unknown[] = []) =>
    (await t.client.pool.query(text, values)).rows as Record<string, string>[];
  const one = async (text: string, values: unknown[] = []) => (await q(text, values))[0]!.id!;

  /** An approved requisition with an opening and its stages. */
  async function requisition(
    key: string,
    input: {
      department: string;
      approved: string;
      manager?: string;
      recruiter?: string;
      raisedBy?: string;
    },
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
         justification, hiring_manager_user_id, recruiter_user_id, created_by, decided_at)
       values ($1, $2, '{}'::jsonb, 'approved', 'new_seat', $3, $4, $5, $6, 1, 2, '2026-07-01',
         'Test seat for analytics', $7, $8, $9, $10) returning id`,
      [
        org,
        `REQ/AN/${key}`,
        `Analytics seat ${key}`,
        department,
        grade,
        entity,
        input.manager ?? null,
        input.recruiter ?? null,
        input.raisedBy ?? null,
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
      receivedTime?: string;
      moves?: [string, string][];
      offer?: Offer;
    },
  ) {
    const org = t.orgId;
    serial += 1;
    const name = `Applicant ${key} Demo`;
    const source = await one(
      `select id from recruitment_source_types where org_id = $1 and key = $2`,
      [org, input.source],
    );
    const received = at(input.received, input.receivedTime);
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
        received,
      ],
    );
    const candidate = await one(
      `insert into candidates (org_id, full_name) values ($1, $2) returning id`,
      [org, name],
    );
    const stage = async (kind: string) =>
      one(`select id from opening_stages where opening_id = $1 and kind = $2`, [r.opening, kind]);
    const moves: [string, string][] = [['new', input.received], ...(input.moves ?? [])];
    for (const [index, [kind, day]] of moves.entries()) {
      await q(
        `insert into application_stage_events (org_id, application_id, opening_id, to_stage_id,
           to_kind, to_name, via, created_at)
         values ($1, $2, $3, $4, $5, $5, 'board', $6)`,
        [org, id, r.opening, await stage(kind), kind, index === 0 ? received : at(day)],
      );
    }
    await q(
      `insert into application_pipeline (application_id, org_id, opening_id, candidate_id, stage_id)
       values ($1, $2, $3, $4, $5)`,
      [id, org, r.opening, candidate, await stage(moves.at(-1)![0])],
    );
    if (input.offer) await offer(id, candidate, r, input.offer);
    apps[key] = id;
  }

  /** The rows the offer services leave: the offer, its versions and its history. */
  async function offer(
    applicationId: string,
    candidateId: string,
    r: Awaited<ReturnType<typeof requisition>>,
    input: Offer,
  ) {
    const org = t.orgId;
    const versions = input.versions.map((v) => ({ ...v, id: randomUUID() }));
    const lastSent = versions.filter((v) => v.sent).at(-1)?.sent;
    const { answered } = input;
    const offerId = await one(
      `insert into offers (org_id, application_id, candidate_id, opening_id, requisition_id,
         position_id, grade_id, department_id, legal_entity_id, state, current_version_no, sent_at,
         responded_at, accepted_version_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) returning id`,
      [
        org,
        applicationId,
        candidateId,
        r.opening,
        r.id,
        r.seat,
        r.grade,
        r.department,
        r.entity,
        input.state,
        versions.length,
        lastSent ? at(lastSent) : null,
        answered ? at(answered.day, answered.time) : null,
        answered?.accepted ? versions[answered.accepted - 1]!.id : null,
      ],
    );
    for (const [index, v] of versions.entries()) {
      await q(
        `insert into offer_versions (id, org_id, offer_id, version_no, status, structure_version_id,
           annual_pay_enc, breakdown_enc, joining_date, valid_until, sent_at)
         values ($1, $2, $3, $4, $5, $6, 'sealed', 'sealed', '2026-12-31', $7, $8)`,
        [
          v.id,
          org,
          offerId,
          index + 1,
          v.sent ? 'approved' : 'draft',
          structure,
          v.validUntil,
          v.sent ? at(v.sent) : null,
        ],
      );
    }
    for (const event of input.events ?? []) {
      await q(
        `insert into offer_events (org_id, offer_id, version_id, kind, created_at)
         values ($1, $2, $3, $4, $5)`,
        [
          org,
          offerId,
          event.version ? versions[event.version - 1]!.id : null,
          event.kind,
          at(event.day),
        ],
      );
    }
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
    await seedCompensationForTest(t);
    structure = await one(`select id from salary_structure_versions where org_id = $1 limit 1`, [
      t.orgId,
    ]);
    const manager = (name: string, department: string) =>
      createStaffWithRole(t, { name, roleKey: 'hiring_manager', scope: { department } });
    qaManager = await manager('Qadir Demo-Manager', 'QA');
    recruiter = await manager('Rekha Demo-Recruiter', 'ENG');
    raiser = await manager('Ritu Demo-Raiser', 'ENG');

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
      offer: sent('accepted', '2026-03-20', '2026-03-31'),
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
      offer: sent('accepted', '2026-04-05', '2026-04-11'),
    });
    await application('B2', b, {
      source: 'job_board',
      received: '2026-04-02',
      offer: sent('declined', '2026-04-05', '2026-04-12'),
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
      offer: sent('sent', '2026-04-20'),
    });

    // D: June, the one somebody only raised. Offers with more than one version.
    const d = await requisition('D', {
      department: 'ENG',
      approved: '2026-06-01',
      raisedBy: raiser.id,
    });
    const first = { sent: '2026-06-01', validUntil: '2026-06-10' };
    // Lapsed, re-drafted, the draft withdrawn without being sent.
    await application('D1', d, {
      source: 'job_board',
      received: '2026-06-01',
      offer: {
        state: 'withdrawn',
        versions: [first, { validUntil: '2026-06-30' }],
        events: [
          { kind: 'expired', version: 1, day: '2026-06-11' },
          { kind: 'withdrawn', day: '2026-06-20' },
        ],
      },
    });
    // Lapsed, sent again, accepted.
    await application('D2', d, {
      source: 'job_board',
      received: '2026-06-01',
      offer: {
        state: 'accepted',
        versions: [first, { sent: '2026-06-15', validUntil: '2026-06-30' }],
        answered: { day: '2026-06-20', accepted: 2 },
        events: [{ kind: 'expired', version: 1, day: '2026-06-11' }],
      },
    });
    // Sent twice (a change was asked for), then withdrawn by the company.
    await application('D3', d, {
      source: 'job_board',
      received: '2026-06-01',
      offer: {
        state: 'withdrawn',
        versions: [
          { sent: '2026-06-02', validUntil: '2026-06-25' },
          { sent: '2026-06-08', validUntil: '2026-06-25' },
        ],
        events: [{ kind: 'withdrawn', day: '2026-06-09' }],
      },
    });

    // E: either side of midnight between September and October.
    const e = await requisition('E', { department: 'ENG', approved: '2026-09-01' });
    await application('E1', e, {
      source: 'job_board',
      received: '2026-09-30',
      receivedTime: '23:30',
    });
    await application('E2', e, {
      source: 'job_board',
      received: '2026-10-01',
      receivedTime: '00:30',
      offer: {
        state: 'declined',
        versions: [{ sent: '2026-10-01', validUntil: '2026-10-31' }],
        answered: { day: '2026-10-01', time: '00:30' },
      },
    });
  }, 180_000);
  afterAll(() => t?.drop());

  const contextFor = (session: SessionUser | null): Context => ({
    pingDb: () => t.client.ping(),
    getDb: () => t.client.db,
    getSessionUser: async () => session,
    request: { requestId: 'test-request', ipAddress: '10.1.1.1' },
  });
  const sessionOf = (userId: string, userType: 'staff' | 'candidate' = 'staff'): SessionUser => ({
    userId,
    orgId: t.orgId,
    userType,
    twoFactorEnabled: true,
  });
  const caller = (userId: string, userType: 'staff' | 'candidate' = 'staff') =>
    createCaller(contextFor(sessionOf(userId, userType)));
  const as = (key: string) => caller(t.userId(key), key === 'candidate' ? 'candidate' : 'staff');
  const code = async (promise: Promise<unknown>) => {
    try {
      await promise;
      return 'OK';
    } catch (error) {
      return error instanceof TRPCError ? error.code : String(error);
    }
  };
  type Who = ReturnType<typeof caller>;
  const report = (who: Who, extra: Partial<typeof PERIOD> & { requisitionId?: string } = {}) =>
    who.hiringAnalytics.report({ ...PERIOD, ...extra });
  const list = (who: Who, pick: string, extra: Partial<typeof PERIOD> = {}, page = 1) =>
    who.hiringAnalytics.list({ ...PERIOD, ...extra, pick, page });
  /** The applications a list shows. */
  const listed = async (who: Who, pick: string, extra: Partial<typeof PERIOD> = {}) => {
    const result = await list(who, pick, extra);
    if (result.type !== 'applications') throw new Error(`Not a list of applications: ${pick}`);
    return result.rows.map((r) => r.applicationId).sort();
  };
  const sorted = (keys: string[]) => keys.map((k) => apps[k]!).sort();
  const download = (userId: string | null, params: Record<string, string>) =>
    respondWithExport(
      contextFor(userId ? sessionOf(userId) : null),
      `http://localhost/api/hiring/analytics/export?${new URLSearchParams({ ...PERIOD, ...params }).toString()}`,
    );
  const cellsOf = async (response: Response) => {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Buffer.from(await response.arrayBuffer()) as never);
    const cells: string[] = [];
    for (const sheet of workbook.worksheets) {
      sheet.eachRow((row) => row.eachCell((cell) => cells.push(String(cell.text))));
    }
    return cells.join('\n');
  };

  it('gives each viewer their own totals: HR all, a manager, a recruiter and a raiser theirs', async () => {
    const hr = await report(as('hradmin'));
    expect(hr.timeToFill).toMatchObject({ medianDays: 15, count: 2 });
    const rows = await list(as('hradmin'), 'timeToFill');
    expect(rows.rows).toMatchObject([
      { requisitionId: reqs.B, heldDays: 0, days: 10 },
      { requisitionId: reqs.A, heldDays: 10, days: 20 },
    ]);
    expect(await listed(as('hradmin'), 'hired:received')).toEqual(
      sorted(['A1', 'A2', 'B1', 'B2', 'C1']),
    );

    expect((await report(as('manager'))).timeToFill.medianDays).toBe(20);
    expect(await listed(as('manager'), 'hired:received')).toEqual(sorted(['A1', 'A2']));
    expect((await report(caller(qaManager.id))).timeToFill.medianDays).toBe(10);
    expect(await listed(caller(qaManager.id), 'hired:received')).toEqual(sorted(['B1', 'B2']));
    expect(await listed(caller(recruiter.id), 'hired:received')).toEqual([apps.C1]);
    expect((await report(caller(recruiter.id))).timeToFill.count).toBe(0);
    expect(await listed(caller(raiser.id), 'hired:received')).toEqual([]);
    expect(await listed(caller(raiser.id), 'hired:received', JUNE)).toEqual(
      sorted(['D1', 'D2', 'D3']),
    );
    expect(await listed(caller(qaManager.id), 'hired:received', JUNE)).toEqual([]);
  });

  it('sends figures with no name or application in them, and names with a page of a list', async () => {
    const text = JSON.stringify(await report(as('hradmin')));
    expect(text).not.toContain('Applicant');
    for (const id of Object.values(apps)) expect(text).not.toContain(id);
    const page = await list(as('manager'), 'stage:new:entered');
    expect(page).toMatchObject({ total: 2, page: 1, pageSize: 50 });
    expect(page.rows).toMatchObject([
      { name: 'Applicant A1 Demo', requisition: 'REQ/AN/A' },
      { name: 'Applicant A2 Demo' },
    ]);
    expect(JSON.stringify(page)).not.toMatch(/\+9190000770|analytics\d@example\.test/);
  });

  it("does not open another viewer's rows, by filter, list or download", async () => {
    const manager = as('manager');
    const other = await report(manager, { requisitionId: reqs.B! });
    expect(other).toMatchObject({ timeToFill: { count: 0 }, toHire: { received: 0 } });
    const rows = await manager.hiringAnalytics.list({
      ...PERIOD,
      requisitionId: reqs.B!,
      pick: 'hired:received',
      page: 1,
    });
    expect(rows.total).toBe(0);
    const file = await download(t.userId('manager'), {
      requisitionId: reqs.B!,
      pick: 'stage:new:entered',
    });
    expect(await cellsOf(file)).not.toContain('Applicant B');
    const options = await manager.hiringAnalytics.options();
    expect(options.requisitions.map((r) => r.id)).toContain(reqs.A);
    expect(options.requisitions.map((r) => r.id)).not.toContain(reqs.B);
    expect(options.requisitions.map((r) => r.id)).not.toContain(reqs.C);
  });

  it('counts stages, sources and offers from the history', async () => {
    const hr = await report(as('hradmin'));
    const stage = hr.conversion.find((s) => s.kind === 'new')!;
    expect(stage).toMatchObject({ entered: 5, advanced: 2 });
    // A1 two days, B1 three, A2 five before it was rejected.
    expect(stage.medianDays).toBe(3);
    expect(await listed(as('hradmin'), 'stage:new:advanced')).toEqual(sorted(['A1', 'B1']));
    expect(hr.sources.map((s) => [s.name, s.applications, s.offers])).toEqual([
      ['Job board', 3, 2],
      ['Career page', 2, 2],
    ]);
    expect(hr.acceptance).toMatchObject({ accepted: 2, declined: 1, lapsed: 0 });
    expect(hr.acceptance.rate).toBeCloseTo(2 / 3);
  });

  it('decides offers over every version that was sent', async () => {
    const june = await report(as('hradmin'), JUNE);
    // D1 lapsed although its offer was withdrawn since; D2 lapsed and was later accepted.
    expect(june.acceptance).toMatchObject({ accepted: 1, lapsed: 2, declined: 0, withdrawn: 1 });
    expect(june.acceptance.rate).toBeCloseTo(1 / 3);
    expect(await listed(as('hradmin'), 'acceptance:lapsed', JUNE)).toEqual(sorted(['D1', 'D2']));
    expect(await listed(as('hradmin'), 'acceptance:withdrawn', JUNE)).toEqual([apps.D3]);
    const decided = await list(as('hradmin'), 'acceptance:decided', JUNE);
    expect(decided.total).toBe(3);
    // A period holding only the day the offers ran out still finds the lapses.
    const lapseDay = { from: '2026-06-10', to: '2026-06-10' };
    expect((await report(as('hradmin'), lapseDay)).acceptance.lapsed).toBe(2);
    const withdrawalDay = { from: '2026-06-09', to: '2026-06-09' };
    expect((await report(as('hradmin'), withdrawalDay)).acceptance.withdrawn).toBe(1);
    // "Offers" counts the first send, whichever version: only D3 first went out on or after the 2nd.
    const later = await report(as('hradmin'), { from: '2026-06-02', to: '2026-06-30' });
    expect(later.sources.map((s) => s.offers)).toEqual([1]);
  });

  it("puts a day where it falls in the organisation's time zone, not in UTC", async () => {
    const september = await report(as('hradmin'), { from: '2026-09-01', to: '2026-09-30' });
    const october = await report(as('hradmin'), { from: '2026-10-01', to: '2026-10-31' });
    expect(september.toHire.received).toBe(1);
    expect(september.acceptance.declined).toBe(0);
    expect(october.toHire.received).toBe(1);
    expect(october.acceptance.declined).toBe(1);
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
    const voiding = sql`voided_at = now(), void_reason = 'Wrong'`;
    for (const change of [
      sql`amount_paise = 1`,
      // A void in nobody's name, in somebody else's, or one that also moves the entry's id.
      voiding,
      sql`${voiding}, voided_by = ${ID}`,
      sql`${voiding}, voided_by = ${actor.userId}, id = gen_random_uuid()`,
    ]) {
      await expect(
        asApp(sql`update requisition_costs set ${change} where id = ${first.id}`),
      ).rejects.toThrow();
    }
    await expect(
      asApp(sql`delete from requisition_costs where id = ${first.id}`),
    ).rejects.toThrow();
    // Not even with its requisition, by whoever may delete one.
    const lone = await requisition('LONE', { department: 'ENG', approved: '2027-01-01' });
    await q(`delete from job_openings where requisition_id = $1`, [lone.id]);
    await q(
      `insert into requisition_costs (org_id, requisition_id, kind, amount_paise, incurred_on)
       values ($1, $2, 'job_board', 100, '2026-03-01')`,
      [t.orgId, lone.id],
    );
    await expect(q(`delete from requisitions where id = $1`, [lone.id])).rejects.toThrow(
      /requisition_costs/,
    );
  });

  it('downloads the listed rows, without a phone number or e-mail, and audits it', async () => {
    const hr = t.userId('hradmin');
    const file = await download(hr, { pick: 'stage:new:entered' });
    expect(file.status).toBe(200);
    expect(file.headers.get('content-disposition')).toContain(
      'hiring-conversion-2026-03-01-2026-05-31.xlsx',
    );
    const text = await cellsOf(file);
    for (const key of ['A1', 'A2', 'B1', 'B2', 'C1']) {
      expect(text).toContain(`Applicant ${key} Demo`);
    }
    expect(text).not.toContain('+9190000770');
    expect(text).not.toMatch(/analytics\d@example\.test/);
    expect((await download(hr, { pick: 'everything' })).status).toBe(404);
    expect((await download(hr, { pick: 'timeToFill', from: 'soon' })).status).toBe(400);
    expect((await download(null, { pick: 'timeToFill' })).status).toBe(401);
    for (const who of ['employee', 'director']) {
      expect((await download(t.userId(who), { pick: 'timeToFill' })).status).toBe(403);
    }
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

  const calls: Record<string, (c: Who) => Promise<unknown>> = {
    'hiringAnalytics.report': (c) => c.hiringAnalytics.report(PERIOD),
    'hiringAnalytics.list': (c) =>
      c.hiringAnalytics.list({ ...PERIOD, pick: 'timeToFill', page: 1 }),
    'hiringAnalytics.options': (c) => c.hiringAnalytics.options(),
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
    // A hiring manager reads; recording a cost is HR's.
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

  it('fills a seat with an earlier acceptance from before the period, not a later one in it', async () => {
    const g = await requisition('G', { department: 'ENG', approved: '2027-02-01' });
    for (const [key, day] of [
      ['G1', '2027-02-10'],
      ['G2', '2027-03-10'],
    ] as const) {
      await application(key, g, {
        source: 'job_board',
        received: '2027-01-15',
        offer: sent('accepted', '2027-02-05', day),
      });
    }
    const hr = as('hradmin');
    const february = await report(hr, { from: '2027-02-01', to: '2027-02-28' });
    expect(february.timeToFill).toMatchObject({ count: 1, medianDays: 9 });
    // March holds the second acceptance only: the seat was filled before it.
    const march = await report(hr, { from: '2027-03-01', to: '2027-03-31' });
    expect(march.timeToFill.count).toBe(0);
    expect(march.acceptance.accepted).toBe(1);
  });

  it('takes off a hold that began before the period', async () => {
    const h = await requisition('H', { department: 'ENG', approved: '2027-05-01' });
    await holdRow(h.id, 'hold', '2027-05-05');
    await holdRow(h.id, 'resume', '2027-06-05');
    await application('H1', h, {
      source: 'job_board',
      received: '2027-05-02',
      offer: sent('accepted', '2027-06-10', '2027-06-15'),
    });
    const rows = await list(as('hradmin'), 'timeToFill', { from: '2027-06-01', to: '2027-06-30' });
    expect(rows.rows).toMatchObject([{ requisitionId: h.id, heldDays: 31, days: 14 }]);
  });

  /** Applications in bulk: each with two moves, every fifth with a declined offer. */
  async function bulk(r: Awaited<ReturnType<typeof requisition>>, count: number, day: string) {
    const org = t.orgId;
    const source = await one(
      `select id from recruitment_source_types where org_id = $1 and key = 'job_board'`,
      [org],
    );
    await q(
      `insert into applications (org_id, number, opening_id, requisition_id, department_id,
         legal_entity_id, full_name, phone, source_type_id, consent_purpose, consent_text,
         consent_version, consent_method, consented_at, submitted_at)
       select $1::uuid, 'APP/BULK/' || $9::text || '/' || n, $2::uuid, $3::uuid, $4::uuid, $5::uuid, 'Bulk ' || n || ' Demo',
         '+9180' || lpad(n::text, 8, '0'), $6::uuid, 'p', 't', 'v', 'verbal', $7::timestamptz,
         $7::timestamptz
         from generate_series(1, $8::int) n`,
      [org, r.opening, r.id, r.department, r.entity, source, at(day), count, r.id],
    );
    for (const kind of ['new', 'screening']) {
      await q(
        `insert into application_stage_events (org_id, application_id, opening_id, to_stage_id,
           to_kind, to_name, via, created_at)
         select $1::uuid, a.id, $2::uuid, s.id, s.kind, s.name, 'board', $4::timestamptz
           from applications a join opening_stages s on s.opening_id = $2 and s.kind = $3
          where a.requisition_id = $5`,
        [org, r.opening, kind, at(day), r.id],
      );
    }
    await q(
      `with chosen as (
         select id, gen_random_uuid() as candidate, gen_random_uuid() as offer
           from applications where requisition_id = $2 and right(number, 1) in ('0', '5')
       ), people as (
         insert into candidates (id, org_id, full_name) select candidate, $1::uuid, 'Bulk' from chosen
       ), made as (
         insert into offers (id, org_id, application_id, candidate_id, opening_id, requisition_id,
           position_id, grade_id, department_id, legal_entity_id, state, sent_at, responded_at)
         select offer, $1::uuid, id, candidate, $3::uuid, $2::uuid, $4::uuid, $5::uuid, $6::uuid,
           $7::uuid, 'declined', $8::timestamptz, $8::timestamptz from chosen
       )
       insert into offer_versions (org_id, offer_id, version_no, status, structure_version_id,
         annual_pay_enc, breakdown_enc, joining_date, valid_until, sent_at)
       select $1::uuid, offer, 1, 'approved', $9::uuid, 'sealed', 'sealed', '2026-12-31'::date,
         '2026-12-31'::date, $8::timestamptz
         from chosen`,
      [org, r.id, r.opening, r.seat, r.grade, r.department, r.entity, at(day), structure],
    );
  }

  it('asks the same number of questions and sends as little for thousands of applications', async () => {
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
    const size = 5000;
    const few = await requisition('FEW', { department: 'ENG', approved: '2026-11-01' });
    await bulk(few, 10, '2026-11-02');
    const small = { from: '2026-11-01', to: '2026-11-30' };
    const fewReport = () => report(hr, small);
    const fewList = () => list(hr, 'hired:received', small);
    const before = [await countQueries(fewReport), await countQueries(fewList)];
    const fewBytes = JSON.stringify(await fewReport()).length;

    const many = await requisition('MANY', { department: 'ENG', approved: '2026-12-01' });
    await bulk(many, size, '2026-12-02');
    const large = { from: '2026-12-01', to: '2026-12-31' };
    const after = [
      await countQueries(() => report(hr, large)),
      await countQueries(() => list(hr, 'hired:received', large)),
    ];
    expect(before[0]).toBeGreaterThan(8);
    expect(after).toEqual(before);
    expect(after[0]).toBeLessThanOrEqual(30);

    const figures = await report(hr, large);
    expect(figures.toHire.received).toBe(size);
    expect(figures.acceptance.declined).toBe(size / 5);
    const bytes = JSON.stringify(figures).length;
    expect(bytes).toBeLessThan(fewBytes + 200);
    expect(bytes).toBeLessThan(4_000);
    const last = await list(hr, 'hired:received', large, size / 50);
    expect(last).toMatchObject({ total: size, page: size / 50 });
    expect(last.rows).toHaveLength(50);
    expect(JSON.stringify(last).length).toBeLessThan(30_000);
    // The download holds them all.
    const file = await download(t.userId('hradmin'), { ...large, pick: 'hired:received' });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Buffer.from(await file.arrayBuffer()) as never);
    expect(workbook.worksheets[0]!.actualRowCount).toBe(size + 1);
  }, 180_000);
});
