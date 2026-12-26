import { randomUUID } from 'node:crypto';
import { loadActor, provisionStaffUser, systemActor, type Actor } from '@solarhr/core';
import { nextTestPhone, type SeededTestDatabase } from '@solarhr/core/testing';
import { seedRecruitment } from './seed';

/*
 * Helpers for tests and browser tests (the test database only): staff with a chosen role and
 * scope, candidate accounts, and moving a login onto a seat so the approval resolvers find it.
 */

export type StaffScope = 'all' | { department: string } | { entity: string };

/** Adds the recruitment permissions, workflow, source types and demo rows to a seeded test database. */
export async function seedRecruitmentForTest(t: Pick<SeededTestDatabase, 'client' | 'orgId'>) {
  return seedRecruitment(t.client.db, t.orgId);
}

export interface TestStaff {
  id: string;
  name: string;
  email: string;
  actor: () => Promise<Actor>;
}

/**
 * A copy of a published opening on a seat of its own (same title, grade, department and budget),
 * named after the source with `-key` added so a clean-up can take the copies too. An offer that is
 * with a candidate or accepted holds its seat, so a test that makes several offers gives each
 * candidate one. Returns the copy's URL part.
 */
export async function openingOnOwnSeat(
  pool: SeededTestDatabase['client']['pool'],
  orgId: string,
  slug: string,
  key: string,
): Promise<string> {
  const { rows } = await pool.query<{ id: string; requisition_id: string; position_id: string }>(
    `select id, requisition_id, position_id from job_openings where org_id = $1 and slug = $2`,
    [orgId, slug],
  );
  const source = rows[0];
  if (!source) throw new Error(`No opening ${slug}`);
  const seatId = randomUUID();
  const requisitionId = randomUUID();
  await pool.query(
    `insert into positions (id, org_id, code)
     select $2::uuid, org_id, code || '-' || $3::text from positions where id = $1`,
    [source.position_id, seatId, key],
  );
  await pool.query(
    `insert into position_versions
     select n.* from position_versions v,
       jsonb_populate_record(v, jsonb_build_object('id', gen_random_uuid(), 'position_id', $2::uuid)) n
      where v.position_id = $1`,
    [source.position_id, seatId],
  );
  await pool.query(
    `insert into requisitions
     select n.* from requisitions r,
       jsonb_populate_record(r, jsonb_build_object(
         'id', $2::uuid, 'position_id', $3::uuid, 'number', r.number || '-' || $4::text)) n
      where r.id = $1`,
    [source.requisition_id, requisitionId, seatId, key],
  );
  await pool.query(
    `insert into job_openings
     select n.* from job_openings o,
       jsonb_populate_record(o, jsonb_build_object(
         'id', gen_random_uuid(), 'requisition_id', $2::uuid, 'position_id', $3::uuid,
         'slug', $4::text)) n
      where o.id = $1`,
    [source.id, requisitionId, seatId, `${slug}-${key}`],
  );
  return `${slug}-${key}`;
}

/** A new staff login (invented person) holding `roleKey` at the given scope. */
export async function createStaffWithRole(
  t: Pick<SeededTestDatabase, 'client' | 'orgId'>,
  input: { name: string; roleKey: string; scope?: StaffScope; password?: string },
): Promise<TestStaff> {
  const { db, pool } = t.client;
  const email = `rec-${randomUUID()}@demo.solarhr.test`;
  const { id } = await provisionStaffUser(db, systemActor(t.orgId), {
    name: input.name,
    email,
    phoneNumber: await nextTestPhone(pool),
    ...(input.password ? { password: input.password } : {}),
  });
  const scope = input.scope ?? 'all';
  const [scopeType, table, column] =
    scope === 'all'
      ? (['all', null, null] as const)
      : 'department' in scope
        ? (['department', 'departments', scope.department] as const)
        : (['entity', 'legal_entities', scope.entity] as const);
  await pool.query(
    `insert into role_assignments (org_id, user_id, role_id, scope_type, scope_ref, effective_from)
     select $1, $2, r.id, $3::scope_type,
            ${table ? `(select x.id from ${table} x where x.org_id = $1 and x.code = $5)` : 'null'},
            '2024-04-01'
       from roles r where r.org_id = $1 and r.key = $4`,
    table
      ? [t.orgId, id, scopeType, input.roleKey, column]
      : [t.orgId, id, scopeType, input.roleKey],
  );
  return {
    id,
    name: input.name,
    email,
    actor: () => loadActor(db, { orgId: t.orgId, userId: id }),
  };
}

/** A candidate account with a verified phone, as phone sign-in creates it. */
export async function createCandidate(
  t: Pick<SeededTestDatabase, 'client' | 'orgId'>,
  name = 'Chitra Demo-Candidate',
  phoneOrNone?: string,
) {
  const { db, pool } = t.client;
  const phone = phoneOrNone ?? (await nextTestPhone(pool));
  const { rows } = await pool.query<{ id: string }>(
    `insert into users (org_id, name, email, email_verified, phone_number, phone_number_verified, user_type)
     values ($1, $2, $3, false, $4, true, 'candidate') returning id`,
    [t.orgId, name, `cand-${randomUUID()}@candidates.demo.solarhr.test`, phone],
  );
  const id = rows[0]!.id;
  await pool.query(
    `insert into role_assignments (org_id, user_id, role_id, scope_type, effective_from)
     select $1, $2, r.id, 'self', '2024-04-01' from roles r where r.org_id = $1 and r.key = 'candidate'`,
    [t.orgId, id],
  );
  return {
    id,
    phone,
    name,
    actor: (request?: { ipAddress?: string }) =>
      loadActor(db, { orgId: t.orgId, userId: id, ...(request ? { request } : {}) }),
  };
}

/** Points the person who holds `seatCode` at a different login (so approval resolvers reach them). */
export async function linkLoginToSeat(
  t: Pick<SeededTestDatabase, 'client' | 'orgId'>,
  userId: string,
  seatCode: string,
): Promise<{ restore: () => Promise<void> }> {
  const { pool } = t.client;
  const { rows } = await pool.query<{ id: string; user_id: string | null }>(
    `select p.id, p.user_id from people p
       join employments e on e.person_id = p.id and e.end_date is null
       join positions s on s.id = e.position_id and s.code = $2
      where p.org_id = $1`,
    [t.orgId, seatCode],
  );
  const person = rows[0];
  if (!person) throw new Error(`Seat ${seatCode} has no holder to link`);
  await pool.query(`update people set user_id = null where id = $1`, [person.id]);
  await pool.query(`update people set user_id = $2 where id = $1`, [person.id, userId]);
  return {
    restore: async () => {
      await pool.query(`update people set user_id = null where id = $1`, [person.id]);
      await pool.query(`update people set user_id = $2 where id = $1`, [person.id, person.user_id]);
    },
  };
}
