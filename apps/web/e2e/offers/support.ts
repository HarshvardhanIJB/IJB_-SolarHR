import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  approveRequest,
  businessDate,
  findOrgIdBySlug,
  getEnv,
  loadActor,
  withScope,
  type Actor,
} from '@solarhr/core';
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
  addDays,
  runLetterSweep,
  runOfferSweep,
  saveProposal,
  sendOffer,
  submitProposal,
} from '@solarhr/module-offers';
import {
  CANDIDATES,
  MY_PHONES,
  OFFERS_ENV_FILE,
  OFFERS_REQUISITION,
  OFFERS_SEAT,
  OFFERS_SLUG,
  type OffersRunEnv,
} from './env';

/*
 * Database helpers for the offers browser tests (the e2e database only): a clean start, a vacant seat
 * with an opening of this package's own, candidates ready for an offer, offers in each state made
 * through the module's own services, and direct reads for assertions. All people are invented.
 */

let client: ReturnType<typeof createTestClient> | undefined;
const database = () => (client ??= createTestClient(getEnv().DATABASE_URL, { max: 3 }));

export async function query<T extends Record<string, unknown>>(
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  return (await database().pool.query<T>(sql, params)).rows;
}

export async function closeOffersDb(): Promise<void> {
  await client?.close();
  client = undefined;
}

const orgId = () => findOrgIdBySlug(database().db, getEnv().AUTH_ORG_SLUG);

/** Removes everything this package made, the seat included (the last test of the package calls it). */
export async function removeOffersData(): Promise<void> {
  await restoreOffersData();
}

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

/** The organisation's date today (never the UTC date). */
export const orgToday = () => businessDate('Asia/Kolkata');

export function readEnv(): OffersRunEnv {
  return JSON.parse(readFileSync(OFFERS_ENV_FILE, 'utf8')) as OffersRunEnv;
}
export function writeEnv(env: OffersRunEnv): void {
  mkdirSync(dirname(OFFERS_ENV_FILE), { recursive: true });
  writeFileSync(OFFERS_ENV_FILE, JSON.stringify(env));
}

/**
 * Removes what earlier runs of this package made, and only that: its applications (found by its own
 * phone numbers and its own opening), their candidates, its opening and requisition, and the rows of
 * its own tables. Rows of other packages are never touched.
 */
export async function restoreOffersData(): Promise<void> {
  const c = await database().pool.connect();
  try {
    await c.query('begin');
    const apps = `select id from applications where phone = any($1) or opening_id in (select id from job_openings where slug like $2 || '%')`;
    const people = `select id from candidates where phone = any($1)`;
    await c.query(
      `delete from candidate_messages where application_id in (${apps}) or candidate_id in (${people})`,
      [MY_PHONES, OFFERS_SLUG],
    );
    await c.query(`delete from applications where id in (${apps})`, [MY_PHONES, OFFERS_SLUG]);
    await c.query(`delete from candidate_notes where candidate_id in (${people})`, [MY_PHONES]);
    await c.query(`delete from candidate_tag_links where candidate_id in (${people})`, [MY_PHONES]);
    await c.query(
      `delete from candidate_duplicates where candidate_a_id in (${people}) or candidate_b_id in (${people})`,
      [MY_PHONES],
    );
    await c.query(`delete from candidates where phone = any($1)`, [MY_PHONES]);
    // The opening and the copies made for each candidate's own seat (their names start alike).
    await c.query(`delete from job_openings where slug like $1 || '%'`, [OFFERS_SLUG]);
    await c.query(`delete from requisitions where number like $1 || '%'`, [OFFERS_REQUISITION]);
    await c.query(
      `delete from position_versions where position_id in (select id from positions where code like $1 || '%')`,
      [OFFERS_SEAT],
    );
    await c.query(`delete from positions where code like $1 || '%'`, [OFFERS_SEAT]);
    await c.query(`delete from notifications where event_key like 'offers.%'`);
    await c.query(
      `update offer_settings set validity_days = 7, reminder_days = '{3,1}' where org_id = (select id from orgs limit 1)`,
    );
    await c.query('commit');
  } catch (error) {
    await c.query('rollback');
    throw error;
  } finally {
    c.release();
  }
}

