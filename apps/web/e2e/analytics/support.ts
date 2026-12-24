import { readFileSync, writeFileSync } from 'node:fs';
import { findOrgIdBySlug, getEnv } from '@solarhr/core';
import { createTestClient } from '@solarhr/db/testing';
import { ANALYTICS_ENV_FILE, PHONE_PREFIX, REQUISITIONS, type AnalyticsRunEnv } from './env';

/*
 * The data of the analytics checks, written straight into the e2e database (never production) with
 * fixed days, so every figure on the screens is known:
 * A, the manager's: approved 1 March, held 5 to 15 March, one hired on 31 March (20 days), one
 * rejected, ₹8,000 of costs. B, somebody else's: approved 1 April, one accepted on 11 April
 * (10 days), one declined, ₹2,000 of costs.
 */

let client: ReturnType<typeof createTestClient> | undefined;
function database() {
  client ??= createTestClient(getEnv().DATABASE_URL, { max: 2 });
  return client;
}

export async function closeAnalyticsDb(): Promise<void> {
  await client?.close();
  client = undefined;
}

export const writeEnv = (env: AnalyticsRunEnv) =>
  writeFileSync(ANALYTICS_ENV_FILE, JSON.stringify(env));
export const readEnv = () =>
  JSON.parse(readFileSync(ANALYTICS_ENV_FILE, 'utf8')) as AnalyticsRunEnv;

const at = (day: string) => `${day}T10:00:00+05:30`;

/** Removes this package's requisitions and people (and, by cascade, everything hanging off them). */
export async function removeAnalyticsData(): Promise<void> {
  const { pool } = database();
  const mine = `select id from requisitions where number = any($1)`;
  const numbers = [Object.values(REQUISITIONS)];
  const phones = [`${PHONE_PREFIX}%`];
  const candidates = await pool.query<{ candidate_id: string }>(
    `select candidate_id from application_pipeline p
       join applications a on a.id = p.application_id where a.phone like $1`,
    phones,
  );
  await pool.query(`delete from applications where phone like $1`, phones);
  await pool.query(`delete from candidates where id = any($1)`, [
    candidates.rows.map((r) => r.candidate_id),
  ]);
  await pool.query(`delete from job_openings where requisition_id in (${mine})`, numbers);
  // Cost entries restrict their requisition's removal: these are the test's own.
  await pool.query(`delete from requisition_costs where requisition_id in (${mine})`, numbers);
  await pool.query(`delete from requisitions where number = any($1)`, numbers);
}

