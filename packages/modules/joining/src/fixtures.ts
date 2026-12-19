import { randomBytes, randomUUID } from 'node:crypto';
import { approveRequest, loadActor, withScope, type Actor } from '@solarhr/core';
import { storeDocument, type DocumentDeps } from '@solarhr/core/documents';
import type { PdfRenderer } from '@solarhr/core/templates';
import type { Database } from '@solarhr/db';
import {
  APPLICATION_CONSENT,
  RESUME_OWNER_TYPE,
  createOpening,
  createRequisition,
  moveApplication,
  submitApplication,
  type SubmitApplicationInput,
} from '@solarhr/module-recruitment';
import { salaryBandFor } from '@solarhr/module-compensation';
import {
  acceptOffer,
  runLetterSweep,
  saveProposal,
  sendOffer,
  submitProposal,
} from '@solarhr/module-offers';
import { addDays } from './logic';
import { ensureJoinings } from './joinings';
import { trustedSession } from './context';

/*
 * Test and browser-test fixtures: an invented joiner with an accepted offer and a verified onboarding
 * case, made through the other modules' own services (the case and the joining open by their hooks, as
 * in real life) on a seat, a requisition and an opening of this package's own. Only what a fixture
 * creates is ever changed. The one shortcut: the onboarding case is put in its "verified" state
 * directly, because walking every one of its items belongs to the onboarding module's own tests.
 * All people here are invented.
 */

export interface FixtureEnv {
  db: Database;
  pool: { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }> };
  orgId: string;
  /** Makes the offers (an HR executive). */
  hr: Actor;
  /** Approves them (an HR administrator, a different person). */
  approver: Actor;
  renderer: PdfRenderer;
  deps?: DocumentDeps;
  /** Short upper-case text that starts every seat code of this package's fixtures. */
  prefix: string;
}

export interface JoinerOptions {
  name: string;
  /** Ten digits; unique per joiner. */
  phone: string;
  joiningDate: string;
  validUntil: string;
  locationKind?: 'head_office' | 'branch' | 'project_site';
  departmentName?: string;
  gradeCode?: string;
  /** Put the onboarding case in its verified state (default true). */
  verified?: boolean;
  /** A reporting manager's seat: the seat of this login's person becomes the joiner's seat's manager. */
  managerEmail?: string;
}

export interface MadeJoiner {
  key: string;
  seatCode: string;
  slug: string;
  applicationId: string;
  offerId: string;
  candidateUserId: string;
  caseId: string;
  joiningId: string;
  personId: string;
  /** The offered annual pay in paise (for tests that prove it is never shown or stored). */
  pay: string;
}

const rows = async <T extends object>(env: FixtureEnv, sql: string, params: unknown[] = []) =>
  (await env.pool.query(sql, params)).rows as T[];

