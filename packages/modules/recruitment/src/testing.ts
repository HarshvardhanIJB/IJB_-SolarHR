import { randomBytes } from 'node:crypto';
import { loadActor, provisionStaffUser, systemActor, type Actor } from '@solarhr/core';
import type { SeededTestDatabase } from '@solarhr/core/testing';
import { seedRecruitment } from './seed';

/*
 * Helpers for tests and browser tests (the test database only): staff with a chosen role and
 * scope, candidate accounts, and moving a login onto a seat so the approval resolvers find it.
 */

const digits = (n: number) => Array.from(randomBytes(n), (b) => b % 10).join('');

export type StaffScope = 'all' | { department: string } | { entity: string };

/** Adds the recruitment permissions, workflow, source types and demo rows to a seeded test database. */
export async function seedRecruitmentForTest(t: Pick<SeededTestDatabase, 'client' | 'orgId'>) {
  return t.client.db.transaction((tx) => seedRecruitment(tx, t.orgId));
}

export interface TestStaff {
  id: string;
  name: string;
  email: string;
  actor: () => Promise<Actor>;
}

/** A new staff login (invented person) holding `roleKey` at the given scope. */
export async function createStaffWithRole(
  t: Pick<SeededTestDatabase, 'client' | 'orgId'>,
  input: { name: string; roleKey: string; scope?: StaffScope; password?: string },
): Promise<TestStaff> {
  const { db, pool } = t.client;
  const suffix = randomBytes(4).toString('hex');
  const email = `rec-${suffix}@demo.solarhr.test`;
  const { id } = await provisionStaffUser(db, systemActor(t.orgId), {
    name: input.name,
    email,
    phoneNumber: `+919${digits(9)}`,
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
  phone = `+919${digits(9)}`,
) {
  const { db, pool } = t.client;
  const suffix = randomBytes(4).toString('hex');
  const { rows } = await pool.query<{ id: string }>(
    `insert into users (org_id, name, email, email_verified, phone_number, phone_number_verified, user_type)
     values ($1, $2, $3, false, $4, true, 'candidate') returning id`,
    [t.orgId, name, `cand-${suffix}@candidates.demo.solarhr.test`, phone],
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
