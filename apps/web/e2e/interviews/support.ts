import { randomBytes } from 'node:crypto';
import { findOrgIdBySlug, getEnv, loadActor, withScope, type Actor } from '@solarhr/core';
import { storeDocument } from '@solarhr/core/documents';
import { createDb } from '@solarhr/db';
import {
  APPLICATION_CONSENT,
  RESUME_OWNER_TYPE,
  addReference,
  createOpening,
  createRequisition,
  enterApplication,
  proposeDecision,
  recordBackgroundConsent,
  recordReferenceOutcome,
  saveScreeningQuestions,
  scheduleInterview,
  sendAssessment,
  startBackgroundCheck,
  submitApplication,
  submitScorecard,
  type SubmitApplicationInput,
} from '@solarhr/module-recruitment';
import {
  applicationIdOf,
  closePipelineDb,
  DEMO,
  demoOpeningId,
  query,
  restorePipelineData,
} from '../pipeline/support';
import { CANDIDATE_PHONE, CLEAR, DAYS, FLAGGED, INTERVIEWS_SLUG, PEOPLE } from './env';

/*
 * Database helpers for the interview browser tests (the e2e database only): a clean start, the
 * demo interviews, scorecards, decision, references and checks made through the module's own
 * services, and direct reads for assertions. All people are invented.
 */

let client: ReturnType<typeof createDb> | undefined;
const database = () => (client ??= createDb(getEnv().DATABASE_URL, { max: 3 }));

export { query, applicationIdOf, DEMO, demoOpeningId };

export async function closeInterviewDb(): Promise<void> {
  await client?.close();
  client = undefined;
  await closePipelineDb();
}

const orgId = () => findOrgIdBySlug(database().db, getEnv().AUTH_ORG_SLUG);

const actorByEmail = async (email: string): Promise<Actor> => {
  const { db, pool } = database();
  const id = await orgId();
  const rows = await pool.query<{ id: string }>(
    `select id from users where org_id = $1 and email = $2`,
    [id, email],
  );
  return loadActor(db, { orgId: id, userId: rows.rows[0]!.id });
};
const actorById = async (userId: string): Promise<Actor> =>
  loadActor(database().db, { orgId: await orgId(), userId });
export const hrAdminActor = () => actorByEmail('hradmin@demo.solarhr.test');