const pdf = () =>
  Buffer.concat([Buffer.from('%PDF-1.4\n% invented resume for tests\n'), Buffer.alloc(64, 32)]);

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

/** The candidate account and its own application on the opening, made as the careers page would. */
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
  const slug = await openingOnOwnSeat(database().pool, await orgId(), OFFERS_SLUG, key);
  const made = await applyAs(person.name, person.phone, slug);
  const hr = await actorByEmail('hradmin@demo.solarhr.test');
  await query(
    `insert into hiring_decisions (org_id, application_id, candidate_id, department_id, legal_entity_id,
                                   decision, rationale, status, proposed_by, decided_at)
     select a.org_id, a.id, p.candidate_id, a.department_id, a.legal_entity_id,
            'hire', 'Invented rationale for the offers tests.', 'approved', $2, now()
       from applications a join application_pipeline p on p.application_id = a.id
      where a.id = $1`,
    [made.applicationId, hr.userId],
  );
  await as(hr, (s) =>
    moveApplication(s, { applicationId: made.applicationId, toKind: 'offer' }, { via: 'service' }),
  );
  return made;
}

/**
 * An opening of this package's own on a vacant seat, with a budget that sits inside the grade band
 * (so a proposal can be inside both, over the budget only, or outside the band as the tests need).
 * Returns the amounts the tests use, worked out from the band in force on the joining date.
 */
export async function createOffersOpening(
  joiningDate: string,
): Promise<Omit<OffersRunEnv, 'applications' | 'offers' | 'joiningDate' | 'validUntil'>> {
  const id = await orgId();
  const hr = await actorByEmail('hradmin@demo.solarhr.test');
  // A seat of this package's own (code `POS-OFR-E2E`, grade L8, in the Quality department), so the title,
  // the grade, the band and the structure the screens show are the same alone and in the whole suite.
  // L8 is a grade no other package's test changes the structure of. The seat is removed again when the
  // package's last test ends (and at the next setup, if a run was cut short).
  await query(
    `insert into positions (org_id, code) values ($1, $2) on conflict (org_id, code) do nothing`,
    [id, OFFERS_SEAT],
  );
  await query(
    `insert into position_versions (org_id, position_id, effective_from, status, title, department_id, grade_id, legal_entity_id)
     select $1, p.id, '2024-04-01', 'active', 'Commissioning Engineer', d.id, g.id,
            (select v.legal_entity_id from position_versions v where v.department_id = d.id and v.legal_entity_id is not null limit 1)
       from positions p, departments d, grades g
      where p.org_id = $1 and p.code = $2 and d.org_id = $1 and d.name = 'Quality' and g.org_id = $1 and g.code = 'L8'
        and not exists (select 1 from position_versions x where x.position_id = p.id)`,
    [id, OFFERS_SEAT],
  );
  const seat = (
    await query<{ id: string; code: string; title: string; grade: string }>(
      `select p.id, p.code, v.title, g.code as grade from positions p
         join position_versions v on v.position_id = p.id and v.effective_to is null
         join grades g on g.id = v.grade_id
        where p.org_id = $1 and p.code = $2`,
      [id, OFFERS_SEAT],
    )
  )[0];
  if (!seat) throw new Error('No vacant seat for the offers opening');
  const band = await as(hr, (s) => salaryBandFor(s, seat.grade, joiningDate));
  if (!band) throw new Error(`Grade ${seat.grade} has no band`);
  const width = band.maxPaise - band.minPaise;
  const at = (tenths: bigint) => ((band.minPaise + (width * tenths) / 10n) / 100n) * 100n;
  const budgetMin = at(2n);
  const budgetMax = at(6n);
  const requisition = await as(hr, (s) =>
    createRequisition(s, {
      positionId: seat.id,
      reason: 'new_seat',
      budgetMinPaise: budgetMin.toString(),
      budgetMaxPaise: budgetMax.toString(),
      targetJoinDate: joiningDate,
      justification: 'A seat of its own for the offers tests (invented).',
    } as never),
  );
  await query(
    `update requisitions set state = 'approved', number = $2, decided_at = now() where id = $1`,
    [requisition.id, OFFERS_REQUISITION],
  );
  const opening = await as(hr, (s) =>
    createOpening(s, { requisitionId: requisition.id, jd: { source: 'none' } }),
  );
  await query(
    `update job_openings
        set slug = $2, status = 'published', published_at = now(), closes_on = '2031-12-31',
            public_title = 'Commissioning Engineer', location_label = 'Ahmedabad Branch',
            department_id = (select id from departments where org_id = job_openings.org_id and name = 'Quality'),
            summary = 'An invented opening for the offers tests.',
            jd_summary = 'An invented opening for the offers tests.'
      where id = $1`,
    [opening.id, OFFERS_SLUG],
  );
  return {
    goodPay: at(4n).toString(),
    overBudgetPay: at(8n).toString(),
    overBandPay: (((band.maxPaise + width / 5n) / 100n) * 100n).toString(),
    lowPay: '6000000',
    seatTitle: seat.title,
    gradeCode: seat.grade,
  };
}

