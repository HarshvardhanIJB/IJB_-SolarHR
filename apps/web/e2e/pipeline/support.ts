import { randomBytes } from 'node:crypto';
import { findOrgIdBySlug, getEnv, loadActor, withScope, type Actor } from '@solarhr/core';
import { storeDocument } from '@solarhr/core/documents';
import { createTestClient } from '@solarhr/db/testing';
import {
  enterApplication,
  moveApplication,
  RESUME_OWNER_TYPE,
  requestExtraction,
  runExtractionSweep,
  updateRecruitmentSettings,
  addNote,
  setCandidateTags,
  listTags,
  listRejectionReasons,
  listMessageTemplates,
  sendMessage,
  getBoard,
  type StageKind,
} from '@solarhr/module-recruitment';
import { createFakeResumeExtractor } from '@solarhr/module-recruitment/extraction/fake';
import { restoreHiringSeed, closeHiringDb } from '../hiring/support';
import { DEMO_SLUG } from './env';

/*
 * Database helpers for the pipeline browser tests (the e2e database only): a clean start, the demo
 * candidates made through the module's own services, and direct reads for assertions.
 */

let client: ReturnType<typeof createTestClient> | undefined;
const database = () => (client ??= createTestClient(getEnv().DATABASE_URL, { max: 3 }));

export async function closePipelineDb(): Promise<void> {
  await client?.close();
  client = undefined;
  await closeHiringDb();
}

export async function query<T extends Record<string, unknown>>(
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  return (await database().pool.query<T>(sql, params)).rows;
}

async function orgId() {
  return findOrgIdBySlug(database().db, getEnv().AUTH_ORG_SLUG);
}

export const demoOpeningId = async () =>
  (await query<{ id: string }>(`select id from job_openings where slug = $1`, [DEMO_SLUG]))[0]!.id;

/** Everything earlier runs added to the pipeline tables, so every run starts from the seed. */
export async function restorePipelineData(): Promise<void> {
  await restoreHiringSeed(); // removes applications (their board rows, events and runs go with them)
  const { pool } = database();
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query(`delete from candidate_messages`);
    await c.query(`delete from candidate_notes`);
    await c.query(`delete from candidate_merges`);
    await c.query(`delete from candidate_duplicates`);
    await c.query(`delete from candidate_tag_links`);
    await c.query(`delete from candidates`);
    await c.query(`delete from application_stage_events`);
    await c.query(`delete from application_pipeline`);
    await c.query(`delete from opening_stages`);
    await c.query(`delete from talent_pool_views`);
    await c.query(
      `delete from notification_deliveries where event_key = 'recruitment.candidate.message'`,
    );
    await c.query(`delete from notifications where event_key = 'recruitment.candidate.mentioned'`);
    // Added by people (the seed leaves created_by empty).
    await c.query(`delete from pipeline_template_grades`);
    await c.query(`delete from pipeline_templates where created_by is not null`);
    await c.query(`delete from rejection_reasons where created_by is not null`);
    await c.query(`delete from candidate_tags where created_by is not null`);
    await c.query(`delete from candidate_message_templates where created_by is not null`);
    await c.query(`update candidate_message_templates set active = true`);
    await c.query(`update rejection_reasons set active = true`);
    await c.query(`update candidate_tags set active = true`);
    await c.query(
      `update candidate_status_map set label_key = case kind when 'new' then 'received' when 'screening' then 'inReview' when 'interview' then 'interviewing' when 'offer' then 'offer' when 'hired' then 'selected' when 'rejected' then 'notSelected' when 'withdrawn' then 'withdrawn' else 'onHold' end`,
    );
    await c.query(
      `update recruitment_settings set extraction_enabled = false, pool_retention_months = 24`,
    );
    await c.query('commit');
  } catch (error) {
    await c.query('rollback');
    throw error;
  } finally {
    c.release();
  }
}

export interface DemoCandidate {
  key: string;
  name: string;
  phone: string;
  email: string;
  experience: number;
  location: string;
  solar: number | null;
  stage: StageKind;
  resume?: boolean;
}

