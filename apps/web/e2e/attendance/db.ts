import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { findOrgIdBySlug, getEnv, loadActor, systemActor, withScope } from '@solarhr/core';
import { createTestClient } from '@solarhr/db/testing';
import { recomputeDays, requestRegularisation } from '@solarhr/module-attendance';
import { LOCATION_NOTICE_VERSION, zonedMs } from '@solarhr/module-attendance/client';
import { SCREEN_NOW } from './env';

/*
 * Database access for the attendance browser tests only (the e2e database, never production): a
 * reset of everything attendance to the demo seed, the link between a throw-away login and an
 * invented person, and a few days of invented punches for the screen checks.
 */

let client: ReturnType<typeof createTestClient> | undefined;
function database() {
  client ??= createTestClient(getEnv().DATABASE_URL, { max: 2 });
  return client;
}

export async function closeAttendanceDb(): Promise<void> {
  await client?.close();
  client = undefined;
}

export async function resetAttendanceData(): Promise<void> {
  const { pool } = database();
  const c = await pool.connect();
  try {
    await c.query('begin');
    // The owner role may switch triggers and foreign keys off for this transaction only.
    await c.query('set local session_replication_role = replica');
    const mine = `entity_type like 'attendance.%'`;
    await c.query(
      `delete from approval_actions where request_id in (select id from approval_requests where ${mine})`,
    );
    await c.query(
      `delete from approval_assignments where request_id in (select id from approval_requests where ${mine})`,
    );
    await c.query(
      `delete from approval_request_steps where request_id in (select id from approval_requests where ${mine})`,
    );
    await c.query(`delete from approval_requests where ${mine}`);
    // Where punches were made (and what hangs off them) goes first; the location notices with them.
    for (const table of [
      'attendance_positions',
      'attendance_check_ins',
      'attendance_location_notices',
      'attendance_device_lines',
      'attendance_device_imports',
      'attendance_device_users',
      'attendance_devices',
      'attendance_punches',
      'attendance_day_markers',
      'attendance_daily_records',
      'attendance_regularisations',
      'attendance_holiday_claims',
    ]) {
      await c.query(`delete from ${table}`);
    }
    await c.query(`delete from attendance_roster_assignments where note like 'e2e%'`);
    await c.query(
      `delete from attendance_shift_versions where shift_id in (select id from attendance_shifts where code like 'E2E%')`,
    );
    await c.query(`delete from attendance_shifts where code like 'E2E%'`);
    await c.query(
      `delete from attendance_week_pattern_versions where pattern_id in (select id from attendance_week_patterns where code like 'E2E%')`,
    );
    await c.query(`delete from attendance_week_patterns where code like 'E2E%'`);
    await c.query(`delete from attendance_locations`);
    // The policy version a location test added, and the demo version it had ended.
    const added = await c.query(`delete from rule_versions where version_key = $1`, [
      LOCATION_TEST_VERSION,
    ]);
    if (added.rowCount) {
      await c.query(
        `update rule_versions set effective_to = null where version_key = 'attendance_policy:demo:1'`,
      );
      await c.query(MOVE_RULE_REVISION);
    }
    await c.query(`delete from notifications where created_at > now() - interval '30 days'`);
    await c.query('commit');
  } catch (error) {
    await c.query('rollback');
    throw error;
  } finally {
    c.release();
  }
  // Restores permissions, workflows, the policy pack, shifts and the default roster (all idempotent).
  execFileSync('pnpm', ['--filter', '@solarhr/module-attendance', 'seed'], {
    cwd: join(import.meta.dirname, '../../../..'),
    env: { ...process.env },
    stdio: 'pipe',
  });
}

const LOCATION_TEST_VERSION = 'attendance_policy:e2e:location';

/** The web server keeps its rule book until this counter moves: a change made in SQL must move it. */
const MOVE_RULE_REVISION = `insert into rule_revisions (org_id, revision)
  select org_id, 1 from rule_versions where version_key = 'attendance_policy:demo:1'
  on conflict (org_id) do update set revision = rule_revisions.revision + 1, updated_at = now()`;

/**
 * From 20 November every grade's punches are location checked and flagged when outside (the demo
 * version, which checks only site grades, ends the day before). The next reset takes it away.
 */
export async function flagLocationFromTwentieth(): Promise<void> {
  const { pool } = database();
  const table = {
    kind: 'lookup',
    dimensions: ['grade'],
    result: 'text',
    rows: [{ keys: ['L4'], value: 'flag' }],
    default: 'flag',
  };
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query('set local session_replication_role = replica');
    const added = await c.query(
      `insert into rule_versions (org_id, version_key, pack_key, effective_from, scope_country,
         status, source, change_note, values, origin)
       select org_id, $1, pack_key, '2026-11-20', scope_country, status, 'e2e',
         'Browser test fixture.', jsonb_set(values, '{location_check}', $2::jsonb), 'seed'
         from rule_versions where version_key = 'attendance_policy:demo:1'`,
      [LOCATION_TEST_VERSION, JSON.stringify(table)],
    );
    await c.query(
      `update rule_versions set effective_to = '2026-11-19' where version_key = 'attendance_policy:demo:1'`,
    );
    if (added.rowCount !== 1) throw new Error('the demo attendance policy to copy was not found');
    await c.query(MOVE_RULE_REVISION);
    await c.query('commit');
  } catch (error) {
    await c.query('rollback');
    throw error;
  } finally {
    c.release();
  }
}

