import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TRPCError } from '@trpc/server';
import { eq } from '@solarhr/db/orm';
import { orgs } from '@solarhr/db';
import { loadActor, withScope, type Actor } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  nextTestPhone,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { registerAttendanceApprovals, requestRegularisation } from '@solarhr/module-attendance';
import { proposePayAssignment } from '@solarhr/module-compensation';
import { createClaim } from '@solarhr/module-expenses';
import { raiseCase } from '@solarhr/module-helpdesk';
import {
  addEmployeeLogin,
  grantRole,
  ist,
  pinClocks,
  seedHomeForTest,
} from '@solarhr/module-home/testing';
import { applyForLeave, registerLeaveSeams, runAccrual } from '@solarhr/module-leave';
import { proposeBankAccount, proposeIdentifier } from '@solarhr/module-people';
import { enterApplication } from '@solarhr/module-recruitment';
import { createCandidate, createStaffWithRole } from '@solarhr/module-recruitment/testing';
import { seedTravel } from '@solarhr/module-travel/seed';
import { createCallerFactory, type Context, type SessionUser } from '../trpc';
import { appRouter } from './_app';
import { globalSearch, type SearchGroup, type SearchGroupKind } from './search';

/*
 * Global search (UI-07). Every group is asked by people who may see its records and by people who may
 * not: no permission, the wrong scope, somebody else's. Pay, identifiers, bank details, phones and
 * personal e-mail are never matched, even by HR. The demo staff are invented; Sameer is an employee
 * who reports to Farhan, Kavita is HR. Every record made for the search carries an invented word.
 */

const createCaller = createCallerFactory(appRouter);
const gate = await databaseTestGate();
const NOW = ist('2026-11-06', '10:00');

const WORD = 'quillfeather';
const PAN = 'QXPZS4821K';
const ACCOUNT = '447812300991';
const ANNUAL_PAISE = '123456700';
const PHONE = '+919812304567';
const PERSONAL_EMAIL = 'quill.home@example.test';