/** Invented people. Phone numbers are not real. */
export const DEMO: DemoCandidate[] = [
  {
    key: 'anita',
    name: 'Anita Demo-Rao',
    phone: '9000010001',
    email: 'anita.rao@example.test',
    experience: 6,
    location: 'Pune',
    solar: 5,
    stage: 'new',
    resume: true,
  },
  {
    key: 'bilal',
    name: 'Bilal Demo-Khan',
    phone: '9000010002',
    email: 'bilal.khan@example.test',
    experience: 3,
    location: 'Ahmedabad',
    solar: null,
    stage: 'new',
  },
  {
    key: 'chitra',
    name: 'Chitra Demo-Nair',
    phone: '9000010003',
    email: 'chitra.nair@example.test',
    experience: 8,
    location: 'Surat',
    solar: 6,
    stage: 'screening',
    resume: true,
  },
  {
    key: 'dev',
    name: 'Dev Demo-Patel',
    phone: '9000010004',
    email: 'dev.patel@example.test',
    experience: 4,
    location: 'Vadodara',
    solar: 2,
    stage: 'screening',
  },
  {
    key: 'esha',
    name: 'Esha Demo-Menon',
    phone: '9000010005',
    email: 'esha.menon@example.test',
    experience: 5,
    location: 'Mumbai',
    solar: 4,
    stage: 'interview',
  },
  {
    key: 'farhan',
    name: 'Farhan Demo-Shaikh',
    phone: '9000010006',
    email: 'farhan.shaikh@example.test',
    experience: 7,
    location: 'Pune',
    solar: 3,
    stage: 'offer',
  },
  {
    key: 'gita',
    name: 'Gita Demo-Iyer',
    phone: '9000010007',
    email: 'gita.iyer@example.test',
    experience: 2,
    location: 'Nashik',
    solar: null,
    stage: 'rejected',
  },
];

async function hrActor(): Promise<Actor> {
  const { db, pool } = database();
  const id = await orgId();
  const rows = await pool.query<{ id: string }>(
    `select id from users where org_id = $1 and email = 'hradmin@demo.solarhr.test'`,
    [id],
  );
  return loadActor(db, { orgId: id, userId: rows.rows[0]!.id });
}

