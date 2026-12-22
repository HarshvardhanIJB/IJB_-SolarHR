import { findOrgIdBySlug, getEnv, provisionStaffUser, systemActor } from '@solarhr/core';
import { createTestClient } from '@solarhr/db/testing';
import { randomBytes, randomUUID } from 'node:crypto';
import { nextTestPhone } from '@solarhr/core/testing';
import { resetOrgData, type OrgStaff } from '../org/db';

/*
 * Database helpers for the org chart browser tests (the e2e database only): a clean demo
 * organisation, and staff whose role is limited to one department.
 */

let client: ReturnType<typeof createTestClient> | undefined;
const database = () => (client ??= createTestClient(getEnv().DATABASE_URL, { max: 2 }));

export async function closeChartDb(): Promise<void> {
  await client?.close();
  client = undefined;
}

/** The demo organisation as seeded: earlier runs' changes removed, the inferred line restored. */
export async function restoreChartSeed(): Promise<void> {
  await resetOrgData();
  await database().pool.query(
    `update position_versions set reports_to_inferred = true
       where position_id = (select id from positions where code = 'POS-0013')`,
  );
}

/** A staff login holding `roleKey` limited to one department (invented person). */
export async function createDepartmentStaff(
  name: string,
  roleKey: string,
  departmentCode: string,
): Promise<OrgStaff> {
  const { db, pool } = database();
  const orgId = await findOrgIdBySlug(db, getEnv().AUTH_ORG_SLUG);
  const suffix = randomBytes(4).toString('hex');
  const staff = {
    name,
    email: `chart-e2e-${randomUUID()}@demo.solarhr.test`,
    password: `Test-pass-${suffix}-${suffix}`,
  };
  const phone = await nextTestPhone(pool);
  const { id } = await provisionStaffUser(db, systemActor(orgId), { ...staff, phoneNumber: phone });
  await pool.query(
    `insert into role_assignments (org_id, user_id, role_id, scope_type, scope_ref, effective_from)
       select $1, $2, r.id, 'department', d.id, '2024-04-01'
         from roles r, departments d
        where r.org_id = $1 and r.key = $3 and d.org_id = $1 and d.code = $4`,
    [orgId, id, roleKey, departmentCode],
  );
  return { id, ...staff };
}

/** Id of a position by its code. */
export async function seatId(code: string): Promise<string> {
  const { rows } = await database().pool.query<{ id: string }>(
    `select id from positions where code = $1`,
    [code],
  );
  return rows[0]!.id;
}

/** The reporting line of a seat as stored today (the code of its manager, or null). */
export async function managerCodeOf(code: string, onDate: string): Promise<string | null> {
  const { rows } = await database().pool.query<{ code: string | null }>(
    `select m.code
       from positions p
       join position_versions v on v.position_id = p.id
        and v.effective_from <= $2 and (v.effective_to is null or v.effective_to >= $2)
       left join positions m on m.id = v.reports_to_position_id
      where p.code = $1`,
    [code, onDate],
  );
  return rows[0]?.code ?? null;
}
