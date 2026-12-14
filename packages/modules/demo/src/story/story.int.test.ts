import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from '@solarhr/db/orm';
import {
  businessDate,
  findOrgIdBySlug,
  getEnv,
  listInbox,
  loadActor,
  withScope,
} from '@solarhr/core';
import { databaseTestGate } from '@solarhr/core/testing';
import { createTestDatabase, type TestDatabase } from '@solarhr/db/testing';
import {
  getRegister,
  listBankFiles,
  listRunPayslips,
  openPayslip,
} from '@solarhr/module-payroll-outputs';
import { addDays } from './clock';

/*
 * The demo story on a fresh database, the way a deployment runs it: `pnpm release` with DEMO_MODE=true
 * and the story's clock pinned. Every area the demo used to leave empty has rows; a second run adds
 * nothing; moving the clock on adds only what time explains; paid months tie to the paisa; nobody is
 * asked to approve their own request or one about themselves; every person is visibly invented.
 */

const gate = await databaseTestGate();
const packageDir = fileURLToPath(new URL('../..', import.meta.url));
const TODAY = process.env['DEMO_STORY_TEST_TODAY'] ?? businessDate('Asia/Kolkata');

interface Run {
  status: number | null;
  out: string;
  ms: number;
}

/** Tables the story fills, counted for the "nothing added" and "only time" checks. */
const STORY_TABLES = [
  'people',
  'employments',
  'positions',
  'pay_assignments',
  'attendance_punches',
  'attendance_regularisations',
  'leave_requests',
  'leave_holiday_calendars',
  'period_close_periods',
  'payroll_runs',
  'payroll_adjustments',
  'payroll_holds',
  'payroll_payslips',
  'payroll_bank_files',
  'statutory_filings',
  'expense_claims',
  'settlements',
  'gratuity_accruals',
  'applications',
  'interviews',
  'offers',
  'onboarding_cases',
  'joinings',
  'asset_handovers',
  'asset_reports',
  'movements',
  'person_change_requests',
  'approval_requests',
] as const;

/** What only the passing of time may add to (days worked, periods closed, months paid). */
const TIME_TABLES = new Set([
  'attendance_punches',
  'period_close_periods',
  'payroll_runs',
  'payroll_adjustments',
  'payroll_holds',
  'payroll_payslips',
  'payroll_bank_files',
  'gratuity_accruals',
  'leave_holiday_calendars',
  'statutory_filings',
  'approval_requests',
]);

