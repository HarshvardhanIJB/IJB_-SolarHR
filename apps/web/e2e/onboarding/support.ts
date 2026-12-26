import { randomBytes, randomUUID } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  approveRequest,
  businessDate,
  findOrgIdBySlug,
  getEnv,
  getFieldCipher,
  loadActor,
  withScope,
  type Actor,
} from '@solarhr/core';
import { getObjectStore } from '@solarhr/core/storage';
import { storeDocument } from '@solarhr/core/documents';
import { createChromiumPdfRenderer } from '@solarhr/core/pdf';
import { createTestClient } from '@solarhr/db/testing';
import {
  APPLICATION_CONSENT,
  RESUME_OWNER_TYPE,
  createOpening,
  createRequisition,
  moveApplication,
  submitApplication,
  type SubmitApplicationInput,
} from '@solarhr/module-recruitment';
import { openingOnOwnSeat } from '@solarhr/module-recruitment/testing';
import { salaryBandFor } from '@solarhr/module-compensation';
import {
  BREAKDOWN_PURPOSE,
  acceptOffer,
  addDays,
  runLetterSweep,
  saveProposal,
  sendOffer,
  submitProposal,
} from '@solarhr/module-offers';
import { runFormSweep } from '@solarhr/module-onboarding';
import {
  CANDIDATES,
  MY_PHONES,
  ONB_ENV_FILE,
  ONB_REQUISITION,
  ONB_SEAT,
  ONB_SLUG,
  type OnboardingRunEnv,
} from './env';

/*
 * Database helpers for the onboarding browser tests (the e2e database only): a clean start, a seat and
 * an opening of this package's own, candidates with accepted offers made through the modules' own
 * services (the case opens by the hook, as in real life), and direct reads for assertions. All people are
 * invented. Setup and cleanup change only what this package created.
 */

let client: ReturnType<typeof createTestClient> | undefined;
const database = () => (client ??= createTestClient(getEnv().DATABASE_URL, { max: 3 }));

export async function query<T extends Record<string, unknown>>(
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  return (await database().pool.query<T>(sql, params)).rows as T[];
}
export async function closeOnboardingDb(): Promise<void> {
  await client?.close();
  client = undefined;
}
const orgId = () => findOrgIdBySlug(database().db, getEnv().AUTH_ORG_SLUG);

export const actorById = async (userId: string): Promise<Actor> =>
  loadActor(database().db, { orgId: await orgId(), userId });
export const actorByEmail = async (email: string): Promise<Actor> => {
  const rows = await query<{ id: string }>(
    `select id from users where org_id = $1 and email = $2`,
    [await orgId(), email],
  );
  return actorById(rows[0]!.id);
};
export const as = async <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
  withScope(database().db, actor, work);
export const orgToday = () => businessDate('Asia/Kolkata');
export const runDates = () => ({
  joiningDate: addDays(orgToday(), 30),
  validUntil: addDays(orgToday(), 14),
});

export function readEnv(): OnboardingRunEnv {
  return JSON.parse(readFileSync(ONB_ENV_FILE, 'utf8')) as OnboardingRunEnv;
}
export function writeEnv(env: OnboardingRunEnv): void {
  mkdirSync(dirname(ONB_ENV_FILE), { recursive: true });
  writeFileSync(ONB_ENV_FILE, JSON.stringify(env));
}

const PERSON_TABLES = [
  'person_details',
  'person_addresses',
  'family_members',
  'person_nominees',
  'emergency_contacts',
  'education_records',
  'prior_experiences',
  'person_identifiers',
  'person_bank_accounts',
  'person_identity_documents',
  'person_pf_history',
  'person_nomination_members',
  'person_references',
  'person_declarations',
  'person_pre_joining',
];

/**
 * Removes what earlier runs of this package made, and only that: its applications (found by its own phone
 * numbers and its own opening) with their cases, the person records those cases made, its candidates, its
 * opening, requisition and seat. Approval requests of the identity and bank changes it made are closed (the
 * approval trail is never deleted) so they leave every inbox. Rows of other packages are never touched.
 */