/** Everything earlier runs added, on top of the pipeline restore (candidates and applications go with it). */
export async function restoreInterviewData(): Promise<void> {
  // Applications (and with them interviews, scorecards, decisions, references, checks and assessments) go first.
  await restorePipelineData();
  const { pool } = database();
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query(
      `delete from interview_rounds where opening_id is not null or created_by is not null`,
    );
    await c.query(`delete from screening_questions`);
    await c.query(`delete from hiring_check_settings where opening_id is not null`);
    await c.query(
      `update hiring_check_settings set references_required = 0 where opening_id is null`,
    );
    await c.query(`delete from rate_limits`);
    await c.query(`update interview_rounds set active = true`);
    await c.query(`delete from scorecard_template_targets`);
    await c.query(`delete from scorecard_templates where created_by is not null`);
    await c.query(`update scorecard_templates set active = true`);
    // Logins that earlier browser runs made stay in the database but no longer count as approvers or
    // panel members, so the approval trail on the screens is the same every run.
    await c.query(
      `update users set status = 'disabled' where user_type = 'staff' and (email like 'rec-%@demo.solarhr.test' or email like 'org-e2e-%@demo.solarhr.test')`,
    );
    await c.query(
      `delete from notifications where event_key like 'recruitment.interview.%' or event_key like 'recruitment.decision.%'`,
    );
    await c.query(
      `delete from document_consents where document_type_id in (select id from document_types where key = 'background_check_report')`,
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

/** The candidate account and its own application, made as the careers page would. */
export async function createCandidateWithApplication(
  name: string = PEOPLE.candidate,
  phone: string = CANDIDATE_PHONE,
): Promise<{ applicationId: string; userId: string }> {
  const { db, pool } = database();
  const id = await orgId();
  const slug = (
    await query<{ slug: string }>(
      `select slug from job_openings where slug = 'quality-engineer-ahmedabad-demo'`,
    )
  )[0]!.slug;
  const { rows } = await pool.query<{ id: string }>(
    `insert into users (org_id, name, email, email_verified, phone_number, phone_number_verified, user_type)
     values ($1, $2, $3, false, $4, true, 'candidate')
     on conflict (phone_number) do update set name = excluded.name, status = 'active' returning id`,
    [
      id,
      name,
      `cand-${randomBytes(4).toString('hex')}@candidates.demo.solarhr.test`,
      `+91${phone}`,
    ],
  );
  const userId = rows[0]!.id;
  await pool.query(
    `insert into role_assignments (org_id, user_id, role_id, scope_type, effective_from)
     select $1, $2, r.id, 'self', '2024-04-01' from roles r where r.org_id = $1 and r.key = 'candidate'
      and not exists (select 1 from role_assignments x where x.user_id = $2)`,
    [id, userId],
  );
  const actor = await loadActor(db, { orgId: id, userId });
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

export interface DemoPeople {
  panel1: string;
  panel2: string;
}

const hr = async <R>(work: Parameters<typeof withScope<R>>[2]) =>
  withScope(database().db, await hrAdminActor(), work);

/** Scorecard ratings for the five seeded competencies. */
export const ratings = (rating: number, note: string) =>
  Object.fromEntries(
    ['technical_depth', 'problem_solving', 'communication', 'safety_quality', 'ownership'].map(
      (k) => [k, { rating, note }],
    ),
  );

/**
 * The demo interviews. Esha (interview stage): a completed final round with two scorecards and a
 * hire decision waiting for approval. Meera and Chitra: upcoming rounds with the scorecards still
 * to do. Anita: a reference, an assessment and a background check. Dev: a screening knock-out flag.
 */
export async function seedInterviewDemo(people: DemoPeople): Promise<void> {
  const panel = [{ userId: people.panel1, isLead: true }, { userId: people.panel2 }];
  const meera = await createCandidateWithApplication();
  const sched = (applicationId: string, input: Record<string, unknown>) =>
    hr((s) =>
      scheduleInterview(s, {
        applicationId,
        mode: 'video',
        videoLink: 'https://meet.example.test/demo-room',
        durationMinutes: 60,
        ...input,
      } as never),
    );

  // Meera: Technical interview on the 12th at 10:00.
  await sched(meera.applicationId, {
    roundName: 'Technical interview',
    date: DAYS.meera,
    time: '10:00',
    panel,
  });
  // Chitra (screening): a phone screening, one interviewer.
  const chitra = await applicationIdOf(DEMO[2]!.phone);
  await sched(chitra, {
    roundName: 'Screening call',
    date: DAYS.chitra,
    time: '09:30',
    durationMinutes: 30,
    mode: 'phone',
    panel: [{ userId: people.panel1, isLead: true }],
  });
  // Esha: Final interview with both scorecards in, then a decision proposed.
  const esha = await applicationIdOf(DEMO[4]!.phone);
  await sched(esha, {
    roundName: 'Final interview',
    date: DAYS.esha,
    time: '15:00',
    durationMinutes: 45,
    mode: 'in_person',
    location: 'Head office, Room 2',
    videoLink: undefined,
    panel,
  });
  const interviewId = (
    await query<{ id: string }>(`select id from interviews where application_id = $1`, [esha])
  )[0]!.id;
  const [a1, a2] = [await actorById(people.panel1), await actorById(people.panel2)];
  await withScope(database().db, a1, (s) =>
    submitScorecard(s, {
      interviewId,
      ratings: ratings(4, 'Explained the commissioning checks clearly.'),
      recommendation: 'hire',
      summary: 'Solid on site practice and honest about what she has not done yet.',
    } as never),
  );
  await withScope(database().db, a2, (s) =>
    submitScorecard(s, {
      interviewId,
      ratings: {
        ...ratings(4, 'Good judgement under time pressure.'),
        communication: { rating: 2, note: 'Answers were hard to follow at times.' },
      },
      recommendation: 'hire',
      summary: 'Would hire; communication needs coaching.',
    } as never),
  );
  await hr((s) =>
    proposeDecision(s, {
      applicationId: esha,
      decision: 'hire',
      rationale:
        'Both interviewers recommend hire; communication to be coached in the first months.',
    }),
  );

  // Anita (new): a reference, an assessment, consent and a background check.
  const anita = await applicationIdOf(DEMO[0]!.phone);
  const ref = await hr((s) =>
    addReference(s, {
      applicationId: anita,
      name: 'Ravi Demo-Referee',
      organisation: 'Sunrise Demo Energy',
      relationship: 'Former manager',
      phone: '98765 43210',
      email: 'ravi.referee@example.test',
    }),
  );
  await hr((s) =>
    recordReferenceOutcome(s, {
      id: ref.id,
      outcome: 'positive',
      notes: 'Reliable and careful on site.',
    }),
  );
  await hr((s) =>
    sendAssessment(s, {
      applicationId: anita,
      title: 'Single-line diagram exercise',
      link: 'https://tests.example.test/sld-1',
      deadlineDate: DAYS.chitra,
      deadlineTime: '18:00',
    }),
  );
  await hr((s) => recordBackgroundConsent(s, { applicationId: anita, method: 'paper' }));
  await hr((s) =>
    startBackgroundCheck(s, {
      applicationId: anita,
      providerName: 'Demo Verify Ltd',
      checks: ['education', 'employment'],
    }),
  );
}

/** An interview made through the service as the seeded HR administrator (for tests that need one ready). */
export async function scheduleDemoInterview(
  applicationId: string,
  panelUserIds: string[],
  date: string,
  time: string,
): Promise<string> {
  const result = await hr((s) =>
    scheduleInterview(s, {
      applicationId,
      roundName: 'Technical interview',
      date,
      time,
      durationMinutes: 45,
      mode: 'video',
      videoLink: 'https://meet.example.test/kbd-room',
      panel: panelUserIds.map((userId, i) => ({ userId, isLead: i === 0 })),
    } as never),
  );
  if (!result.done) throw new Error('conflict while scheduling the demo interview');
  return result.id;
}

/**
 * An opening of this package's own (the hiring and pipeline tests never apply to it), made through
 * the services for a vacant seat, so the demo question set and its flagged applicants never change
 * what the other packages' tests see on the demo opening. The hiring restore removes it again
 * (its requisition number is not a demo one), and so does `restoreInterviewData`.
 */
export async function createInterviewOpening(): Promise<string> {
  const { pool } = database();
  const id = await orgId();
  const seat = (
    await pool.query<{ id: string }>(
      `select p.id from positions p
        where p.org_id = $1 and p.code = 'POS-0010'
          and not exists (select 1 from employments e where e.position_id = p.id and e.end_date is null)`,
      [id],
    )
  ).rows[0];
  if (!seat) throw new Error('The seat for the interviews opening is not vacant');
  const requisition = await hr((s) =>
    createRequisition(s, {
      positionId: seat.id,
      reason: 'new_seat',
      budgetMinPaise: '40000000',
      budgetMaxPaise: '60000000',
      targetJoinDate: '2030-06-01',
      justification: 'A seat of its own for the interview tests (invented).',
    } as never),
  );
  // The approval chain is not what these tests are about: the requisition is approved directly.
  await pool.query(
    `update requisitions set state = 'approved', number = 'REQ/E2E-INT/0001', decided_at = now() where id = $1`,
    [requisition.id],
  );
  const opening = await hr((s) =>
    createOpening(s, { requisitionId: requisition.id, jd: { source: 'none' } }),
  );
  await pool.query(
    `update job_openings
        set slug = $2, status = 'published', published_at = now(), closes_on = '2031-12-31',
            summary = 'An invented opening for the interview tests.',
            jd_summary = 'An invented opening for the interview tests.'
      where id = $1`,
    [opening.id, INTERVIEWS_SLUG],
  );
  return opening.id;
}

/** Two applicants on the interviews opening: one who does not meet a requirement, one who does. */
export async function seedFlaggedApplicants(openingId: string): Promise<void> {
  const enter = (fullName: string, phone: string) =>
    hr((s) =>
      enterApplication(s, {
        openingId,
        fullName,
        phone,
        email: `${phone}@example.test`,
        totalExperienceYears: 4,
        currentLocation: 'Surat',
        noticePeriodDays: 30,
        solarExperience: true,
        solarExperienceYears: 2,
        experienceSummary: 'Invented summary for the demo.',
        sourceKey: 'walk_in',
        consentMethod: 'verbal',
        consentConfirmed: true,
      }),
    );
  await enter(FLAGGED.name, FLAGGED.phone);
  await enter(CLEAR.name, CLEAR.phone);
  await hr((s) =>
    saveScreeningQuestions(s, {
      openingId,
      questions: [
        {
          text: 'Do you hold a valid driving licence?',
          kind: 'yes_no',
          required: true,
          knockout: { accept: ['yes'] },
        },
        {
          text: 'How often can you travel to sites?',
          kind: 'choice',
          options: ['Never', 'Sometimes', 'Often'],
          required: false,
          knockout: { accept: ['Sometimes', 'Often'] },
        },
      ],
    } as never),
  );
  const keys = (
    await query<{ key: string }>(
      `select key from screening_questions where opening_id = $1 order by position`,
      [openingId],
    )
  ).map((r) => r.key);
  const flagged = await applicationIdOf(FLAGGED.phone);
  await query(`update applications set extra_answers = $2::jsonb where id = $1`, [
    flagged,
    JSON.stringify({ screening: { [keys[0]!]: 'no', [keys[1]!]: 'Never' } }),
  ]);
  await query(
    `insert into application_screening (application_id, org_id, knocked_out, failures)
     select $1, org_id, true, $2::jsonb from applications where id = $1
     on conflict (application_id) do update set knocked_out = true, failures = excluded.failures`,
    [
      flagged,
      JSON.stringify([
        {
          questionKey: keys[0],
          question: 'Do you hold a valid driving licence?',
          answer: 'no',
          reason: 'answer',
        },
        {
          questionKey: keys[1],
          question: 'How often can you travel to sites?',
          answer: 'Never',
          reason: 'answer',
        },
      ]),
    ],
  );
}

/** The organisation's date `offset` days from today, from the database clock (never the test machine's own zone). */
export async function orgDate(offset = 0): Promise<string> {
  return (
    await query<{ d: string }>(
      `select to_char((now() at time zone 'Asia/Kolkata')::date + $1::int, 'YYYY-MM-DD') as d`,
      [offset],
    )
  )[0]!.d;
}