export async function makeAnalyticsData(managerId: string): Promise<AnalyticsRunEnv> {
  await removeAnalyticsData();
  const { db, pool } = database();
  const org = await findOrgIdBySlug(db, getEnv().AUTH_ORG_SLUG);
  const one = async (text: string, values: unknown[]) =>
    (await pool.query<{ id: string }>(text, values)).rows[0]!.id;
  const grade = await one(`select id from grades where org_id = $1 and code = 'L6'`, [org]);
  const entity = await one(`select id from legal_entities where org_id = $1 and code = 'DHE'`, [
    org,
  ]);
  const seat = await one(`select id from positions where org_id = $1 order by code limit 1`, [org]);
  let serial = 0;

  async function requisition(
    number: string,
    title: string,
    departmentCode: string,
    approved: string,
    manager: string | null,
  ) {
    const department = await one(`select id from departments where org_id = $1 and code = $2`, [
      org,
      departmentCode,
    ]);
    const id = await one(
      `insert into requisitions (org_id, number, proposed_seat, state, reason, title, department_id,
         grade_id, legal_entity_id, budget_min_paise, budget_max_paise, target_join_date,
         justification, hiring_manager_user_id, decided_at)
       values ($1, $2, '{}'::jsonb, 'approved', 'new_seat', $3, $4, $5, $6, 1, 2, '2026-07-01',
         'Analytics browser checks', $7, $8) returning id`,
      [org, number, title, department, grade, entity, manager, at(approved)],
    );
    const opening = await one(
      `insert into job_openings (org_id, requisition_id, position_id, department_id,
         legal_entity_id, public_title, summary, location_label)
       values ($1, $2, $3, $4, $5, $6, 'Invented', 'Pune') returning id`,
      [org, id, seat, department, entity, title],
    );
    const stages: Record<string, string> = {};
    for (const [position, kind] of [
      'new',
      'screening',
      'interview',
      'offer',
      'hired',
      'rejected',
    ].entries()) {
      stages[kind] = await one(
        `insert into opening_stages (org_id, opening_id, key, name, kind, position)
         values ($1, $2, $3, $3, $3, $4) returning id`,
        [org, opening, kind, position],
      );
    }
    return { id, opening, department, stages };
  }

  async function application(
    r: Awaited<ReturnType<typeof requisition>>,
    input: {
      name: string;
      source: 'career_page' | 'job_board';
      received: string;
      moves?: [string, string][];
      offer?: { state: 'accepted' | 'declined'; on: string };
    },
  ) {
    serial += 1;
    const source = await one(
      `select id from recruitment_source_types where org_id = $1 and key = $2`,
      [org, input.source],
    );
    const id = await one(
      `insert into applications (org_id, number, opening_id, requisition_id, department_id,
         legal_entity_id, full_name, phone, source_type_id, consent_purpose, consent_text,
         consent_version, consent_method, consented_at, submitted_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'p', 't', 'v', 'verbal', $10, $10)
       returning id`,
      [
        org,
        `APP/E2E-AN/${String(serial).padStart(5, '0')}`,
        r.opening,
        r.id,
        r.department,
        entity,
        input.name,
        `${PHONE_PREFIX}${serial}`,
        source,
        at(input.received),
      ],
    );
    const candidate = await one(
      `insert into candidates (org_id, full_name) values ($1, $2) returning id`,
      [org, input.name],
    );
    const moves: [string, string][] = [['new', input.received], ...(input.moves ?? [])];
    for (const [kind, day] of moves) {
      await pool.query(
        `insert into application_stage_events (org_id, application_id, opening_id, to_stage_id,
           to_kind, to_name, via, created_at)
         values ($1, $2, $3, $4, $5, $5, 'board', $6)`,
        [org, id, r.opening, r.stages[kind], kind, at(day)],
      );
    }
    await pool.query(
      `insert into application_pipeline (application_id, org_id, opening_id, candidate_id, stage_id)
       values ($1, $2, $3, $4, $5)`,
      [id, org, r.opening, candidate, r.stages[moves.at(-1)![0]]],
    );
    if (input.offer) {
      await pool.query(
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
          seat,
          grade,
          r.department,
          entity,
          input.offer.state,
          at(input.received),
          at(input.offer.on),
          input.offer.state === 'accepted',
        ],
      );
    }
  }

  const cost = (requisitionId: string, amountPaise: number, day: string) =>
    pool.query(
      `insert into requisition_costs (org_id, requisition_id, kind, amount_paise, incurred_on)
       values ($1, $2, 'job_board', $3, $4)`,
      [org, requisitionId, amountPaise, day],
    );

  const a = await requisition(
    REQUISITIONS.a,
    'Analytics design seat',
    'ENG',
    '2026-03-01',
    managerId,
  );
  for (const [action, day] of [
    ['hold', '2026-03-05'],
    ['resume', '2026-03-15'],
  ] as const) {
    await pool.query(
      `insert into audit_log (org_id, actor_type, action, entity_type, entity_id, occurred_at)
       values ($1, 'system', $2, 'recruitment.requisition', $3, $4)`,
      [org, `recruitment.requisition.${action}`, a.id, at(day)],
    );
  }
  await application(a, {
    name: 'Asha Demo-Hired',
    source: 'career_page',
    received: '2026-03-02',
    moves: [
      ['screening', '2026-03-04'],
      ['interview', '2026-03-06'],
      ['offer', '2026-03-20'],
      ['hired', '2026-03-31'],
    ],
    offer: { state: 'accepted', on: '2026-03-31' },
  });
  await application(a, {
    name: 'Bala Demo-Rejected',
    source: 'job_board',
    received: '2026-03-03',
    moves: [['rejected', '2026-03-08']],
  });
  await cost(a.id, 800_000, '2026-03-02');

  const b = await requisition(REQUISITIONS.b, 'Analytics quality seat', 'QA', '2026-04-01', null);
  await application(b, {
    name: 'Chitra Demo-Accepted',
    source: 'job_board',
    received: '2026-04-02',
    moves: [['screening', '2026-04-05']],
    offer: { state: 'accepted', on: '2026-04-11' },
  });
  await application(b, {
    name: 'Dinesh Demo-Declined',
    source: 'job_board',
    received: '2026-04-02',
    offer: { state: 'declined', on: '2026-04-12' },
  });
  await cost(b.id, 200_000, '2026-04-02');
  return { requisitionA: a.id, requisitionB: b.id };
}