describe.skipIf(!gate.available)('global search (database)', () => {
  let t: SeededTestDatabase;
  let hr: Actor;
  let sameer: Actor;
  let farhan: Actor;
  let stranger: Actor;
  /** Every read permission a search uses, over the whole company, without the narrower ones. */
  let wide: Actor;
  /** The same permissions over a department that holds none of the records. */
  let elsewhere: Actor;
  /** A help desk worker who is not in the group that owns the sensitive category. */
  let desk: Actor;
  let sameerPerson: string;

  const as = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(t.client.db, actor, work);
  const search = (actor: Actor, q: string) => as(actor, (s) => globalSearch(s, q));
  const one = async <R extends Record<string, unknown>>(text: string, values: unknown[] = []) => {
    const { rows } = await t.client.pool.query<R>(text, values);
    if (!rows[0]) throw new Error(`Nothing for: ${text}`);
    return rows[0];
  };
  const kinds = (groups: SearchGroup[]) => groups.map((g) => g.kind).sort();
  const titles = (groups: SearchGroup[], kind: SearchGroupKind) =>
    (groups.find((g) => g.kind === kind)?.items ?? []).map((item) => item.title);

  async function login(roleKey: string, permissions: string[], department?: string) {
    const role = await one<{ id: string }>(
      `insert into roles (org_id, key, name) values ($1, $2, $2) returning id`,
      [t.orgId, roleKey],
    );
    await t.client.pool.query(
      `insert into role_permissions (org_id, role_id, permission)
       select $1, $2, unnest($3::text[])`,
      [t.orgId, role.id, permissions],
    );
    const staff = await createStaffWithRole(t, {
      name: `Searcher Demo-${roleKey}`,
      roleKey,
      scope: department ? { department } : 'all',
    });
    return staff.actor();
  }

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedHomeForTest(t);
    // The home shows no trips, so its fixtures leave travel's permissions out.
    await seedTravel(t.client.db, t.orgId);
    registerLeaveSeams();
    registerAttendanceApprovals();
    pinClocks(() => NOW);
    await t.client.db.update(orgs).set({ requireStaffMfa: false }).where(eq(orgs.id, t.orgId));
    hr = await t.actor('hradmin');
    sameer = await grantRole(t, 'employee', 'employee');
    farhan = await grantRole(t, 'manager', 'hiring_manager', { type: 'all' });
    sameerPerson = t.id('person:POS-0005');
    await as(hr, (s) => runAccrual(s, { from: '2026-01-01', to: '2026-11-06' }, { now: NOW }));

    // Leave and a correction, both waiting for Farhan.
    const earned = await one<{ id: string }>(
      `select id from leave_types where org_id = $1 and code = 'EL'`,
      [t.orgId],
    );
    await as(sameer, (s) =>
      applyForLeave(s, {
        leaveTypeId: earned.id,
        fromDate: '2026-11-10',
        toDate: '2026-11-11',
        startPortion: 'full',
        endPortion: 'full',
        reason: 'Family function out of town',
      }),
    );
    await as(sameer, (s) =>
      requestRegularisation(
        s,
        { workDate: '2026-11-05', kind: 'wfh', reason: 'Worked from home on Thursday' },
        { now: NOW },
      ),
    );

    // A claim that was handed in and one still a draft.
    const handedIn = await as(sameer, (s) => createClaim(s, { purpose: `${WORD} site survey` }));
    await t.client.pool.query(
      `update expense_claims set status = 'submitted', serial = 'EXP-QF-1' where id = $1`,
      [handedIn.id],
    );
    await as(sameer, (s) => createClaim(s, { purpose: `${WORD} draft only` }));

    // A trip handed in, and documents on Sameer's record: an ordinary and a sensitive one.
    const seat = await one<{
      legal_entity_id: string;
      department_id: string;
      employment_id: string;
      user_id: string;
    }>(
      `select v.legal_entity_id, v.department_id, e.id as employment_id, p.user_id
         from people p
         join employments e on e.person_id = p.id and e.end_date is null
         join position_versions v on v.position_id = e.position_id and v.effective_to is null
        where p.id = $1`,
      [sameerPerson],
    );
    const trip = await one<{ id: string }>(
      `insert into travel_trips
         (org_id, person_id, claimant_user_id, legal_entity_id, department_id, purpose)
       values ($1, $2, $3, $4, $5, $6) returning id`,
      [
        t.orgId,
        sameerPerson,
        seat.user_id,
        seat.legal_entity_id,
        seat.department_id,
        `${WORD} plant visit`,
      ],
    );
    await t.client.pool.query(
      `update travel_trips set status = 'submitted', serial = 'TRV-QF-1' where id = $1`,
      [trip.id],
    );
    for (const [key, title, sensitive] of [
      ['search_note', `${WORD} welcome note`, false],
      ['search_secret', `${WORD} sealed note`, true],
    ] as const) {
      const type = await one<{ id: string }>(
        `insert into document_types
           (org_id, key, name, allowed_media_types, max_size_bytes, sensitive)
         values ($1, $2, $2, '{application/pdf}', 1000000, $3) returning id`,
        [t.orgId, key, sensitive],
      );
      await t.client.pool.query(
        `insert into documents
           (org_id, document_type_id, owner_entity_type, owner_entity_id, title, subject_user_id,
            legal_entity_id, department_id, status)
         values ($1, $2, 'people.person', $3, $4, $5, $6, $7, 'active')`,
        [
          t.orgId,
          type.id,
          sameerPerson,
          title,
          seat.user_id,
          seat.legal_entity_id,
          seat.department_id,
        ],
      );
    }

    // Help cases: an ordinary one and one in the sensitive category.
    for (const [category, subject] of [
      ['pay', `${WORD} payslip question`],
      ['personal', `${WORD} private matter`],
    ] as const) {
      const row = await one<{ id: string }>(
        `select id from helpdesk_categories where org_id = $1 and key = $2`,
        [t.orgId, category],
      );
      await as(sameer, (s) =>
        raiseCase(s, { categoryId: row.id, subject, body: 'Invented question for a test.' }),
      );
    }

    // A candidate who applied to the published demo opening.
    const opening = await one<{ id: string; department_id: string }>(
      `select id, department_id from job_openings
        where org_id = $1 and slug = 'quality-engineer-ahmedabad-demo'`,
      [t.orgId],
    );
    const phone = await nextTestPhone(t.client.pool);
    await as(hr, (s) =>
      enterApplication(s, {
        openingId: opening.id,
        fullName: 'Quillfeather Demo-Applicant',
        phone,
        email: 'applicant.search@example.test',
        sourceKey: 'walk_in',
        consentMethod: 'paper',
        consentConfirmed: true,
      }),
    );

    // Values that must never be found: sealed identifiers and pay, a phone and a personal address.
    await as(hr, (s) =>
      proposeIdentifier(s, sameerPerson, {
        kind: 'pan',
        value: PAN,
        effectiveFrom: '2026-01-01',
      }),
    );
    await as(hr, (s) =>
      proposeBankAccount(s, sameerPerson, {
        accountHolderName: 'Sameer Demo-Patil',
        bankName: 'Demo Bank',
        ifsc: 'DEMO0000001',
        accountType: 'savings',
        accountNumber: ACCOUNT,
        effectiveFrom: '2026-01-01',
      }),
    );
    await as(hr, (s) =>
      proposePayAssignment(s, seat.employment_id, {
        annualPay: ANNUAL_PAISE,
        effectiveFrom: '2026-12-01',
        reason: 'correction',
        note: 'Search test.',
      }),
    );
    await t.client.pool.query(`update people set phone = $2 where id = $1`, [sameerPerson, PHONE]);
    await t.client.pool.query(
      `insert into person_details (org_id, person_id, personal_email) values ($1, $2, $3)
       on conflict (person_id) do update set personal_email = excluded.personal_email`,
      [t.orgId, sameerPerson, PERSONAL_EMAIL],
    );

    const reads = [
      'people.profile.read',
      'people.profile.basic.read',
      'documents.document.read',
      'leave.request.read',
      'attendance.regularisation.read',
      'expenses.claim.read',
      'travel.trip.read',
      'recruitment.application.read',
    ];
    const away = await one<{ code: string }>(
      `with recursive chain as (
         select id, parent_id from departments where id = any($2::uuid[])
         union
         select d.id, d.parent_id from departments d join chain c on d.id = c.parent_id
       )
       select code from departments
        where org_id = $1 and id not in (select id from chain) order by code limit 1`,
      [t.orgId, [seat.department_id, opening.department_id]],
    );
    wide = await login('search_wide', reads);
    elsewhere = await login('search_elsewhere', reads, away.code);
    desk = await login('search_desk', ['helpdesk.case.read', 'helpdesk.case.work']);
    const nobody = await createStaffWithRole(t, { name: 'Outside Demo-Person', roleKey: 'none' });
    stranger = await loadActor(t.client.db, { orgId: t.orgId, userId: nobody.id });
  }, 420_000);

  afterAll(() => {
    pinClocks(null);
    return t?.drop();
  });

  it('gives HR every kind of record, each with a title, a context line and its link', async () => {
    const found = await search(hr, WORD);
    expect(kinds(found)).toEqual(['candidates', 'documents', 'expenses', 'helpdesk', 'travel']);
    expect(titles(found, 'documents').sort()).toEqual([
      `${WORD} sealed note`,
      `${WORD} welcome note`,
    ]);
    // A draft stays with its claimant.
    expect(titles(found, 'expenses')).toEqual([`EXP-QF-1 · ${WORD} site survey`]);
    for (const item of found.flatMap((g) => g.items)) {
      expect(item.title).not.toBe('');
      expect(item.href).toMatch(/^\/staff\//);
    }
    const byName = await search(hr, 'sameer patil');
    expect(kinds(byName)).toEqual(
      expect.arrayContaining(['corrections', 'leave', 'people', 'travel']),
    );
    expect(titles(byName, 'people')).toEqual(['Sameer Demo-Patil']);
  });

  it('finds a person by name, employee code, work e-mail, designation and department', async () => {
    const facts = await one<Record<string, string>>(
      `select p.work_email, ed.employee_code, v.title, d.name as department
         from people p
         join employments e on e.person_id = p.id and e.end_date is null
         join employment_details ed on ed.employment_id = e.id
         join position_versions v on v.position_id = e.position_id and v.effective_to is null
         join departments d on d.id = v.department_id
        where p.id = $1`,
      [sameerPerson],
    );
    for (const q of [
      'sameer',
      facts.employee_code!,
      facts.work_email!,
      `sameer ${facts.title!}`,
      `sameer ${facts.department!}`,
    ]) {
      expect(titles(await search(hr, q), 'people'), q).toContain('Sameer Demo-Patil');
    }
  });

  it('gives the owner their own records and no candidate, and the draft too', async () => {
    const found = await search(sameer, WORD);
    expect(titles(found, 'expenses').sort()).toEqual([
      `EXP-QF-1 · ${WORD} site survey`,
      `${WORD} draft only`,
    ]);
    expect(kinds(found)).not.toContain('candidates');
    const links = found.flatMap((g) => g.items.map((item) => item.href));
    expect(links.filter((href) => href.startsWith('/staff/expenses/'))).toEqual([]);
  });

  it('gives the manager the work waiting for them', async () => {
    const found = await search(farhan, 'leave');
    const waiting = found.find((g) => g.kind === 'approvals');
    expect(waiting?.items[0]?.title).toMatch(/^Leave, /);
    expect(waiting?.items[0]?.href).toMatch(/^\/staff\/approvals\?request=/);
    expect((await search(sameer, 'leave')).map((g) => g.kind)).not.toContain('approvals');
  });

  it('gives a login with no role nothing at all', async () => {
    for (const q of [WORD, 'sameer', 'leave', 'demo']) {
      expect(await search(stranger, q), q).toEqual([]);
    }
  });

  it('gives a colleague nothing of another person’s records', async () => {
    const actor = await addEmployeeLogin(t, {
      name: 'Lakshmi Demo-Test',
      personId: t.id('person:POS-0007'),
    });
    expect(await search(actor, WORD)).toEqual([]);
    for (const group of await search(actor, 'sameer')) expect(group.kind).toBe('people');
  });

  it('keeps every group to the scope of the permission', async () => {
    const everything = await search(wide, WORD);
    expect(kinds(everything)).toEqual(['candidates', 'documents', 'expenses', 'travel']);
    expect(kinds(await search(wide, 'sameer patil'))).toEqual(
      expect.arrayContaining(['corrections', 'leave', 'people']),
    );
    for (const q of [WORD, 'sameer patil']) expect(await search(elsewhere, q), q).toEqual([]);
  });

  it('shows a sensitive document only to those who may open it', async () => {
    expect(titles(await search(wide, WORD), 'documents')).toEqual([`${WORD} welcome note`]);
  });

  it('keeps a sensitive help case to the group that owns its category', async () => {
    const found = await search(desk, WORD);
    expect(kinds(found)).toEqual(['helpdesk']);
    expect(titles(found, 'helpdesk')).toHaveLength(1);
    expect(titles(found, 'helpdesk')[0]).toContain('payslip question');
  });

  it('never matches identifiers, bank details, pay, a phone or a personal e-mail', async () => {
    const counts = await one<{ pan: number; bank: number; pay: number }>(
      `select (select count(*)::int from person_identifiers where person_id = $1) as pan,
              (select count(*)::int from person_bank_accounts where person_id = $1) as bank,
              (select count(*)::int from pay_assignments p
                 join employments e on e.id = p.employment_id where e.person_id = $1) as pay`,
      [sameerPerson],
    );
    // The values are there to be missed.
    expect(counts.pan).toBeGreaterThan(0);
    expect(counts.bank).toBeGreaterThan(0);
    expect(counts.pay).toBeGreaterThan(0);
    const forbidden = [
      PAN,
      PAN.toLowerCase(),
      ACCOUNT,
      ACCOUNT.slice(-6),
      ANNUAL_PAISE,
      '1234567',
      '12,34,567',
      PHONE,
      PHONE.slice(-10),
      PERSONAL_EMAIL,
    ];
    for (const actor of [hr, sameer, farhan]) {
      for (const q of forbidden) expect(await search(actor, q), q).toEqual([]);
    }
  });

  /** Statements sent to the database while `work` runs. */
  async function statements(work: () => Promise<unknown>): Promise<number> {
    const original = pg.Client.prototype.query;
    let count = 0;
    pg.Client.prototype.query = function counted(this: pg.Client, ...args: unknown[]) {
      count += 1;
      return (original as (...a: unknown[]) => unknown).apply(this, args);
    } as typeof original;
    try {
      await work();
    } finally {
      pg.Client.prototype.query = original;
    }
    return count;
  }

  it('takes a fixed number of statements, however much is found', async () => {
    const bare = await statements(() => as(hr, async () => undefined));
    expect(bare).toBeGreaterThan(0);
    // Too short to search: nothing is read.
    expect(await statements(() => search(hr, 'q'))).toBe(bare);
    const nothing = await statements(() => search(hr, 'zzqqxxnothing'));
    const much = await statements(() => search(hr, 'demo'));
    expect(much).toBe(nothing);
    expect(await statements(() => search(hr, WORD))).toBe(nothing);
    // Nine groups' own queries and what they need first; see the constant below.
    expect(nothing - bare).toBe(STATEMENTS_FOR_HR);
  });

  it('answers the same through the router, and refuses a candidate', async () => {
    const context = (session: SessionUser): Context => ({
      pingDb: () => t.client.ping(),
      getDb: () => t.client.db,
      getSessionUser: async () => session,
      request: { requestId: 'test-request', ipAddress: '10.1.1.1' },
    });
    const caller = (userId: string, userType: SessionUser['userType']) =>
      createCaller(context({ userId, orgId: t.orgId, userType, twoFactorEnabled: true }));
    const found = await caller(t.userId('hradmin'), 'staff').search.query({ q: WORD });
    expect(found.map((g) => g.kind)).toContain('documents');
    const candidate = await createCandidate(t);
    await expect(caller(candidate.id, 'candidate').search.query({ q: WORD })).rejects.toSatisfy(
      (error) => error instanceof TRPCError && error.code === 'FORBIDDEN',
    );
  });
});

/**
 * What `globalSearch` adds to an empty transaction for HR, who sees the whole company: one query
 * for each of people, candidates, documents, leave, corrections, claims, trips and help cases (8),
 * today's date for people (1), the document types (1), and the engine's inbox (4: today, the
 * delegations, its requests and the assignments). Somebody with a team or own-records scope takes a
 * few more, to work out who they are.
 */
const STATEMENTS_FOR_HR = 14;