const asActor = <R>(env: FixtureEnv, actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
  withScope(env.db, actor, work);

async function candidateAccount(env: FixtureEnv, name: string, phone: string): Promise<string> {
  const { rows: made } = (await env.pool.query(
    `insert into users (org_id, name, email, email_verified, phone_number, phone_number_verified, user_type)
     values ($1, $2, $3, false, $4, true, 'candidate')
     on conflict (phone_number) do update set name = excluded.name, status = 'active' returning id`,
    [env.orgId, name, `cand-${randomUUID()}@candidates.demo.solarhr.test`, `+91${phone}`],
  )) as { rows: { id: string }[] };
  await env.pool.query(
    `insert into role_assignments (org_id, user_id, role_id, scope_type, effective_from)
     select $1, $2, r.id, 'self', '2024-04-01' from roles r where r.org_id = $1 and r.key = 'candidate'
        and not exists (select 1 from role_assignments x where x.user_id = $2)`,
    [env.orgId, made[0]!.id],
  );
  return made[0]!.id;
}

const tinyPdf = () =>
  Buffer.concat([Buffer.from('%PDF-1.4\n% invented document for tests\n'), Buffer.alloc(64, 32)]);

/** The seat of the person who holds a login (the demo manager when there is one): the joiner's manager. */
async function managerSeat(env: FixtureEnv, email?: string): Promise<string | null> {
  const [row] = await rows<{ position_id: string }>(
    env,
    `select e.position_id from employments e
       join people p on p.id = e.person_id
       join users u on u.id = p.user_id
      where e.org_id = $1 and e.end_date is null and ($2::text is null or u.email = $2)
      order by (u.email like 'manager@%') desc, e.start_date limit 1`,
    [env.orgId, email ?? null],
  );
  return row?.position_id ?? null;
}

/** A seat of its own (vacant), an approved requisition and a published opening on it. Returns the offer's good pay. */
async function ownOpening(env: FixtureEnv, key: string, options: JoinerOptions) {
  const code = `${env.prefix}-${key.toUpperCase()}`;
  const slug = `${env.prefix}-${key}`.toLowerCase();
  const department = options.departmentName ?? 'Quality';
  const grade = options.gradeCode ?? 'L8';
  const manager = await managerSeat(env, options.managerEmail);
  await env.pool.query(
    `insert into positions (org_id, code) values ($1, $2) on conflict (org_id, code) do nothing`,
    [env.orgId, code],
  );
  await env.pool.query(
    `insert into position_versions (org_id, position_id, effective_from, status, title, department_id, grade_id, legal_entity_id, reports_to_position_id)
     select $1, p.id, '2024-04-01', 'active', 'Commissioning Engineer', d.id, g.id,
            (select v.legal_entity_id from position_versions v where v.department_id = d.id and v.legal_entity_id is not null limit 1),
            $5
       from positions p, departments d, grades g
      where p.org_id = $1 and p.code = $2 and d.org_id = $1 and d.name = $3 and g.org_id = $1 and g.code = $4
        and not exists (select 1 from position_versions x where x.position_id = p.id)`,
    [env.orgId, code, department, grade, manager],
  );
  const [seat] = await rows<{ id: string; grade: string }>(
    env,
    `select p.id, g.code as grade from positions p
       join position_versions v on v.position_id = p.id and v.effective_to is null
       join grades g on g.id = v.grade_id where p.org_id = $1 and p.code = $2`,
    [env.orgId, code],
  );
  if (!seat) throw new Error('No seat for the fixture');
  const band = await asActor(env, env.hr, (s) => salaryBandFor(s, seat.grade, options.joiningDate));
  if (!band) throw new Error(`Grade ${seat.grade} has no band`);
  const width = band.maxPaise - band.minPaise;
  const at = (tenths: bigint) => ((band.minPaise + (width * tenths) / 10n) / 100n) * 100n;
  const requisition = await asActor(env, env.hr, (s) =>
    createRequisition(s, {
      positionId: seat.id,
      reason: 'new_seat',
      budgetMinPaise: at(2n).toString(),
      budgetMaxPaise: at(6n).toString(),
      targetJoinDate: options.joiningDate,
      justification: 'A seat of its own for the joining tests (invented).',
    } as never),
  );
  await env.pool.query(
    `update requisitions set state = 'approved', number = $2, decided_at = now() where id = $1`,
    [requisition.id, `REQ/${env.prefix}/${key.toUpperCase()}`],
  );
  const opening = await asActor(env, env.hr, (s) =>
    createOpening(s, { requisitionId: requisition.id, jd: { source: 'none' } }),
  );
  await env.pool.query(
    `update job_openings
        set slug = $2, status = 'published', published_at = now(), closes_on = '2031-12-31',
            public_title = 'Commissioning Engineer', location_label = 'Ahmedabad Branch',
            department_id = (select id from departments where org_id = job_openings.org_id and name = $3),
            summary = 'An invented opening for the joining tests.', jd_summary = 'An invented opening for the joining tests.'
      where id = $1`,
    [opening.id, slug, department],
  );
  return { code, slug, pay: at(4n).toString(), seatId: seat.id };
}

/** Makes one joiner. Run after `ensureJoinings`-free hooks: the case and the joining open when the offer is accepted. */
export async function makeJoiner(
  env: FixtureEnv,
  key: string,
  options: JoinerOptions,
): Promise<MadeJoiner> {
  const { code, slug, pay } = await ownOpening(env, key, options);
  const userId = await candidateAccount(env, options.name, options.phone);
  const candidate = {
    ...(await loadActor(env.db, { orgId: env.orgId, userId })),
    request: {
      ipAddress: `10.${randomBytes(1)[0]}.${randomBytes(1)[0]}.${(randomBytes(1)[0]! % 250) + 1}`,
    },
  };
  const resume = await withScope(env.db, candidate, async (s) => {
    const { document } = await storeDocument(
      s,
      {
        typeKey: 'resume',
        ownerEntityType: RESUME_OWNER_TYPE,
        ownerEntityId: userId,
        subjectUserId: userId,
        title: 'Resume',
        fileName: 'resume.pdf',
        mediaType: 'application/pdf',
        bytes: tinyPdf(),
      },
      env.deps,
    );
    return document.id;
  });
  const applied = await submitApplication(env.db, candidate, {
    slug,
    fullName: options.name,
    email: `cand-${options.phone}@example.test`,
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
  await env.pool.query(
    `insert into hiring_decisions (org_id, application_id, candidate_id, department_id, legal_entity_id,
                                   decision, rationale, status, proposed_by, decided_at)
     select a.org_id, a.id, p.candidate_id, a.department_id, a.legal_entity_id,
            'hire', 'Invented rationale for the joining tests.', 'approved', $2, now()
       from applications a join application_pipeline p on p.application_id = a.id
      where a.id = $1`,
    [applied.id, env.approver.userId],
  );
  await asActor(env, env.approver, (s) =>
    moveApplication(s, { applicationId: applied.id, toKind: 'offer' }, { via: 'service' }),
  );
  const [place] = await rows<{ id: string }>(
    env,
    `select id from locations where org_id = $1 and active and kind = $2 order by code limit 1`,
    [env.orgId, options.locationKind ?? 'branch'],
  );
  const [fallback] = place
    ? [place]
    : await rows<{ id: string }>(
        env,
        `select id from locations where org_id = $1 and active order by code limit 1`,
        [env.orgId],
      );
  await asActor(env, env.hr, (s) =>
    saveProposal(s, applied.id, {
      annualPay: pay,
      joiningDate: options.joiningDate,
      validUntil: options.validUntil,
      locationId: fallback!.id,
    }),
  );
  const submitted = await asActor(env, env.hr, (s) => submitProposal(s, applied.id)).catch(
    (error: unknown) => {
      const problems = (error as { problems?: unknown }).problems;
      throw new Error(
        `The offer could not be submitted: ${JSON.stringify(problems ?? (error as Error).message)}`,
      );
    },
  );
  for (let i = 0; i < 6; i++) {
    const [row] = await rows<{ status: string }>(
      env,
      `select status from approval_requests where id = $1`,
      [submitted.approvalRequestId],
    );
    if (row?.status === 'approved') break;
    await asActor(env, env.approver, (s) => approveRequest(s, submitted.approvalRequestId)).catch(
      () => undefined,
    );
  }
  // A letter that fails to draw once waits for the next sweep, as in the product, which gives it up
  // after three tries: swept until it is ready or given up, five times at most.
  for (let sweep = 1; ; sweep += 1) {
    const swept = await runLetterSweep(env.db, { renderer: env.renderer, ...(env.deps ?? {}) });
    if (swept.failed > 0) throw new Error('An offer letter could not be made');
    const [version] = await rows<{ letter_state: string }>(
      env,
      `select letter_state from offer_versions where offer_id = $1 order by version_no desc limit 1`,
      [submitted.offerId],
    );
    if (version?.letter_state === 'ready') break;
    if (sweep === 5)
      throw new Error(`The offer letter is still ${version?.letter_state} after ${sweep} sweeps`);
  }
  await asActor(env, env.hr, (s) => sendOffer(s, submitted.offerId, env.deps ?? {}));
  await acceptOffer(
    env.db,
    await loadActor(env.db, { orgId: env.orgId, userId }),
    { offerId: submitted.offerId, method: 'typed', typedName: options.name, consentAccepted: true },
    env.deps ?? {},
  );
  const [kase] = await rows<{ id: string; person_id: string }>(
    env,
    `select id, person_id from onboarding_cases where application_id = $1`,
    [applied.id],
  );
  if (!kase) throw new Error('No onboarding case: the accepted-offer hook did not open one');
  if (options.verified !== false) {
    await env.pool.query(
      `update onboarding_items set status = 'accepted' where case_id = $1 and status <> 'to_follow'`,
      [kase.id],
    );
    await env.pool.query(
      `update onboarding_cases set status = 'verified', verified_at = now() where id = $1`,
      [kase.id],
    );
  }
  // The hook opens the joining; where it was bypassed the first read does (the same function).
  let [joining] = await rows<{ id: string }>(
    env,
    `select id from joinings where application_id = $1`,
    [applied.id],
  );
  if (!joining) {
    await withScope(env.db, env.approver, (s) => ensureJoinings(trustedSession(s)));
    [joining] = await rows<{ id: string }>(
      env,
      `select id from joinings where application_id = $1`,
      [applied.id],
    );
  }
  if (!joining) throw new Error('No joining');
  return {
    key,
    seatCode: code,
    slug,
    applicationId: applied.id,
    offerId: submitted.offerId,
    candidateUserId: userId,
    caseId: kase.id,
    joiningId: joining.id,
    personId: kase.person_id,
    pay,
  };
}

/** The date `days` from a day (re-exported so tests need no second date helper). */
export const plusDays = addDays;