/** Turns the location test's policy to refuse a punch without a good location inside the boundary. */
export async function refuseLocationFromTwentieth(): Promise<void> {
  const c = await database().pool.connect();
  try {
    await c.query('begin');
    await c.query('set local session_replication_role = replica');
    const changed = await c.query(
      `update rule_versions
          set values = jsonb_set(jsonb_set(values, '{location_check,rows,0,value}', '"refuse"'),
                                 '{location_check,default}', '"refuse"')
        where version_key = $1`,
      [LOCATION_TEST_VERSION],
    );
    if (changed.rowCount !== 1) throw new Error('the location test policy is not there to change');
    await c.query(MOVE_RULE_REVISION);
    await c.query('commit');
  } catch (error) {
    await c.query('rollback');
    throw error;
  } finally {
    c.release();
  }
}

/** Records that the person on a seat accepted the location notice in force, without showing it. */
export async function acceptNoticeOf(seatCode: string): Promise<void> {
  const personId = await personIdBySeat(seatCode);
  await database().pool.query(
    `insert into attendance_location_notices
       (org_id, person_id, text_version, retention_days, text_sha256, accepted_at)
     select org_id, $1, $2, retention_days, 'e2e', now() from attendance_location_settings`,
    [personId, LOCATION_NOTICE_VERSION],
  );
}

/** Links a login to the invented person who holds a seat (so "self" and "team" resolve for them). */
export async function linkLoginToSeat(userId: string, seatCode: string): Promise<void> {
  await database().pool.query(
    `update people set user_id = $1 where id = (
       select e.person_id from employments e join positions p on p.id = e.position_id where p.code = $2)`,
    [userId, seatCode],
  );
}

export async function personIdBySeat(seatCode: string): Promise<string> {
  const { rows } = await database().pool.query<{ id: string }>(
    `select e.person_id as id from employments e join positions p on p.id = e.position_id where p.code = $1`,
    [seatCode],
  );
  return rows[0]!.id;
}

async function orgId(): Promise<string> {
  return findOrgIdBySlug(database().db, getEnv().AUTH_ORG_SLUG);
}

const ist = (date: string, hhmm: string) => new Date(zonedMs(date, hhmm, 'Asia/Kolkata'));

interface DemoDay {
  seat: string;
  date: string;
  punches: [string, string][];
  kind?: 'office' | 'wfh';
}

/** A few weeks of invented punches, so the calendar, team grid and day sheets have something to show. */
const DEMO_DAYS: DemoDay[] = [
  ...['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06'].flatMap((date, i) => [
    {
      seat: 'POS-0005',
      date,
      punches: (
        [
          [['09:05', '18:00']],
          [['09:40', '18:10']],
          [['09:00', '13:30']],
          [] as [string, string][],
          [['09:00', '18:00']],
        ] as [string, string][][]
      )[i]!,
      ...(i === 4 ? { kind: 'wfh' as const } : {}),
    },
    {
      seat: 'POS-0007',
      date,
      punches: [['09:10', '18:05'] as [string, string]],
    },
  ]),
  ...['2026-11-09', '2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13'].flatMap((date) => [
    { seat: 'POS-0005', date, punches: [['09:02', '18:03'] as [string, string]] },
    { seat: 'POS-0007', date, punches: [['09:00', '17:00'] as [string, string]] },
  ]),
  ...['2026-11-16', '2026-11-17', '2026-11-18'].flatMap((date) => [
    { seat: 'POS-0005', date, punches: [['09:12', '18:00'] as [string, string]] },
    { seat: 'POS-0007', date, punches: [['09:30', '18:00'] as [string, string]] },
  ]),
  { seat: 'POS-0005', date: '2026-11-07', punches: [['09:00', '13:30']] as [string, string][] },
  // Today, 11:30: one person is in, the other is not in yet.
  { seat: 'POS-0007', date: '2026-11-19', punches: [['09:05', '']] as [string, string][] },
];

/** Inserts the demo punches and computes their days as of the screens' fixed time. */
export async function seedDemoDays(): Promise<void> {
  const { db, pool } = database();
  const org = await orgId();
  const ids = new Map<string, string>();
  for (const seat of ['POS-0005', 'POS-0007']) ids.set(seat, await personIdBySeat(seat));
  for (const day of DEMO_DAYS) {
    const personId = ids.get(day.seat)!;
    for (const [i, [from, to]] of day.punches.entries()) {
      const rows: [string, string][] = [
        ['in', from],
        ...(to ? ([['out', to]] as [string, string][]) : []),
      ];
      for (const [direction, time] of rows) {
        await pool.query(
          `insert into attendance_punches (org_id, person_id, punched_at, direction, kind, source, idempotency_key)
           values ($1, $2, $3, $4, $5, 'web', $6) on conflict do nothing`,
          [
            org,
            personId,
            ist(day.date, time),
            direction,
            day.kind ?? 'office',
            `demo:${day.seat}:${day.date}:${i}:${direction}`,
          ],
        );
      }
    }
  }
  await withScope(db, systemActor(org), (s) =>
    recomputeDays(s, {
      personIds: [...ids.values()],
      from: '2026-11-01',
      to: '2026-11-19',
      now: new Date(SCREEN_NOW),
    }),
  );
}

/** Makes a correction request as the employee, the way the product does (for the screen checks). */
export async function requestDemoCorrection(userId: string): Promise<void> {
  const { db } = database();
  const org = await orgId();
  const actor = await loadActor(db, { orgId: org, userId });
  await withScope(db, actor, (s) =>
    requestRegularisation(
      s,
      {
        workDate: '2026-11-05',
        kind: 'wfh',
        reason: 'Worked from home, the site network was down',
      },
      { now: new Date(SCREEN_NOW) },
    ),
  );
}
