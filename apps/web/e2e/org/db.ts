import { getEnv, provisionStaffUser, systemActor, findOrgIdBySlug } from '@solarhr/core';
import { createTestClient } from '@solarhr/db/testing';
import { randomBytes, randomUUID } from 'node:crypto';
import { nextTestPhone } from '@solarhr/core/testing';

/*
 * Database access for the organisation browser tests only (the e2e database, never production):
 * throw-away staff with chosen roles, and a reset of everything earlier runs created in the
 * organisation tables, so every run starts from the demo seed.
 */

let client: ReturnType<typeof createTestClient> | undefined;
function database() {
  client ??= createTestClient(getEnv().DATABASE_URL, { max: 2 });
  return client;
}

export async function closeOrgDb(): Promise<void> {
  await client?.close();
  client = undefined;
}

export interface OrgStaff {
  id: string;
  name: string;
  email: string;
  password: string;
}

/** The keys of every role in the organisation (the starter roles and what module seeds add). */
export async function allRoleKeys(): Promise<string[]> {
  const { rows } = await database().pool.query<{ key: string }>(
    `select r.key from roles r join orgs o on o.id = r.org_id where o.slug = $1 order by r.key`,
    [getEnv().AUTH_ORG_SLUG],
  );
  return rows.map((r) => r.key);
}

/** A new staff login holding the given roles org-wide (invented person). */
export async function createOrgStaff(name: string, roleKeys: string[]): Promise<OrgStaff> {
  const { db, pool } = database();
  const orgId = await findOrgIdBySlug(db, getEnv().AUTH_ORG_SLUG);
  const suffix = randomBytes(4).toString('hex');
  const staff = {
    name,
    email: `org-e2e-${randomUUID()}@demo.solarhr.test`,
    password: `Test-pass-${suffix}-${suffix}`,
  };
  const phone = await nextTestPhone(pool);
  const { id } = await provisionStaffUser(db, systemActor(orgId), { ...staff, phoneNumber: phone });
  for (const key of roleKeys) {
    await pool.query(
      `insert into role_assignments (org_id, user_id, role_id, scope_type, effective_from)
       select $1, $2, r.id, 'all', '2024-04-01' from roles r where r.org_id = $1 and r.key = $3`,
      [orgId, id, key],
    );
  }
  return { id, ...staff };
}

/**
 * Takes the roles off the administrators the company screens test made in earlier runs (their names end
 * in "Demo-Company"), so the approval trail lists the same people on every run. The access guards on
 * role assignments stop a normal delete; this runs as the owner with triggers off, in one transaction.
 */
export async function removeCompanyTestAdmins(): Promise<void> {
  const { pool } = database();
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query('set local session_replication_role = replica');
    await c.query(
      `delete from role_assignments where user_id in (select id from users where name like '% Demo-Company')`,
    );
    await c.query('commit');
  } catch (error) {
    await c.query('rollback');
    throw error;
  } finally {
    c.release();
  }
}

/** Removes what browser tests added: imports, change requests, extra people, seats and masters. */
export async function resetOrgData(): Promise<void> {
  const { pool } = database();
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query('alter table position_descriptions disable trigger user');
    await c.query(
      `delete from position_descriptions where version > 1 or position_id in (select id from positions where import_ref is not null)`,
    );
    await c.query('alter table position_descriptions enable trigger user');
    await c.query(`delete from employments where source <> 'seed'`);
    await c.query(`delete from people where import_ref is not null`);
    await c.query(
      `delete from position_versions where position_id in (select id from positions where import_ref is not null) or change_reason is distinct from 'Demo data'`,
    );
    await c.query(`delete from position_change_requests`);
    await c.query(
      `update position_versions set effective_to = null where change_reason = 'Demo data'`,
    );
    await c.query(
      `delete from positions where import_ref is not null or code not like 'POS-00%' or code > 'POS-0015'`,
    );
    await c.query(`delete from org_import_batches`);
    await c.query(`delete from import_runs where spec_key = 'org.hierarchy'`);
    await c.query(`delete from departments where code in ('BOARD','COORDINATOR','STORE-LOGISTIC')`);
    await c.query(`delete from grades where code in ('L10','L11')`);
    await c.query(`update number_sequences set last_value = 15 where kind = 'position'`);
    await c.query('commit');
  } catch (error) {
    await c.query('rollback');
    throw error;
  } finally {
    c.release();
  }
}

/**
 * Removes a grade a test made through the screens (one with no pay band). Left behind, it stops the
 * compensation demo seed (it maps a structure to every grade) for any later group in the same
 * database, as when `rev` runs after the organisation tests.
 */
export async function removeGrade(code: string): Promise<void> {
  await database().pool.query(`delete from grades where code = $1`, [code]);
}

/** Id of a seeded position by its code. */
export async function positionIdByCode(code: string): Promise<string> {
  const { rows } = await database().pool.query<{ id: string }>(
    `select id from positions where code = $1`,
    [code],
  );
  return rows[0]!.id;
}
