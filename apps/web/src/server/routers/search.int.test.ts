import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TRPCError } from '@trpc/server';
import { eq, sql } from '@solarhr/db/orm';
import { orgs } from '@solarhr/db';
import { hasPermission, loadActor, withScope, type Actor, type ScopedSession } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  nextTestPhone,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { registerAttendanceApprovals, requestRegularisation } from '@solarhr/module-attendance';
import { proposePayAssignment } from '@solarhr/module-compensation';
import { createClaim } from '@solarhr/module-expenses';
import { raiseCase, raiseMatter } from '@solarhr/module-helpdesk';
import { addLogin, seatMember } from '@solarhr/module-helpdesk/testing';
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
import {
  createCandidate,
  createStaffWithRole,
  openingOnOwnSeat,
} from '@solarhr/module-recruitment/testing';
import { seedTravel } from '@solarhr/module-travel/seed';
import { matchWaiting } from '../../components/search/search-state';
import {
  authedProcedure,
  createCallerFactory,
  router,
  type Context,
  type SessionUser,
} from '../trpc';
import { appRouter } from './_app';
import { globalSearch, type SearchGroup, type SearchGroupKind } from './search';

/*
 * Global search (UI-07). Every group is asked by people who may see its records and by people who may
 * not: no permission, the wrong scope, another team's, somebody else's. Pay, identifiers, bank
 * details, phones, personal e-mail and free text are never matched, even by HR, and a confidential
 * matter is never found. The demo staff are invented; Sameer is an employee who reports to Farhan,
 * Neha is in another team, Kavita is HR. Every record made for the search carries an invented word.
 */

const createCaller = createCallerFactory(appRouter);
const gate = await databaseTestGate();
const NOW = ist('2026-11-06', '10:00');