export async function restoreOnboardingData(): Promise<void> {
  const c = await database().pool.connect();
  try {
    await c.query('begin');
    const apps = `select id from applications where phone = any($1) or opening_id in (select id from job_openings where slug like $2 || '%')`;
    const cases = `select id from onboarding_cases where application_id in (${apps})`;
    const persons = `select person_id from onboarding_cases where application_id in (${apps})`;
    const rows = (table: string) => `select id from ${table} where person_id in (${persons})`;
    // The approvals of changes to this package's people stay as history, closed.
    for (const [type, table] of [
      ['people.identifier_change', 'person_identifiers'],
      ['people.bank_change', 'person_bank_accounts'],
    ] as const) {
      const requests = `select id from approval_requests where entity_type = '${type}' and entity_id in (${rows(table)})`;
      await c.query(
        `update approval_request_steps set status = 'cancelled' where request_id in (${requests}) and status in ('active','waiting')`,
        [MY_PHONES, ONB_SLUG],
      );
      await c.query(
        `update approval_assignments set status = 'superseded' where request_id in (${requests}) and status = 'pending'`,
        [MY_PHONES, ONB_SLUG],
      );
      await c.query(
        `update approval_requests set status = 'withdrawn' where id in (${requests}) and status in ('pending','sent_back')`,
        [MY_PHONES, ONB_SLUG],
      );
    }
    const personIds = (
      await c.query<{ person_id: string }>(persons, [MY_PHONES, ONB_SLUG])
    ).rows.map((r) => r.person_id);
    await c.query(`delete from onboarding_forms where case_id in (${cases})`, [
      MY_PHONES,
      ONB_SLUG,
    ]);
    await c.query(`delete from onboarding_cases where id in (${cases})`, [MY_PHONES, ONB_SLUG]);
    if (personIds.length > 0) {
      for (const table of PERSON_TABLES) {
        await c.query(`delete from ${table} where person_id = any($1)`, [personIds]);
      }
      await c.query(`delete from people where id = any($1)`, [personIds]);
    }
    const candidates = `select id from candidates where phone = any($1)`;
    await c.query(
      `delete from candidate_messages where application_id in (${apps}) or candidate_id in (${candidates})`,
      [MY_PHONES, ONB_SLUG],
    );
    await c.query(`delete from applications where id in (${apps})`, [MY_PHONES, ONB_SLUG]);
    await c.query(`delete from candidate_notes where candidate_id in (${candidates})`, [MY_PHONES]);
    await c.query(`delete from candidate_tag_links where candidate_id in (${candidates})`, [
      MY_PHONES,
    ]);
    await c.query(
      `delete from candidate_duplicates where candidate_a_id in (${candidates}) or candidate_b_id in (${candidates})`,
      [MY_PHONES],
    );
    await c.query(`delete from candidates where phone = any($1)`, [MY_PHONES]);
    // The opening and the copies made for each candidate's own seat (their names start alike).
    await c.query(`delete from job_openings where slug like $1 || '%'`, [ONB_SLUG]);
    await c.query(`delete from requisitions where number like $1 || '%'`, [ONB_REQUISITION]);
    await c.query(
      `delete from position_versions where position_id in (select id from positions where code like $1 || '%')`,
      [ONB_SEAT],
    );
    await c.query(`delete from positions where code like $1 || '%'`, [ONB_SEAT]);
    await c.query(`delete from notifications where event_key like 'onboarding.%'`);
    await c.query(
      `update onboarding_settings set to_follow_days = 30, due_days_before_joining = 3, reminder_days = '{7,3,1}', fy_start_month = 4, minor_age_years = 18 where org_id = (select id from orgs limit 1)`,
    );
    // Items an earlier run added to the checklist are removed again; the seeded ones stay.
    await c.query(`delete from onboarding_checklist_items where key like 'e2e_%'`);
    await c.query('commit');
  } catch (error) {
    await c.query('rollback');
    throw error;
  } finally {
    c.release();
  }
}

/** Sets the first month of the financial year (data in the onboarding settings). */
export const setFinancialYearStart = (month: number) =>
  query(`update onboarding_settings set fy_start_month = $1`, [month]);

const pdf = () =>
  Buffer.concat([Buffer.from('%PDF-1.4\n% invented document for tests\n'), Buffer.alloc(64, 32)]);

