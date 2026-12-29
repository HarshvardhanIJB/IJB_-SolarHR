import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { eq } from '@solarhr/db/orm';
import { findOrgIdBySlug, getEnv } from '@solarhr/core';
import { createChromiumPdfRenderer } from '@solarhr/core/pdf';
import { people } from '@solarhr/db';
import { createTestClient } from '@solarhr/db/testing';
import { createTeamFixture, removeTeamFixture } from '@solarhr/module-period-close/testing';
import { runExportSweep } from '@solarhr/module-reports';
import '../../src/server/report-catalogue';
import { PREFIX, SUFFIX } from './env';

/*
 * Database access for the report browser tests only (the e2e database, never production): a team of
 * invented people in a legal entity of their own, so a manager's figures are exact whatever the
 * other groups have left in the shared organisation, and the worker's pass that makes a PDF (the
 * browser test server runs no worker).
 */

let client: ReturnType<typeof createTestClient> | undefined;
const database = () => (client ??= createTestClient(getEnv().DATABASE_URL, { max: 3 }));
const orgId = () => findOrgIdBySlug(database().db, getEnv().AUTH_ORG_SLUG);

export async function closeReportsDb(): Promise<void> {
  await client?.close();
  client = undefined;
}

/** The roles' rights to reports and the type export files are stored as. Idempotent. */
export function restoreSeeds(): void {
  execFileSync('pnpm', ['--filter', '@solarhr/module-reports', 'seed'], {
    cwd: join(import.meta.dirname, '../../../..'),
    env: { ...process.env },
    stdio: 'pipe',
    timeout: 120_000,
  });
}

/** Removes the team, the logins and the export requests an earlier run of this group made. */
export async function removeReportData(): Promise<void> {
  const { db, pool } = database();
  const org = await orgId();
  const mine = `select id from users where org_id = $1 and name like $2`;
  const params = [org, `%${SUFFIX}`];
  await pool.query(
    `update documents set status = 'deleted', deleted_at = now() where org_id = $1 and id in
       (select document_id from report_exports where requested_by in (${mine}) and document_id is not null)`,
    params,
  );
  await pool.query(
    `delete from report_exports where org_id = $1 and requested_by in (${mine})`,
    params,
  );
  // What the report builder made (WP-61a); shares go with their report or dashboard.
  for (const table of [
    'report_deliveries',
    'report_schedules',
    'report_dashboards',
    'saved_reports',
  ]) {
    await pool.query(`delete from ${table} where org_id = $1 and owner_id in (${mine})`, params);
  }
  await pool.query(
    `update people set user_id = null where org_id = $1 and user_id in (${mine})`,
    params,
  );
  await removeTeamFixture(db, org, PREFIX);
  await pool.query(
    `delete from role_assignments where org_id = $1 and user_id in (${mine})`,
    params,
  );
  await pool.query(
    `update users set status = 'disabled' where org_id = $1 and name like $2`,
    params,
  );
}

/** Removes what an earlier try of the builder test saved under these names. */
export async function removeBuilt(names: { report: string; board: string }): Promise<void> {
  const { pool } = database();
  const org = await orgId();
  await pool.query(
    `delete from report_schedules where org_id = $1 and report_id in
       (select id from saved_reports where org_id = $1 and name = $2)`,
    [org, names.report],
  );
  await pool.query(`delete from report_dashboards where org_id = $1 and name = $2`, [
    org,
    names.board,
  ]);
  await pool.query(`delete from saved_reports where org_id = $1 and name = $2`, [
    org,
    names.report,
  ]);
}

/** The team (the newest member joined a month ago), and its lead linked to the lead's login. */
export async function makeTeam(leadUserId: string): Promise<void> {
  const { db } = database();
  const org = await orgId();
  const monthAgo = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
  const team = await createTeamFixture(db, org, { prefix: PREFIX, joinerStart: monthAgo });
  await db.update(people).set({ userId: leadUserId }).where(eq(people.id, team.persons.lead));
}

/** The worker's pass for report files, once, with a browser to draw the PDF. */
export async function makeFiles(): Promise<void> {
  const renderer = createChromiumPdfRenderer();
  try {
    await runExportSweep(database().db, { deps: { renderer } });
  } finally {
    await renderer.close();
  }
}