/** The dates of a run: joining thirty days ahead, valid for two weeks (the organisation's today, never the UTC date). */
export function runDates() {
  const today = orgToday();
  return { joiningDate: addDays(today, 30), validUntil: addDays(today, 14) };
}

/** The place of work every service-made proposal names (the first active location, by code). */
let placeId: string | undefined;
async function firstLocation(): Promise<string> {
  placeId ??= (
    await query<{ id: string }>(
      `select id from locations where active order by code limit 1` /* AMD-BR, Gujarat: provident fund and professional tax both apply */,
    )
  )[0]!.id;
  return placeId;
}

const proposal = async (env: Pick<OffersRunEnv, 'joiningDate' | 'validUntil'>, pay: string) => ({
  annualPay: pay,
  joiningDate: env.joiningDate,
  validUntil: env.validUntil,
  locationId: await firstLocation(),
});

/** Builds and submits an offer as the HR login; returns the offer id and the approval request. */
export async function submitOfferAs(
  hr: Actor,
  applicationId: string,
  env: Pick<OffersRunEnv, 'joiningDate' | 'validUntil'>,
  pay: string,
): Promise<{ offerId: string; approvalRequestId: string }> {
  const input = await proposal(env, pay);
  await as(hr, (s) => saveProposal(s, applicationId, input));
  return as(hr, (s) => submitProposal(s, applicationId));
}

export async function saveDraftAs(
  hr: Actor,
  applicationId: string,
  env: Pick<OffersRunEnv, 'joiningDate' | 'validUntil'>,
  pay: string,
): Promise<string> {
  const input = await proposal(env, pay);
  return (await as(hr, (s) => saveProposal(s, applicationId, input))).offerId;
}

export const approveAs = (approver: Actor, requestId: string) =>
  as(approver, (s) => approveRequest(s, requestId));

/** What the worker does: makes the PDF of every approved version (a real browser, the real storage). */
export async function makeLetters(): Promise<void> {
  const renderer = createChromiumPdfRenderer();
  try {
    const result = await runLetterSweep(database().db, { renderer });
    if (result.failed > 0) throw new Error('A letter could not be made');
  } finally {
    await renderer.close();
  }
}

export const sendAs = (hr: Actor, offerId: string) => as(hr, (s) => sendOffer(s, offerId));

/** One run of the worker's expiry and reminder job at a given instant. */
export const sweepAt = (now: Date) => runOfferSweep(database().db, { now });

export async function database_(): Promise<ReturnType<typeof createTestClient>> {
  return database();
}