/** A candidate login (verified phone), as phone sign-in makes it. */
export async function createCandidateAccount(name: string, phone: string): Promise<string> {
  const id = await orgId();
  const { rows } = await database().pool.query<{ id: string }>(
    `insert into users (org_id, name, email, email_verified, phone_number, phone_number_verified, user_type)
     values ($1, $2, $3, false, $4, true, 'candidate')
     on conflict (phone_number) do update set name = excluded.name, status = 'active' returning id`,
    [id, name, `cand-${randomUUID()}@candidates.demo.solarhr.test`, `+91${phone}`],
  );
  const userId = rows[0]!.id;
  await database().pool.query(
    `insert into role_assignments (org_id, user_id, role_id, scope_type, effective_from)
     select $1, $2, r.id, 'self', '2024-04-01' from roles r where r.org_id = $1 and r.key = 'candidate'
      and not exists (select 1 from role_assignments x where x.user_id = $2)`,
    [id, userId],
  );
  return userId;
}

async function applyAs(
  name: string,
  phone: string,
  slug: string,
): Promise<{ applicationId: string; userId: string }> {
  const { db } = database();
  const id = await orgId();
  const userId = await createCandidateAccount(name, phone);
  await database().pool.query(`delete from rate_limits where org_id = $1 and key = $2`, [
    id,
    `careers-apply:user:${userId}`,
  ]);
  const actor = {
    ...(await loadActor(db, { orgId: id, userId })),
    request: {
      ipAddress: `10.${randomBytes(1)[0]}.${randomBytes(1)[0]}.${(randomBytes(1)[0]! % 250) + 1}`,
    },
  };
  const resume = await withScope(db, actor, async (s) => {
    const { document } = await storeDocument(s, {
      typeKey: 'resume',
      ownerEntityType: RESUME_OWNER_TYPE,
      ownerEntityId: userId,
      subjectUserId: userId,
      title: 'Resume',
      fileName: 'resume.pdf',
      mediaType: 'application/pdf',
      bytes: pdf(),
    });
    return document.id;
  });
  const result = await submitApplication(db, actor, {
    slug,
    fullName: name,
    email: `cand-${phone}@example.test`,
    totalExperienceYears: 5,
    currentLocation: 'Ahmedabad',
    noticePeriodDays: 30,
    solarExperience: true,
    solarExperienceYears: 3,
    experienceSummary: 'Commissioning and quality checks on rooftop plants. Invented summary.',
    resumeDocumentId: resume,
    consentAccepted: true,
    consentVersion: APPLICATION_CONSENT.version,
  } as SubmitApplicationInput);
  return { applicationId: result.id, userId };
}

/** A candidate in the offer stage with an approved hire decision, as the earlier packages leave one. */
export async function makeReadyCandidate(
  key: string,
): Promise<{ applicationId: string; userId: string }> {
  const person = CANDIDATES[key]!;
  // A seat of their own: an offer with one candidate holds it against the others.
  const slug = await openingOnOwnSeat(database().pool, await orgId(), ONB_SLUG, key);
  const made = await applyAs(person.name, person.phone, slug);
  const hr = await actorByEmail('hradmin@demo.solarhr.test');
  await query(
    `insert into hiring_decisions (org_id, application_id, candidate_id, department_id, legal_entity_id,
                                   decision, rationale, status, proposed_by, decided_at)
     select a.org_id, a.id, p.candidate_id, a.department_id, a.legal_entity_id,
            'hire', 'Invented rationale for the onboarding tests.', 'approved', $2, now()
       from applications a join application_pipeline p on p.application_id = a.id
      where a.id = $1`,
    [made.applicationId, hr.userId],
  );
  await as(hr, (s) =>
    moveApplication(s, { applicationId: made.applicationId, toKind: 'offer' }, { via: 'service' }),
  );
  return made;
}