describe.skipIf(!gate.available)('demo story (release with DEMO_MODE=true)', () => {
  let t: TestDatabase;
  let first: Run;
  let orgId: string;

  const release = (today: string, extra: Record<string, string> = {}): Run => {
    const started = Date.now();
    const result = spawnSync(process.execPath, ['--import', 'tsx', 'src/release-run.ts'], {
      cwd: packageDir,
      encoding: 'utf8',
      env: {
        ...process.env,
        DATABASE_URL: t.url,
        DEMO_MODE: 'true',
        NODE_ENV: 'development',
        DEMO_STORY_TODAY: today,
        DEMO_STORY_RENDER: 'true',
        ...extra,
      },
      timeout: 900_000,
      maxBuffer: 64 * 1024 * 1024,
    });
    return {
      status: result.status,
      out: `${result.stdout}\n${result.stderr}`,
      ms: Date.now() - started,
    };
  };
  const storyLines = (run: Run) => run.out.split('\n').filter((l) => l.startsWith('Demo story:'));
  const counts = async () => {
    const out: Record<string, number> = {};
    for (const table of STORY_TABLES) {
      const result = await t.client.db.execute<{ n: number }>(
        sql.raw(`select count(*)::int as n from ${table}`),
      );
      out[table] = result.rows[0]!.n;
    }
    return out;
  };
  const one = async <T>(query: string): Promise<T[]> =>
    (await t.client.db.execute(sql.raw(query))).rows as T[];
  const actor = async (key: string) => {
    const [user] = await one<{ id: string }>(
      `select id from users where email = '${key}@demo.solarhr.test'`,
    );
    return loadActor(t.client.db, { orgId, userId: user!.id, on: TODAY });
  };

  beforeAll(async () => {
    t = await createTestDatabase(getEnv().DATABASE_URL, { migrate: false });
    first = release(TODAY);
    orgId = await findOrgIdBySlug(t.client.db, getEnv().AUTH_ORG_SLUG);
    console.info(`[story test] first run ${(first.ms / 1000).toFixed(1)} s`);
  }, 1_200_000);
  afterAll(() => t?.drop());

  it('every chapter reports and none failed or skipped a part', () => {
    expect(first.status, first.out.slice(-4000)).toBe(0);
    const lines = storyLines(first);
    expect(lines.some((l) => /chapters done/.test(l))).toBe(true);
    // The story's shifted process clock is put back after every chapter.
    expect(lines).toContain('Demo story: clock: the real clock is back');
    expect(lines.filter((l) => /FAILED|not run|skipped/.test(l))).toEqual([]);
    expect(first.out).not.toContain('SEED FAILED');
    expect(first.out).not.toContain('DEMO STORY');
  });

  it('fills every area the demo used to leave empty', async () => {
    const c = await counts();
    for (const table of STORY_TABLES) expect(c[table], table).toBeGreaterThan(0);
    const [people] = await one<{ n: number }>(
      `select count(distinct person_id)::int as n from employments where end_date is null and continued_by_employment_id is null`,
    );
    expect(people!.n).toBeGreaterThanOrEqual(34);
    const runs = await one<{ status: string; n: number }>(
      `select status, count(*)::int as n from payroll_runs group by status`,
    );
    const by = Object.fromEntries(runs.map((r) => [r.status, r.n]));
    expect(by['paid']).toBe(4);
    expect(by['locked']).toBe(2);
    expect(by['draft']).toBe(2);
    const [closed] = await one<{ n: number }>(
      `select count(*)::int as n from period_close_periods where status = 'closed'`,
    );
    expect(closed!.n).toBe(6);
  });

  it('every person is visibly invented', async () => {
    const rows = await one<{ full_name: string }>(`select full_name from people`);
    for (const row of rows)
      expect(row.full_name.split(' ').at(-1), row.full_name).toMatch(/^Demo-/);
  });

  it('nobody waits on a request they made or one about themselves', async () => {
    const rows = await one<{
      approver: string;
      maker: string;
      subject: string | null;
      person: string | null;
    }>(
      `select a.approver_id as approver, r.maker_id as maker, r.subject_id as subject,
              (select p.id from people p where p.user_id = a.approver_id limit 1) as person
         from approval_assignments a join approval_requests r on r.id = a.request_id
        where r.status = 'pending' and a.status = 'pending'`,
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.approver).not.toBe(row.maker);
      if (row.subject) expect([row.approver, row.person]).not.toContain(row.subject);
    }
  });

  it('every demo role that approves has two to four requests it can act on', async () => {
    for (const key of ['hradmin', 'manager', 'director', 'payroll', 'payrollexec']) {
      const me = await actor(key);
      const items = await withScope(t.client.db, me, (s) => listInbox(s, { at: new Date() }));
      expect(
        items.length,
        `${key}: ${items.map((i) => i.title).join('; ')}`,
      ).toBeGreaterThanOrEqual(2);
      expect(items.length, `${key}: ${items.map((i) => i.title).join('; ')}`).toBeLessThanOrEqual(
        4,
      );
      for (const item of items) expect(item.makerId).not.toBe(me.userId);
    }
  });

  it('paid months tie to the paisa: payslips, register and bank files', async () => {
    const payroll = await actor('payroll');
    const runs = await one<{ id: string }>(`select id from payroll_runs where status = 'paid'`);
    expect(runs.length).toBeGreaterThan(0);
    for (const run of runs) {
      await withScope(t.client.db, payroll, async (s) => {
        const register = await getRegister(s, { runId: run.id });
        let slips = 0n;
        for (const slip of await listRunPayslips(s, { runId: run.id }))
          slips += BigInt((await openPayslip(s, { slipId: slip.id })).totals.net);
        const files = (await listBankFiles(s, { runId: run.id })).filter(
          (f) => f.status === 'released',
        );
        const bank = files.reduce((sum, f) => sum + BigInt(f.total ?? '0'), 0n);
        expect(register.ready).toBe(true);
        expect(slips, `slips of ${register.run.groupName} ${register.run.periodFrom}`).toBe(
          BigInt(register.totals.payNet),
        );
        expect(bank, `bank of ${register.run.groupName} ${register.run.periodFrom}`).toBe(
          BigInt(register.totals.payNet),
        );
      });
    }
    // A claim paid with the salary is carried by one run; a held salary is released once.
    const links = await one<{ claim_id: string; n: number }>(
      `select claim_id, count(*)::int as n from expense_payroll_links group by claim_id`,
    );
    expect(links.length).toBe(2);
    for (const link of links) expect(link.n).toBe(1);
    const releases = await one<{ releases_row_id: string; n: number }>(
      `select releases_row_id, count(*)::int as n from payroll_run_people where releases_row_id is not null group by releases_row_id`,
    );
    expect(releases.length).toBeGreaterThan(0);
    for (const release of releases) expect(release.n).toBe(1);
  });

  it('a second run adds nothing, and is quick', async () => {
    const before = await counts();
    const second = release(TODAY);
    console.info(`[story test] second run ${(second.ms / 1000).toFixed(1)} s`);
    expect(second.status, second.out.slice(-4000)).toBe(0);
    expect(await counts()).toEqual(before);
    expect(storyLines(second).filter((l) => /FAILED|not run/.test(l))).toEqual([]);
  });

  it('moving the clock on 20 and then 40 days adds only what time explains', async () => {
    for (const days of [20, 40]) {
      const before = await counts();
      const later = release(addDays(TODAY, days));
      expect(later.status, later.out.slice(-4000)).toBe(0);
      const after = await counts();
      for (const table of STORY_TABLES) {
        if (TIME_TABLES.has(table))
          expect(after[table], table).toBeGreaterThanOrEqual(before[table]!);
        else expect(after[table], `${table} after ${days} days`).toBe(before[table]);
      }
      expect(after['attendance_punches']).toBeGreaterThan(before['attendance_punches']!);
      expect(storyLines(later).filter((l) => /FAILED|not run/.test(l))).toEqual([]);
    }
  });
});