const WORD = 'quillfeather';
/** The word of the records of somebody outside Farhan's team. */
const OTHER = 'wintergreen';
const APPLICANT_EMAIL = 'applicant.search@example.test';
const HIDDEN_ROLE = 'Wintergreen Hidden Role';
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
  /** Reads applications of one department only. */
  let oneDepartment: Actor;
  let sameerPerson: string;
  let candidatePhone: string;
  let openingTitle: string;
  let matterReference: string;
  let committeeMember: Actor;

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

  const seatOf = (personId: string) =>
    one<{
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
      [personId],
    );

  /** Leave, a correction, a handed-in claim and a handed-in trip of one person. */
  async function records(actor: Actor, personId: string, word: string, code: string) {
    const earned = await one<{ id: string }>(
      `select id from leave_types where org_id = $1 and code = 'EL'`,
      [t.orgId],
    );
    await as(actor, (s) =>
      applyForLeave(s, {
        leaveTypeId: earned.id,
        fromDate: '2026-11-10',
        toDate: '2026-11-11',
        startPortion: 'full',
        endPortion: 'full',
        reason: 'Marmalade tasting out of town',
      }),
    );
    await as(actor, (s) =>
      requestRegularisation(
        s,
        { workDate: '2026-11-05', kind: 'wfh', reason: 'Persimmon: worked from home' },
        { now: NOW },
      ),
    );
    const claim = await as(actor, (s) => createClaim(s, { purpose: `${word} site survey` }));
    await t.client.pool.query(
      `update expense_claims set status = 'submitted', serial = $2 where id = $1`,
      [claim.id, `EXP-${code}-1`],
    );
    const trip = await draftTrip(personId, `${word} plant visit`);
    await t.client.pool.query(
      `update travel_trips set status = 'submitted', serial = $2 where id = $1`,
      [trip, `TRV-${code}-1`],
    );
  }

  async function draftTrip(personId: string, purpose: string): Promise<string> {
    const seat = await seatOf(personId);
    const row = await one<{ id: string }>(
      `insert into travel_trips
         (org_id, person_id, claimant_user_id, legal_entity_id, department_id, purpose)
       values ($1, $2, $3, $4, $5, $6) returning id`,
      [t.orgId, personId, seat.user_id, seat.legal_entity_id, seat.department_id, purpose],
    );
    return row.id;
  }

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

    // Leave, a correction, a claim and a trip: Sameer's (in Farhan's team) and Neha's (not). Each
    // also keeps a draft that only its owner may see.
    await records(sameer, sameerPerson, WORD, 'QF');
    await as(sameer, (s) => createClaim(s, { purpose: `${WORD} draft only` }));
    await draftTrip(sameerPerson, `${WORD} draft visit`);
    const nehaPerson = t.id('person:POS-0012');
    const neha = await addEmployeeLogin(t, { name: 'Neha Demo-Kapoor', personId: nehaPerson });
    await records(neha, nehaPerson, OTHER, 'WG');

    // Documents on Sameer's record: ordinary, sensitive, and one whose type asks for its own
    // permission.
    const seat = await seatOf(sameerPerson);
    for (const [key, title, sensitive, permission] of [
      ['search_note', `${WORD} welcome note`, false, null],
      ['search_secret', `${WORD} sealed note`, true, null],
      ['search_restricted', `${WORD} restricted note`, false, 'people.bank.read'],
    ] as const) {
      const type = await one<{ id: string }>(
        `insert into document_types
           (org_id, key, name, allowed_media_types, max_size_bytes, sensitive, read_permission)
         values ($1, $2, $2, '{application/pdf}', 1000000, $3, $4) returning id`,
        [t.orgId, key, sensitive, permission],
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
        raiseCase(s, { categoryId: row.id, subject, body: 'Invented gooseberry question.' }),
      );
    }

    // A candidate who applied to the published demo opening, and later to one in another department.
    const opening = await one<{ id: string; department_id: string; public_title: string }>(
      `select id, department_id, public_title from job_openings
        where org_id = $1 and slug = 'quality-engineer-ahmedabad-demo'`,
      [t.orgId],
    );
    openingTitle = opening.public_title;
    /** Departments that are neither under nor over the ones given. */
    const apartFrom = (ids: string[]) =>
      one<{ id: string; code: string }>(
        `with recursive up as (
           select id, parent_id from departments where id = any($2::uuid[])
           union
           select d.id, d.parent_id from departments d join up on d.id = up.parent_id
         ), down as (
           select id from departments where id = any($2::uuid[])
           union
           select d.id from departments d join down on d.parent_id = down.id
         )
         select id, code from departments
          where org_id = $1 and id not in (select id from up) and id not in (select id from down)
          order by code limit 1`,
        [t.orgId, ids],
      );
    const away = await apartFrom([seat.department_id, opening.department_id]);
    const other = await apartFrom([seat.department_id, opening.department_id, away.id]);
    const hiddenSlug = await openingOnOwnSeat(
      t.client.pool,
      t.orgId,
      'quality-engineer-ahmedabad-demo',
      'search',
    );
    const hidden = await one<{ id: string }>(
      `update job_openings set department_id = $3, public_title = $4
        where org_id = $1 and slug = $2 returning id`,
      [t.orgId, hiddenSlug, other.id, HIDDEN_ROLE],
    );
    candidatePhone = await nextTestPhone(t.client.pool);
    for (const openingId of [opening.id, hidden.id]) {
      await as(hr, (s) =>
        enterApplication(s, {
          openingId,
          fullName: 'Quillfeather Demo-Applicant',
          phone: candidatePhone,
          email: APPLICANT_EMAIL,
          sourceKey: 'walk_in',
          consentMethod: 'paper',
          consentConfirmed: true,
        }),
      );
    }

    // A grievance, raised by Sameer to a committee of two.
    const chair = await addLogin(t, { name: 'Chair Demo-Committee', roleKey: 'employee' });
    committeeMember = await addLogin(t, { name: 'Member Demo-Committee', roleKey: 'employee' });
    const by = { proposedBy: (await t.actor('admin')).userId!, decidedBy: hr.userId! };
    await seatMember(t, { kind: 'grievance', userId: chair.userId!, role: 'presiding', ...by });
    await seatMember(t, {
      kind: 'grievance',
      userId: committeeMember.userId!,
      role: 'member',
      ...by,
    });
    const matter = await as(sameer, (s) =>
      raiseMatter(s, {
        kind: 'grievance',
        words: 'Tamarind complaint, written in my own words.',
        respondents: [],
        named: [],
        aboutManager: false,
      }),
    );
    matterReference = matter.reference;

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
    wide = await login('search_wide', reads);
    elsewhere = await login('search_elsewhere', reads, away.code);
    const home = await one<{ code: string }>(`select code from departments where id = $1`, [
      opening.department_id,
    ]);
    oneDepartment = await login('search_opening', ['recruitment.application.read'], home.code);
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
      `${WORD} restricted note`,
      `${WORD} sealed note`,
      `${WORD} welcome note`,
    ]);
    // A draft stays with its owner.
    expect(titles(found, 'expenses')).toEqual([`EXP-QF-1 · ${WORD} site survey`]);
    expect(titles(found, 'travel')).toEqual([`TRV-QF-1 · ${WORD} plant visit`]);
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
    // What a result was matched on goes with it, the e-mail included: typing more of the address
    // keeps the result listed while the answer is on its way.
    const [byMail] = await search(hr, facts.work_email!);
    expect(byMail!.items[0]!.matched).toContain(facts.work_email!.toLowerCase());
  });

  it('gives the owner their own records and no candidate, and the draft too', async () => {
    const found = await search(sameer, WORD);
    expect(titles(found, 'expenses').sort()).toEqual([
      `EXP-QF-1 · ${WORD} site survey`,
      `${WORD} draft only`,
    ]);
    expect(titles(found, 'travel').sort()).toEqual([
      `TRV-QF-1 · ${WORD} plant visit`,
      `${WORD} draft visit`,
    ]);
    expect(kinds(found)).not.toContain('candidates');
    const links = found.flatMap((g) => g.items.map((item) => item.href));
    expect(links.filter((href) => href.startsWith('/staff/expenses/'))).toEqual([]);
  });

  const contextFor = (
    userId: string,
    userType: SessionUser['userType'] = 'staff',
    mfa = true,
  ): Context => ({
    pingDb: () => t.client.ping(),
    getDb: () => t.client.db,
    getSessionUser: async () => ({ userId, orgId: t.orgId, userType, twoFactorEnabled: mfa }),
    request: { requestId: 'test-request', ipAddress: '10.1.1.1' },
  });
  const callerFor = (...who: Parameters<typeof contextFor>) => createCaller(contextFor(...who));

  it('gives a manager their own team’s records and not another team’s', async () => {
    const own = await search(farhan, 'sameer patil');
    expect(kinds(own)).toEqual(
      expect.arrayContaining(['corrections', 'expenses', 'leave', 'people', 'travel']),
    );
    // Neha's records are there to be found: HR finds them by the same words.
    expect(kinds(await search(hr, 'neha kapoor'))).toEqual(
      expect.arrayContaining(['corrections', 'expenses', 'leave', 'people', 'travel']),
    );
    expect(kinds(await search(hr, OTHER))).toEqual(['expenses', 'travel']);
    for (const q of ['neha kapoor', OTHER]) expect(await search(farhan, q), q).toEqual([]);
  });

  it('matches the manager’s own inbox, which the palette reads for the approvals', async () => {
    const inbox = await callerFor(farhan.userId!).approvals.inbox.list({ limit: 200 });
    const waiting = matchWaiting(inbox, ['leave']);
    expect(waiting.length).toBeGreaterThan(0);
    expect(waiting[0]!.title).toMatch(/^Leave, /);
    const none = await callerFor(sameer.userId!).approvals.inbox.list({ limit: 200 });
    expect(matchWaiting(none, ['leave'])).toEqual([]);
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
    expect(titles(everything, 'travel')).toEqual([`TRV-QF-1 · ${WORD} plant visit`]);
    expect(kinds(await search(wide, 'sameer patil'))).toEqual(
      expect.arrayContaining(['corrections', 'leave', 'people']),
    );
    for (const q of [WORD, 'sameer patil']) expect(await search(elsewhere, q), q).toEqual([]);
  });

  it('shows a sensitive or restricted document only to those who may open it', async () => {
    expect(titles(await search(wide, WORD), 'documents')).toEqual([`${WORD} welcome note`]);
    const bank = await login('search_bank', [
      'people.profile.read',
      'documents.document.read',
      'people.bank.read',
    ]);
    expect(titles(await search(bank, WORD), 'documents').sort()).toEqual([
      `${WORD} restricted note`,
      `${WORD} welcome note`,
    ]);
  });

  it('shows no document to somebody who may not open the full record it is on', async () => {
    const basic = await login('search_basic', [
      'people.profile.basic.read',
      'documents.document.read',
    ]);
    const bare = await login('search_documents', ['documents.document.read']);
    for (const actor of [basic, bare]) expect(await search(actor, WORD)).toEqual([]);
  });

  it('keeps documents to the people whose full record may be read, however wide the rest', async () => {
    // Documents of the whole company, but only one's own full record (and this login has none).
    const narrow = await login('search_narrow_records', [
      'people.profile.read',
      'documents.document.read',
    ]);
    await t.client.pool.query(
      `update role_permissions set scope_limit = 'self'
        where permission = 'people.profile.read'
          and role_id = (select id from roles where org_id = $1 and key = 'search_narrow_records')`,
      [t.orgId],
    );
    const actor = await loadActor(t.client.db, { orgId: t.orgId, userId: narrow.userId! });
    // Both permissions are held: only the reach of the second one keeps the documents out.
    expect(hasPermission(actor, 'people.profile.read')).toBe(true);
    expect(hasPermission(actor, 'documents.document.read')).toBe(true);
    expect(await search(actor, WORD)).toEqual([]);
  });

  it('never matches a candidate’s phone or e-mail', async () => {
    for (const actor of [hr, wide, farhan]) {
      for (const q of [
        candidatePhone,
        candidatePhone.slice(-10),
        APPLICANT_EMAIL,
        'applicant.search',
      ]) {
        expect(await search(actor, q), q).toEqual([]);
      }
    }
  });

  it('gives a candidate’s context only from applications the reader may see', async () => {
    const context = async (actor: Actor) =>
      (await search(actor, WORD)).find((g) => g.kind === 'candidates')!.items;
    const all = await context(hr);
    // One person with two applications: the later one is what somebody who may see both is shown.
    expect(all).toHaveLength(1);
    expect(all[0]!.details[0]).toBe(HIDDEN_ROLE);
    const some = await context(oneDepartment);
    expect(some).toHaveLength(1);
    expect(some[0]!.details[0]).toBe(openingTitle);
    expect(JSON.stringify(some)).not.toContain(HIDDEN_ROLE);
  });

  it('never searches a reason or a message', async () => {
    const stored = await one<{ leave: number; corrections: number; messages: number }>(
      `select (select count(*)::int from leave_requests where reason like 'Marmalade%') as leave,
              (select count(*)::int from attendance_regularisations
                where reason like 'Persimmon%') as corrections,
              (select count(*)::int from helpdesk_messages
                where body like '%gooseberry%') as messages`,
    );
    // Each kind is there to be missed: two people's leave and corrections, two help cases.
    expect(stored.leave).toBe(2);
    expect(stored.corrections).toBe(2);
    expect(stored.messages).toBe(2);
    for (const actor of [hr, sameer, farhan, desk]) {
      for (const q of ['marmalade', 'persimmon', 'gooseberry']) {
        expect(await search(actor, q), q).toEqual([]);
      }
    }
  });

  it('never finds a confidential matter, even for those who may read it', async () => {
    for (const actor of [sameer, committeeMember, hr, farhan]) {
      for (const q of ['tamarind', matterReference, 'tamarind complaint']) {
        expect(await search(actor, q), q).toEqual([]);
      }
    }
  });

  it('gives an external committee member nothing', async () => {
    const external = await addLogin(t, {
      name: 'Outside Demo-Member',
      roleKey: 'external_member',
    });
    for (const q of [WORD, OTHER, 'sameer', 'tamarind', 'demo']) {
      expect(await search(external, q), q).toEqual([]);
    }
  });

  it('gives payroll and a director what their own screens show', async () => {
    const payroll = await t.actor('payroll');
    const paid = await search(payroll, WORD);
    // No sensitive document, no candidate, and only the help case outside the sensitive category.
    expect(kinds(paid)).toEqual(['documents', 'expenses', 'helpdesk', 'travel']);
    expect(titles(paid, 'documents').sort()).toEqual([
      `${WORD} restricted note`,
      `${WORD} welcome note`,
    ]);
    expect(titles(paid, 'helpdesk')).toHaveLength(1);
    expect(kinds(await search(payroll, 'sameer patil'))).toEqual([
      'expenses',
      'helpdesk',
      'leave',
      'people',
      'travel',
    ]);
    // A director sees job facts, not full records: no document, and nobody else's help case.
    const director = await t.actor('director');
    expect(kinds(await search(director, WORD))).toEqual(['expenses', 'travel']);
    expect(kinds(await search(director, 'sameer patil'))).toEqual([
      'corrections',
      'expenses',
      'leave',
      'people',
      'travel',
    ]);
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
  async function statements(work: () => Promise<unknown>): Promise<string[]> {
    const original = pg.Client.prototype.query;
    const sent: string[] = [];
    pg.Client.prototype.query = function counted(this: pg.Client, ...args: unknown[]) {
      const first = args[0] as string | { text?: string };
      sent.push(typeof first === 'string' ? first : (first.text ?? ''));
      return (original as (...a: unknown[]) => unknown).apply(this, args);
    } as typeof original;
    try {
      await work();
    } finally {
      pg.Client.prototype.query = original;
    }
    return sent;
  }

  /**
   * What the search's transaction sends, run as the app runs it (through the procedure), without the
   * statements every transaction opens and closes with.
   */
  async function inTransaction(userId: string, q: string): Promise<string[]> {
    const sent = await statements(() => callerFor(userId).search.query({ q }));
    const opened = sent.findIndex((text) => text.startsWith('set local role'));
    expect(opened).toBeGreaterThanOrEqual(0);
    return sent.slice(opened + 1, sent.lastIndexOf('commit'));
  }

  it('takes a fixed number of statements, however much is found or waiting', async () => {
    const hrUser = t.userId('hradmin');
    // No word of two characters: nothing is read.
    for (const q of ['q', 'a e']) {
      expect(await inTransaction(hrUser, q), q).toEqual(['set transaction read only']);
    }
    const nothing = await inTransaction(hrUser, 'zzqqxxnothing');
    expect(nothing[0]).toBe('set transaction read only');
    expect(nothing).toHaveLength(STATEMENTS_FOR_HR);
    for (const q of ['demo', WORD]) {
      expect(await inTransaction(hrUser, q), q).toHaveLength(STATEMENTS_FOR_HR);
    }
    expect(await inTransaction(sameer.userId!, 'demo')).toHaveLength(STATEMENTS_FOR_EMPLOYEE);
    // Farhan has approvals waiting: the search does not read them, whatever their number.
    const sent = await inTransaction(farhan.userId!, 'demo');
    expect(sent).toHaveLength((await inTransaction(farhan.userId!, 'zzqqxxnothing')).length);
    expect(sent.filter((text) => text.includes('approval_'))).toEqual([]);
  });

  it('refuses a write from a procedure that says it writes nothing', async () => {
    // The same harmless write twice: by a procedure that declares it writes nothing, and by one
    // that does not.
    const touch = (s: ScopedSession) =>
      s.tx.execute(sql`update people set full_name = full_name where id = ${sameerPerson}`);
    const probe = createCallerFactory(
      router({
        declared: authedProcedure
          .meta({ writesNothing: true })
          .mutation(async ({ ctx }) => (await ctx.scope(touch)).rowCount),
        plain: authedProcedure.mutation(async ({ ctx }) => (await ctx.scope(touch)).rowCount),
      }),
    )(contextFor(t.userId('hradmin')));
    expect(await probe.plain()).toBe(1);
    /** The database's own code, wherever in the chain of causes it is. */
    const databaseCode = (error: unknown): string | undefined => {
      for (let at = error; at instanceof Error; at = at.cause) {
        const { code } = at as Error & { code?: unknown };
        if (typeof code === 'string' && /^\d{5}$/.test(code)) return code;
      }
      return undefined;
    };
    // 25006: cannot execute in a read-only transaction.
    await expect(probe.declared()).rejects.toSatisfy((error) => databaseCode(error) === '25006');
  });

  it('answers through the router, and refuses a candidate and a missing second factor', async () => {
    const found = await callerFor(t.userId('hradmin')).search.query({ q: WORD });
    expect(found.map((g) => g.kind)).toContain('documents');
    const code = async (work: Promise<unknown>) =>
      work.then(
        () => 'OK',
        (error: unknown) =>
          error instanceof TRPCError ? `${error.code} ${error.message}` : String(error),
      );
    const candidate = await createCandidate(t);
    expect(await code(callerFor(candidate.id, 'candidate').search.query({ q: WORD }))).toMatch(
      /^FORBIDDEN/,
    );
    await t.client.db.update(orgs).set({ requireStaffMfa: true }).where(eq(orgs.id, t.orgId));
    try {
      expect(
        await code(callerFor(t.userId('hradmin'), 'staff', false).search.query({ q: WORD })),
      ).toBe('FORBIDDEN errors.auth.mfaEnrolmentRequired');
    } finally {
      await t.client.db.update(orgs).set({ requireStaffMfa: false }).where(eq(orgs.id, t.orgId));
    }
  });
});

/**
 * The statements of one search by HR, who sees the whole company: the one that makes the
 * transaction read only (1), one query for each of people, candidates, documents, leave,
 * corrections, claims, trips and help cases (8), today's date for people (1) and the document
 * types (1).
 */
const STATEMENTS_FOR_HR = 11;
/** The same for an employee, who reads their own records only: who they are is looked up too. */
const STATEMENTS_FOR_EMPLOYEE = 15;