/** An opening of this package's own on a vacant seat (code `POS-ONB-E2E`, grade L8, in Quality). */
export async function createOnboardingOpening(joiningDate: string): Promise<{ goodPay: string }> {
  const id = await orgId();
  const hr = await actorByEmail('hradmin@demo.solarhr.test');
  await query(
    `insert into positions (org_id, code) values ($1, $2) on conflict (org_id, code) do nothing`,
    [id, ONB_SEAT],
  );
  await query(
    `insert into position_versions (org_id, position_id, effective_from, status, title, department_id, grade_id, legal_entity_id)
     select $1, p.id, '2024-04-01', 'active', 'Commissioning Engineer', d.id, g.id,
            (select v.legal_entity_id from position_versions v where v.department_id = d.id and v.legal_entity_id is not null limit 1)
       from positions p, departments d, grades g
      where p.org_id = $1 and p.code = $2 and d.org_id = $1 and d.name = 'Quality' and g.org_id = $1 and g.code = 'L8'
        and not exists (select 1 from position_versions x where x.position_id = p.id)`,
    [id, ONB_SEAT],
  );
  const seat = (
    await query<{ id: string; grade: string }>(
      `select p.id, g.code as grade from positions p
         join position_versions v on v.position_id = p.id and v.effective_to is null
         join grades g on g.id = v.grade_id where p.org_id = $1 and p.code = $2`,
      [id, ONB_SEAT],
    )
  )[0];
  if (!seat) throw new Error('No vacant seat for the onboarding opening');
  const band = await as(hr, (s) => salaryBandFor(s, seat.grade, joiningDate));
  if (!band) throw new Error(`Grade ${seat.grade} has no band`);
  const width = band.maxPaise - band.minPaise;
  const at = (tenths: bigint) => ((band.minPaise + (width * tenths) / 10n) / 100n) * 100n;
  const requisition = await as(hr, (s) =>
    createRequisition(s, {
      positionId: seat.id,
      reason: 'new_seat',
      budgetMinPaise: at(2n).toString(),
      budgetMaxPaise: at(6n).toString(),
      targetJoinDate: joiningDate,
      justification: 'A seat of its own for the onboarding tests (invented).',
    } as never),
  );
  await query(
    `update requisitions set state = 'approved', number = $2, decided_at = now() where id = $1`,
    [requisition.id, ONB_REQUISITION],
  );
  const opening = await as(hr, (s) =>
    createOpening(s, { requisitionId: requisition.id, jd: { source: 'none' } }),
  );
  await query(
    `update job_openings
        set slug = $2, status = 'published', published_at = now(), closes_on = '2031-12-31',
            public_title = 'Commissioning Engineer', location_label = 'Ahmedabad Branch',
            department_id = (select id from departments where org_id = job_openings.org_id and name = 'Quality'),
            summary = 'An invented opening for the onboarding tests.', jd_summary = 'An invented opening for the onboarding tests.'
      where id = $1`,
    [opening.id, ONB_SLUG],
  );
  return { goodPay: at(4n).toString() };
}

let placeId: string | undefined;
async function firstLocation(): Promise<string> {
  placeId ??= (
    await query<{ id: string }>(`select id from locations where active order by code limit 1`)
  )[0]!.id;
  return placeId;
}

/**
 * Takes one candidate from "ready for an offer" to "offer accepted": the proposal, its approval, the letter,
 * sending it and the candidate's own acceptance, all through the offers services. Opening the case is
 * the onboarding hook's work. With `esi` the stored breakdown carries the engine's ESI line, as for a joiner
 * whose pay falls under the scheme.
 */