/** Tiny but real one-page PDF with an invented resume. */
function resumePdf(text: string): Buffer {
  const stream = `BT /F1 18 Tf 72 760 Td (${text}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/** A resume document attached to an application the way the upload route would store it. */
export async function attachResume(applicationId: string, who: string): Promise<void> {
  const actor = await hrActor();
  const [app] = await query<{
    opening_id: string;
    department_id: string;
    legal_entity_id: string | null;
  }>(`select opening_id, department_id, legal_entity_id from applications where id = $1`, [
    applicationId,
  ]);
  const documentId = await withScope(database().db, actor, async (s) => {
    const { document } = await storeDocument(s, {
      typeKey: 'resume',
      ownerEntityType: RESUME_OWNER_TYPE,
      ownerEntityId: applicationId,
      subjectUserId: null,
      legalEntityId: app!.legal_entity_id,
      departmentId: app!.department_id,
      title: `Resume of ${who}`,
      fileName: 'resume.pdf',
      mediaType: 'application/pdf',
      bytes: resumePdf(`Invented resume for ${who}`),
    });
    return document.id;
  });
  await query(`update applications set resume_document_id = $2 where id = $1`, [
    applicationId,
    documentId,
  ]);
}

export const applicationIdOf = async (phone: string) =>
  (await query<{ id: string }>(`select id from applications where phone = $1`, [`+91${phone}`]))[0]!
    .id;

/** The demo candidates on the demo opening, in their stages, made through the services. */
export async function seedDemoCandidates(): Promise<void> {
  const actor = await hrActor();
  const { db } = database();
  const openingId = await demoOpeningId();
  const reason = (await withScope(db, actor, (s) => listRejectionReasons(s)))[0]!;
  const tag = (await withScope(db, actor, (s) => listTags(s)))[0]!;
  for (const person of DEMO) {
    await withScope(db, actor, (s) =>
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
    const applicationId = await applicationIdOf(person.phone);
    if (person.resume) await attachResume(applicationId, person.name);
    if (person.stage !== 'new') {
      await withScope(db, actor, (s) =>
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
  // One tag, one note and one message, so the record and the timeline have something in them.
  const chitra = (await withScope(db, actor, (s) => getBoard(s, openingId))).cards.find(
    (c) => c.fullName === DEMO[2]!.name,
  )!;
  await withScope(db, actor, (s) => setCandidateTags(s, chitra.candidateId, [tag.id]));
  await withScope(db, actor, (s) =>
    addNote(s, {
      candidateId: chitra.candidateId,
      body: 'Strong on commissioning. Second call next week.',
    }),
  );
  const templates = await withScope(db, actor, (s) => listMessageTemplates(s));
  await withScope(db, actor, (s) =>
    sendMessage(s, {
      applicationId: chitra.applicationId,
      templateId: templates.find((t) => t.key === 'application_received')!.id,
    }),
  );
}

/** Switches resume reading on and runs one reading with the fake extractor (no network). */
export async function readResume(applicationId: string, answer?: unknown): Promise<void> {
  const actor = await hrActor();
  const { db } = database();
  await withScope(db, actor, (s) => updateRecruitmentSettings(s, { extractionEnabled: true }));
  const config = { apiKey: 'e2e-fake-key', model: 'fake' };
  await withScope(db, actor, (s) => requestExtraction(s, applicationId, config));
  await runExtractionSweep(db, {
    extractor: createFakeResumeExtractor(answer ?? undefined),
    config,
  });
}

export const randomSuffix = () => randomBytes(3).toString('hex');

/** Resume reading switched on (a key exists in the web server's environment, see the config). */
export async function enableExtraction(): Promise<void> {
  const actor = await hrActor();
  await withScope(database().db, actor, (s) =>
    updateRecruitmentSettings(s, { extractionEnabled: true }),
  );
}

/** The worker's job, run here with the fake extractor: queued resumes become suggestions. */
export async function runFakeExtraction() {
  return runExtractionSweep(database().db, {
    extractor: createFakeResumeExtractor(),
    config: { apiKey: 'e2e-fake-key', model: 'fake' },
  });
}

/** The worker's other job: queued messages go to the (development) sender. */
export async function deliverQueuedMessages(): Promise<number> {
  const { deliverNotification } = await import('@solarhr/core');
  const rows = await query<{ id: string }>(
    `select id from notification_deliveries where event_key = 'recruitment.candidate.message' and status in ('queued', 'dispatched')`,
  );
  for (const row of rows) await deliverNotification(database().db, row.id);
  return rows.length;
}

/** Many applications on the demo opening (invented people), placed on the board through the module. */
export async function seedBulkCards(count: number): Promise<void> {
  const openingId = await demoOpeningId();
  await query(
    `insert into applications (org_id, number, opening_id, requisition_id, department_id, legal_entity_id, full_name, phone,
                               email, total_experience_years, current_location, notice_period_days, solar_experience,
                               solar_experience_years, source_type_id, consent_purpose, consent_text, consent_version,
                               consent_method, consented_at, status)
     select o.org_id, 'APP/BULK/' || lpad(g::text, 5, '0'), o.id, o.requisition_id, o.department_id, o.legal_entity_id,
            'Bulk Demo-Person ' || g, '+9170000' || lpad(g::text, 5, '0'), 'bulk' || g || '@example.test',
            (g % 15)::numeric, (array['Pune','Surat','Nashik','Mumbai'])[1 + g % 4], 30, g % 3 = 0,
            case when g % 3 = 0 then 2 end,
            (select id from recruitment_source_types where key = 'walk_in' limit 1), 'recruitment', 'invented demo consent',
            '2026-11', 'verbal', now(), 'new'
       from job_openings o, generate_series(1, $2::int) g where o.id = $1`,
    [openingId, count],
  );
  const actor = await hrActor();
  await withScope(database().db, actor, (s) => getBoard(s, openingId));
}
