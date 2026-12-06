import { randomBytes } from 'node:crypto';
import {
  businessDate,
  findOrgIdBySlug,
  getEnv,
  loadActor,
  withScope,
  type Actor,
} from '@solarhr/core';
import { storeDocument } from '@solarhr/core/documents';
import { createDb } from '@solarhr/db';
import {
  APPLICATION_CONSENT,
  RESUME_OWNER_TYPE,
  addReference,
  createOpening,
  createRequisition,
  enterApplication,
  listRejectionReasons,
  moveApplication,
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
  CANDIDATE_PHONE,
  CLEAR,
  DAYS,
  FLAGGED,
  INTERVIEWS_SLUG,
  MY_PHONES,
  PEOPLE,
  PERSONS,
} from './env';

/*
 * Database helpers for the interview browser tests (the e2e database only): a clean start, the
 * demo interviews, scorecards, decision, references and checks made through the module's own
 * services, and direct reads for assertions. All people are invented.
 */

let client: ReturnType<typeof createDb> | undefined;
const database = () => (client ??= createDb(getEnv().DATABASE_URL, { max: 3 }));

/** Reads with this package's own connection. */
export async function query<T extends Record<string, unknown>>(
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  return (await database().pool.query<T>(sql, params)).rows;
}
export const applicationIdOf = async (phone: string): Promise<string> =>
  (await query<{ id: string }>(`select id from applications where phone = $1`, [`+91${phone}`]))[0]!
    .id;