export async function acceptedOfferFor(
  key: string,
  env: { joiningDate: string; validUntil: string },
  pay: string,
  hr: Actor,
  approver: Actor,
  options: { esi?: boolean } = {},
): Promise<{ applicationId: string; offerId: string }> {
  const made = await makeReadyCandidate(key);
  const input = {
    annualPay: pay,
    joiningDate: env.joiningDate,
    validUntil: env.validUntil,
    locationId: await firstLocation(),
  };
  await as(hr, (s) => saveProposal(s, made.applicationId, input));
  const submitted = await as(hr, (s) => submitProposal(s, made.applicationId));
  for (let i = 0; i < 6; i++) {
    const [row] = await query<{ status: string }>(
      `select status from approval_requests where id = $1`,
      [submitted.approvalRequestId],
    );
    if (row?.status === 'approved') break;
    await as(approver, (s) => approveRequest(s, submitted.approvalRequestId)).catch(
      () => undefined,
    );
  }
  const renderer = createChromiumPdfRenderer();
  try {
    const swept = await runLetterSweep(database().db, { renderer });
    if (swept.failed > 0) throw new Error('A letter could not be made');
  } finally {
    await renderer.close();
  }
  await as(hr, (s) => sendOffer(s, submitted.offerId));
  if (options.esi) {
    const cipher = getFieldCipher();
    const [row] = await query<{ id: string; enc: string }>(
      `select id, breakdown_enc as enc from offer_versions where offer_id = $1`,
      [submitted.offerId],
    );
    const stored = JSON.parse(
      await cipher.decrypt(row!.enc, { orgId: await orgId(), purpose: BREAKDOWN_PURPOSE }),
    );
    stored.lines.push({
      code: 'esi.employee',
      label: 'payroll.line.esi.employee',
      section: 'statutory',
      effect: 'deduction',
      amount: '15000',
    });
    const enc = await cipher.encrypt(JSON.stringify(stored), {
      orgId: await orgId(),
      purpose: BREAKDOWN_PURPOSE,
    });
    await query(`alter table offer_versions disable trigger offer_versions_guard`);
    await query(`update offer_versions set breakdown_enc = $2 where id = $1`, [row!.id, enc]);
    await query(`alter table offer_versions enable trigger offer_versions_guard`);
  }
  const candidate = await actorById(made.userId);
  await acceptOffer(database().db, candidate, {
    offerId: submitted.offerId,
    method: 'typed',
    typedName: CANDIDATES[key]!.name,
    consentAccepted: true,
  });
  return { applicationId: made.applicationId, offerId: submitted.offerId };
}

export async function caseIdOf(applicationId: string): Promise<string> {
  const rows = await query<{ id: string }>(
    `select id from onboarding_cases where application_id = $1`,
    [applicationId],
  );
  if (!rows[0]) throw new Error('No onboarding case: the accepted-offer hook did not open one');
  return rows[0].id;
}

/** What the worker does: makes the PDF of every queued declaration (a real browser, the real storage). */
export async function makeForms(): Promise<number> {
  const renderer = createChromiumPdfRenderer();
  try {
    const result = await runFormSweep(database().db, { renderer });
    if (result.failed > 0) throw new Error('A form could not be made');
    return result.ready;
  } finally {
    await renderer.close();
  }
}

/** Puts a small file where a requested upload goes (the test's stand-in for the browser's PUT). */
export async function putUpload(intentId: string, bytes: Buffer, mediaType: string): Promise<void> {
  const [intent] = await query<{ storage_key: string }>(
    `select storage_key from document_upload_intents where id = $1`,
    [intentId],
  );
  await getObjectStore().put(intent!.storage_key, bytes, { contentType: mediaType });
}
export const tinyPdf = pdf;

/**
 * A PNG of an invented identity card (no text, no real number): a coloured band, a photo block and a few
 * lines, so a screenshot of the desk shows a recognisable document beside the data. Drawn here with the
 * standard library only.
 */
export function sampleCardPng(): Buffer {
  const w = 340;
  const h = 210;
  const rows: Buffer[] = [];
  for (let y = 0; y < h; y++) {
    const row = Buffer.alloc(1 + w * 3);
    for (let x = 0; x < w; x++) {
      let c = [246, 244, 238];
      if (y < 44) c = [38, 92, 160];
      else if (x >= 18 && x < 98 && y >= 62 && y < 162) c = [176, 190, 205];
      else if (x >= 116 && x < 316 && [70, 96, 122, 148].some((l) => y >= l && y < l + 10))
        c = [64, 64, 70];
      else if (y >= 186 && y < 196 && x >= 18 && x < 200) c = [120, 120, 126];
      row[1 + x * 3] = c[0]!;
      row[2 + x * 3] = c[1]!;
      row[3 + x * 3] = c[2]!;
    }
    rows.push(row);
  }
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head[8] = 8;
  head[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', head),
    chunk('IDAT', deflateSync(Buffer.concat(rows))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
export const tinyPng = () =>
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64',
  );

export async function database_(): Promise<ReturnType<typeof createTestClient>> {
  return database();
}