export async function closeInterviewDb(): Promise<void> {
  await client?.close();
  client = undefined;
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

/**
 * Removes what earlier runs of this package made, and only that: its applications (found by its own
 * phone numbers and its own opening), their candidates, its opening and requisition, and the rows of
 * its own tables. Rows of other packages (their logins, seats, openings, applications) are never
 * touched, so this setup can run beside another package's. Then makes the opening again.
 */
export async function restoreInterviewData(): Promise<string> {
  const { pool } = database();
  const c = await pool.connect();
  try {
    await c.query('begin');
    const apps = `select id from applications where phone = any($1) or opening_id in (select id from job_openings where slug = $2)`;
    const people = `select id from candidates where phone = any($1)`;
    await c.query(
      `delete from candidate_messages where application_id in (${apps}) or candidate_id in (${people})`,
      [MY_PHONES, INTERVIEWS_SLUG],
    );
    await c.query(`delete from applications where id in (${apps})`, [MY_PHONES, INTERVIEWS_SLUG]);
    await c.query(
      `delete from candidate_duplicates where candidate_a_id in (${people}) or candidate_b_id in (${people})`,
      [MY_PHONES],
    );
    await c.query(`delete from candidate_notes where candidate_id in (${people})`, [MY_PHONES]);
    await c.query(`delete from candidate_tag_links where candidate_id in (${people})`, [MY_PHONES]);
    await c.query(
      `delete from candidate_merges where from_candidate_id in (${people}) or into_candidate_id in (${people})`,
      [MY_PHONES],
    );
    await c.query(`delete from candidates where phone = any($1)`, [MY_PHONES]);
    await c.query(`delete from job_openings where slug = $1`, [INTERVIEWS_SLUG]);
    await c.query(`delete from requisitions where number = 'REQ/E2E-INT/0001'`);
    await c.query(
      `delete from interview_rounds where opening_id is not null or created_by is not null`,
    );
    await c.query(`delete from screening_questions`);
    await c.query(`delete from hiring_check_settings where opening_id is not null`);
    await c.query(
      `update hiring_check_settings set references_required = 0 where opening_id is null`,
    );
    await c.query(`update interview_rounds set active = true`);
    await c.query(`delete from scorecard_template_targets`);
    await c.query(`delete from scorecard_templates where created_by is not null`);
    await c.query(`update scorecard_templates set active = true`);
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
  return createInterviewOpening();
}

const pdf = () =>
  Buffer.concat([Buffer.from('%PDF-1.4\n% invented resume for tests\n'), Buffer.alloc(64, 32)]);

/** A candidate login (verified phone), as phone sign-in makes it. */
export async function createCandidateAccount(name: string, phone: string): Promise<string> {
  const { pool } = database();
  const id = await orgId();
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
  return userId;
}

/** The candidate account and its own application, made as the careers page would. */
export async function createCandidateWithApplication(
  name: string = PEOPLE.candidate,
  phone: string = CANDIDATE_PHONE,
): Promise<{ applicationId: string; userId: string }> {
  const { db } = database();
  const id = await orgId();
  const userId = await createCandidateAccount(name, phone);
  // The apply limits count per login and per address. This login is reused by every run, so its own
  // counter is cleared (this one key only), and the call comes from an address of its own.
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
    slug: INTERVIEWS_SLUG,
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

/** The seven demo people on the interviews opening, in their stages (made through the services). */
export async function seedDemoPeople(openingId: string): Promise<void> {
  const reason = (await hr((s) => listRejectionReasons(s)))[0]!;
  for (const person of Object.values(PERSONS)) {
    await hr((s) =>
      enterApplication(s, {
        openingId,
        fullName: person.name,
        phone: person.phone,
        email: person.email,
        totalExperienceYears: person.experience,
        currentLocation: person.location,
        noticePeriodDays: 30,
        solarExperience: person.solar !== null,
        solarExperienceYears: person.solar,
        experienceSummary: 'Invented summary for the demo.',
        sourceKey: 'walk_in',
        consentMethod: 'verbal',
        consentConfirmed: true,
      }),
    );
    if (person.stage !== 'new') {
      const applicationId = await applicationIdOf(person.phone);
      await hr((s) =>
        moveApplication(s, {
          applicationId,
          toKind: person.stage,
          ...(person.stage === 'rejected'
            ? { reasonId: reason.id, note: 'Not enough hands-on experience' }
            : {}),
        }),
      );
    }
  }
}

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
  const chitra = await applicationIdOf(PERSONS.chitra!.phone);
  await sched(chitra, {
    roundName: 'Screening call',
    date: DAYS.chitra,
    time: '09:30',
    durationMinutes: 30,
    mode: 'phone',
    panel: [{ userId: people.panel1, isLead: true }],
  });
  // Esha: Final interview with both scorecards in, then a decision proposed.
  const esha = await applicationIdOf(PERSONS.esha!.phone);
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
  const anita = await applicationIdOf(PERSONS.anita!.phone);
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
  // A vacant, active seat nobody has an open requisition for (the demo's own seat is left alone).
  const seat = (
    await pool.query<{ id: string; code: string }>(
      `select p.id, p.code from positions p
         join position_versions v on v.position_id = p.id and v.effective_to is null
        where p.org_id = $1 and v.status = 'active' and p.code <> 'POS-0013'
          and not exists (select 1 from employments e where e.position_id = p.id and e.end_date is null)
          and not exists (select 1 from requisitions r where r.position_id = p.id
                           and r.state in ('draft', 'submitted', 'approved', 'on_hold'))
        order by p.code desc limit 1`,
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
            public_title = 'Quality Inspector', location_label = 'Ahmedabad Branch',
            department_id = (select id from departments where org_id = job_openings.org_id and name = 'Quality'),
            summary = 'An invented opening for the interview tests.',
            jd_summary = 'An invented opening for the interview tests.'
      where id = $1`,
    [opening.id, INTERVIEWS_SLUG],
  );
  return opening.id;
}

/** The two demo screening questions of the interviews opening (the first is required; both can flag). */
export async function saveDemoQuestions(openingId: string): Promise<void> {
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
  await saveDemoQuestions(openingId);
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

/**
 * The organisation's date `offset` days from today, the way the server works it out (its own time zone, from
 * the clock the server uses: never the database's, the test machine's zone or UTC).
 */
export async function orgDate(offset = 0): Promise<string> {
  const day = new Date(`${businessDate('Asia/Kolkata')}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + offset);
  return day.toISOString().slice(0, 10);
}
