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
  myAccess,
  systemActor,
  withScope,
  type Actor,
} from '@solarhr/core';
import { databaseTestGate } from '@solarhr/core/testing';
import { createTestDatabase, type TestDatabase } from '@solarhr/db/testing';
import {
  getRegister,
  listBankFiles,
  listPayments,
  exportRegister,
  listRunPayslips,
  openPayslip,
  readPayslipFile,
  runOutputsSweep,
} from '@solarhr/module-payroll-outputs';
import { pdfPages } from '@solarhr/module-payroll-outputs/testing-pdf';
import { createChromiumPdfRenderer } from '@solarhr/core/pdf';
import { leaveTaken, listLeaveTypes, periodBalances } from '@solarhr/module-leave';
import { getSettlementFigures } from '@solarhr/module-settlements';
import { addDays, addMonths, eachDay, monthOf, monthsBetween, weekday } from './clock';
import { OUT_PLANS, OUT_RESERVE_MILLI } from './chapters/time';
import { MOST_TO_PEOPLE, ratiosOf, ratioText, secondsOf } from './release-on';
import { runStory } from './story';
import { HISTORY_MONTHS, periodPlan } from './timeline';

/*
 * The demo story on a fresh database, the way a deployment runs it: `pnpm release` with DEMO_MODE=true
 * and the story's clock pinned. Every area the demo used to leave empty has rows; a second run adds
 * nothing; moving the clock on adds only what time explains; paid months tie to the paisa; nobody is
 * asked to approve their own request or one about themselves; every person is visibly invented.
 * A second database runs the way a host does it: a first release without a browser (offer letters and
 * undertakings wait for the worker), then a later one that draws them; the joiners then join only on
 * days that are still open.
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
  // Profiles: what a visitor opens first on anyone's record.
  'person_addresses',
  'family_members',
  'emergency_contacts',
  'education_records',
  'prior_experiences',
  'person_nominees',
  'person_identifiers',
  'joining_acknowledgements',
  'asset_holdings',
  'statutory_register_files',
  'allowance_exceptions',
  'approval_delegations',
  'period_close_overtime',
  'requisitions',
  'job_openings',
  'leave_loss_of_pay',
  'leave_adjustments',
  // The story's one access change (the payroll login signed out everywhere), made once.
  'access_changes',
  // The gate device with its log, and the journal's ledgers: chapters that only note what they could
  // not do, so an empty table here is how that shows.
  'attendance_devices',
  'attendance_device_imports',
  'payroll_ledger_mappings',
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
  // One expense claim a month (paid within it), so the month's payments are never empty.
  'expense_claims',
  // Last month's registers, made on each release.
  'statutory_register_files',
  // Someone of the engineering team is out on each release day.
  'leave_requests',
  // The director's coming week away, made again once it has passed.
  'approval_delegations',
  // The overtime of each open period, worked out once it has days.
  'period_close_overtime',
  // One unexplained absence a month, recorded as loss of pay.
  'leave_loss_of_pay',
]);

/** `pnpm release` on a database, the way a deployment runs it (the story draws letters itself unless told not to). */
function releaseOn(url: string, today: string, extra: Record<string, string> = {}): Run {
  const started = Date.now();
  const result = spawnSync(process.execPath, ['--import', 'tsx', 'src/release-run.ts'], {
    cwd: packageDir,
    encoding: 'utf8',
    env: {
      ...process.env,
      DATABASE_URL: url,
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
}

const storyLines = (run: Run) => run.out.split('\n').filter((l) => l.startsWith('Demo story:'));

type Db = TestDatabase['client']['db'];

/** Every paid run ties to the paisa: the payslips' net, the register and the released bank files. */
async function expectPaidRunsTie(db: Db, payroll: Actor): Promise<void> {
  const runs = (
    await db.execute<{ id: string }>(sql.raw(`select id from payroll_runs where status = 'paid'`))
  ).rows;
  expect(runs.length).toBeGreaterThan(0);
  for (const run of runs) {
    await withScope(db, payroll, async (s) => {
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
}

describe.skipIf(!gate.available)('demo story (release with DEMO_MODE=true)', () => {
  let t: TestDatabase;
  let first: Run;
  let orgId: string;

  const release = (today: string, extra: Record<string, string> = {}): Run =>
    releaseOn(t.url, today, extra);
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
    // Every closed month's PF return is filed: none stays blocked (the line says which would).
    const statutory = lines.filter((l) => l.startsWith('Demo story: statutory:'));
    expect(statutory.join('\n')).not.toMatch(/blocked/);
    // Nothing of a visitor's is in a fresh database: no part of the story waits for HR.
    expect(
      lines.filter((l) => /waits(:| for HR| for its attendance| for the close)/.test(l)),
    ).toEqual([]);
    expect(first.out).not.toContain('SEED FAILED');
    expect(first.out).not.toContain('DEMO STORY');
  });

  // The seconds are printed only: they depend on the machine. What each chapter may ask of the
  // database is in story-dates.int.test.ts.
  it('pay and time take no more than five times as long as people in the first run', () => {
    const line = storyLines(first).find((l) => /chapters done in [\d.]+ s/.test(l)) ?? '';
    const seconds = Number(/done in ([\d.]+) s/.exec(line)?.[1] ?? NaN);
    const slowest = [...secondsOf(first.out)]
      .sort((a, b) => b[1] - a[1])
      .map(([key, took]) => `${key} ${took}`)
      .join(', ');
    const steps = storyLines(first)
      .filter((l) => l.startsWith('Demo story: steps of '))
      .map((l) => l.slice('Demo story: steps of '.length));
    // A GitHub notice: readable on the run without its log.
    console.info(
      `\n::notice title=Demo story time::${seconds} s (${slowest}); ${ratioText(first.out)}; ${steps.join('; ')}`,
    );
    for (const { key, ratio } of ratiosOf(first.out))
      expect(ratio, `${key} to people; ${slowest}`).toBeLessThanOrEqual(MOST_TO_PEOPLE);
  });

  it('fills every area the demo used to leave empty', async () => {
    const c = await counts();
    // Early in a month or a period these may still be empty (no day of it is behind today yet).
    const early = new Set(['period_close_overtime']);
    for (const table of STORY_TABLES)
      if (!early.has(table)) expect(c[table], table).toBeGreaterThan(0);
    const [people] = await one<{ n: number }>(
      `select count(distinct person_id)::int as n from employments where end_date is null and continued_by_employment_id is null`,
    );
    expect(people!.n).toBeGreaterThanOrEqual(34);
    // The counts below follow the story's own calendar (timeline.ts), not a fixed number: a first release
    // on `TODAY` makes the three months before today's month and today's, a pay run and an attendance
    // period for each of the two companies.
    const months = monthsBetween(addMonths(monthOf(TODAY), -HISTORY_MONTHS), monthOf(TODAY));
    const current = months.at(-1)!;
    const lastClosed = months.at(-2)!;
    // Pay runs are calendar months: today's month is a draft, the month before it is locked, every earlier
    // month is paid, in each pay group (the story's rule in pay.ts).
    const runs = await one<{ group_id: string; month: string; status: string }>(
      `select pay_group_id::text as group_id, to_char(period_from, 'YYYY-MM') as month, status
         from payroll_runs where kind = 'regular'`,
    );
    const groups = [...new Set(runs.map((r) => r.group_id))];
    expect(groups, 'one pay group for each of the two demo companies').toHaveLength(2);
    for (const group of groups)
      for (const month of months) {
        const want = month === current ? 'draft' : month === lastClosed ? 'locked' : 'paid';
        expect(
          runs.filter((r) => r.group_id === group && r.month === month).map((r) => r.status),
          `pay group ${group}, ${month}`,
        ).toEqual([want]);
      }
    expect(runs).toHaveLength(groups.length * months.length);
    // Attendance periods end on the day before the cycle's start day. The story closes a period once it
    // is due by its own rule (timeline.ts, periodPlan): the three days after its end, and a working day of
    // the next period behind it. So the months before today's are closed, and today's month joins them
    // from the day it is due (from 29 December, for the period that ended on the 25th): none other.
    const [setting] = await one<{ start_day: number }>(
      `select start_day from period_close_settings limit 1`,
    );
    const holidays = new Set(
      (
        await one<{ date: string }>(
          `select h.date::text as date from leave_holidays h
             join leave_holiday_calendar_versions v on v.id = h.version_id
             join leave_holiday_calendars c on c.id = v.calendar_id
            where h.kind = 'fixed' and v.status = 'published' and c.scope_type = 'all'`,
        )
      ).map((h) => h.date),
    );
    const working = (date: string) => {
      const w = weekday(date);
      const week = Math.ceil(Number(date.slice(8, 10)) / 7);
      return w !== 0 && !(w === 6 && (week === 2 || week === 4)) && !holidays.has(date);
    };
    const entities = await one<{ code: string }>(
      `select code from legal_entities where code in ('DHE', 'DHP') order by code`,
    );
    expect(entities.map((e) => e.code)).toEqual(['DHE', 'DHP']);
    const due = months
      .map((month) => periodPlan(month, setting!.start_day, TODAY, working))
      .filter((plan) => plan.closeOn !== null)
      .map((plan) => plan.to);
    const closed = await one<{ code: string; to: string }>(
      `select e.code, p.to_date::text as to
         from period_close_periods p join legal_entities e on e.id = p.legal_entity_id
        where p.status = 'closed' order by e.code, p.to_date`,
    );
    expect(closed).toEqual(
      entities.flatMap((e) => [...due].sort().map((to) => ({ code: e.code, to }))),
    );
  });

  it('every demo sign-in opens a full record, policies to acknowledge and something issued', async () => {
    const rows = await one<Record<string, number | string>>(`
      select split_part(u.email, '@', 1) as key,
        (select count(*)::int from person_addresses a
          where a.person_id = p.id and a.effective_to is null) as addresses,
        (select count(*)::int from family_members f where f.person_id = p.id and f.active) as family,
        (select count(*)::int from emergency_contacts c where c.person_id = p.id and c.active) as emergency,
        (select count(*)::int from education_records r where r.person_id = p.id and r.active) as education,
        (select count(*)::int from person_nominees n
          where n.person_id = p.id and n.effective_to is null) as nominees,
        (select count(*)::int from person_identifiers i
          where i.person_id = p.id and i.kind = 'aadhaar' and i.status = 'active') as aadhaar,
        (select count(*)::int from documents d
          where d.owner_entity_type = 'people.person' and d.owner_entity_id = p.id) as documents,
        (select count(*)::int from joining_acknowledgements k
          where k.person_id = p.id and k.status = 'signed') as signed,
        (select count(*)::int from joining_acknowledgements k
          where k.person_id = p.id and k.status <> 'signed') as due,
        (select count(*)::int from asset_holdings h where h.person_id = p.id) as holdings
      from users u join people p on p.user_id = u.id
      where split_part(u.email, '@', 1) in ('hradmin', 'hrexec', 'payroll', 'payrollexec',
        'manager', 'employee', 'director', 'interviewer', 'itsupport', 'officeadmin')`);
    expect(rows).toHaveLength(10);
    for (const row of rows) {
      const { key, ...counts } = row;
      for (const [what, n] of Object.entries(counts))
        expect(n, `${key}: ${what}`).toBeGreaterThan(0);
    }
  });

  it('a birthday and a work anniversary fall in the next two weeks on any day of the year', async () => {
    const people = await one<{ dob: string | null; joined: string }>(`
      select d.date_of_birth::text as dob,
             coalesce(ed.date_of_joining,
               (select min(h.start_date) from employments h where h.continued_by_employment_id = e.id),
               e.start_date)::text as joined
        from employments e join people p on p.id = e.person_id
        left join employment_details ed on ed.employment_id = e.id
        left join person_details d on d.person_id = p.id
       where (e.end_date is null or e.end_date >= current_date) and e.start_date <= current_date`);
    // Day of a (non-leap) year for a month and day, and the widest gap between two listed days.
    const dayOfYear = (iso: string) => {
      const month = Number(iso.slice(5, 7)) - 1;
      const day = Number(iso.slice(8, 10));
      return (Date.UTC(2001, month, day) - Date.UTC(2001, 0, 1)) / 86_400_000;
    };
    const widestGap = (dates: string[]) => {
      const days = [...new Set(dates.map(dayOfYear))].sort((a, b) => a - b);
      const next = (i: number) => days[(i + 1) % days.length]!;
      return Math.max(...days.map((d, i) => (next(i) - d + 365) % 365 || 365));
    };
    const old = people.filter((p) => p.joined <= addDays(TODAY, -365)).map((p) => p.joined);
    // Shown up to 14 days ahead: a gap of at most 15 days between two dates leaves no day empty.
    const birthdays = people.flatMap((p) => (p.dob ? [p.dob.slice(5)] : [])).sort();
    expect(widestGap(birthdays.map((d) => `2001-${d}`)), birthdays.join(' ')).toBeLessThanOrEqual(
      15,
    );
    const days = old.map((d) => d.slice(5)).sort();
    expect(widestGap(old), days.join(' ')).toBeLessThanOrEqual(15);
  });

  it('the last ended period has its overtime worked out', async () => {
    const [worked] = await one<{ n: number }>(
      `select count(*)::int as n from period_close_overtime o
         join period_close_periods p on p.id = o.period_id where p.to_date < current_date`,
    );
    // What explains an empty result: the time chapter's line and the long days recorded.
    const [long] = await one<{ n: number }>(
      `select count(*)::int as n from attendance_daily_records
        where worked_minutes > expected_minutes and expected_minutes > 0`,
    );
    const time = storyLines(first).filter((l) => l.startsWith('Demo story: time:'));
    expect(worked!.n, `${time.join('\n')}\nlong days: ${long!.n}`).toBeGreaterThan(0);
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

  // A visitor opening the trail of a request sees two people: who asked (maker or submitter) and
  // who decided.
  it('nobody decided a request they made, sent or that is about themselves', async () => {
    const rows = await one<{
      actor: string;
      maker: string;
      submitter: string | null;
      subject: string | null;
      person: string | null;
      entity: string;
    }>(
      `select x.actor_id as actor, r.maker_id as maker, r.submitted_by as submitter,
              r.subject_id as subject, r.entity_type as entity,
              (select p.id from people p where p.user_id = x.actor_id limit 1) as person
         from approval_actions x join approval_requests r on r.id = x.request_id
        where x.action in ('approve', 'reject') and x.actor_id is not null`,
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.actor, row.entity).not.toBe(row.maker);
      if (row.submitter) expect(row.actor, `${row.entity} (submitter)`).not.toBe(row.submitter);
      if (row.subject) expect([row.actor, row.person], row.entity).not.toContain(row.subject);
    }
  });

  // At most six, and seven for the HR administrator (four and five before): the owner's decision of
  // 24 December 2026, because six more modules are landing (timesheets, petty cash, benefits,
  // recognition, learning, hiring analytics) and each may leave one waiting example. IT support and
  // office administration are not here: the clearance items waiting for them (Hetal's) are in their
  // exit-clearance queue, not approvals.
  it('every demo role that approves has two to six requests it can act on (HR seven)', async () => {
    for (const key of ['hradmin', 'manager', 'director', 'payroll', 'payrollexec']) {
      const me = await actor(key);
      const items = await withScope(t.client.db, me, (s) => listInbox(s, { at: new Date() }));
      expect(
        items.length,
        `${key}: ${items.map((i) => i.title).join('; ')}`,
      ).toBeGreaterThanOrEqual(2);
      expect(items.length, `${key}: ${items.map((i) => i.title).join('; ')}`).toBeLessThanOrEqual(
        key === 'hradmin' ? 7 : 6,
      );
      for (const item of items) expect(item.makerId).not.toBe(me.userId);
    }
  });

  it('debits every approved day of leave that keeps a balance', async () => {
    // The muster's "other changes" must never be hiding a request and a ledger that disagree.
    const range = { from: '2026-04-01', to: '2027-03-31' };
    const everyone = await one<{ id: string }>('select id from people');
    const personIds = everyone.map((x) => x.id);
    const [approved, statements, types] = await withScope(
      t.client.db,
      systemActor(orgId),
      async (s) =>
        [
          await leaveTaken(s, { ...range, personIds }),
          await periodBalances(s, { ...range, personIds }),
          await listLeaveTypes(s, { asOf: TODAY }),
        ] as const,
    );
    // Every type that keeps a balance: those that accrue, comp off, rotation, and any other the
    // ledger has lines for.
    const tracked = [
      ...types
        .filter((x) => x.version?.accrues || ['comp_off', 'rotation'].includes(x.category))
        .map((x) => x.code),
      ...statements.filter((x) => x.typeCode !== 'LOP').map((x) => x.typeCode),
    ];
    const want: Record<string, number> = {};
    for (const d of approved.days)
      if (tracked.includes(d.typeCode))
        want[`${d.personId} ${d.typeCode}`] =
          (want[`${d.personId} ${d.typeCode}`] ?? 0) + d.milliDays;
    const got = Object.fromEntries(
      statements
        .filter((x) => tracked.includes(x.typeCode) && x.takenMilli !== 0)
        .map((x) => [`${x.personId} ${x.typeCode}`, x.takenMilli]),
    );
    expect(Object.keys(want).length).toBeGreaterThan(0);
    expect(got).toEqual(want);
  });

  it('shows the late-arrival rule on four planned cases and no others', async () => {
    // With no casual leave left the half day is loss of pay, which the leave module records.
    const noLeaveLeft = {
      decision: 'confirmed',
      leave_milli: 0,
      lop_milli: 500,
      leave_debit: null,
      reason: null,
    };
    const decisions = await one(
      `select p.full_name as name, d.decision, d.leave_milli, d.lop_milli, d.reason,
              a.status as leave_debit
         from attendance_late_decisions d
         join people p on p.id = d.person_id
         left join leave_adjustments a on a.id = d.leave_adjustment_id
        order by p.full_name`,
    );
    expect(decisions).toEqual([
      {
        name: 'Arjun Demo-Desai',
        decision: 'dismissed',
        leave_milli: 0,
        lop_milli: 0,
        leave_debit: null,
        reason: 'Waived: the site bus ran late on those days.',
      },
      {
        name: 'Rajesh Demo-Gupta',
        decision: 'confirmed',
        leave_milli: 500,
        lop_milli: 0,
        leave_debit: 'approved',
        reason: null,
      },
      { name: 'Sneha Demo-Kulkarni', ...noLeaveLeft },
    ]);
    // Within the allowance: two late mornings, and nothing to decide (not listed above).
    const [within] = await one<{ late: number }>(
      `select count(*)::int as late from attendance_daily_records r
         join people p on p.id = r.person_id
        where p.full_name = 'Pooja Demo-Nair' and 'late' = any(r.flags)`,
    );
    expect(within!.late).toBe(2);
  });

  it('the payroll sign-in sees its one access change, asked by one person and approved by another', async () => {
    const mine = await withScope(t.client.db, await actor('payroll'), (s) => myAccess(s));
    const signOut = mine.changes.filter((c) => c.kind === 'end_sessions');
    expect(signOut, JSON.stringify(mine.changes)).toHaveLength(1);
    expect(signOut[0]).toMatchObject({ status: 'applied', proposedBy: 'Meera Demo-Kulkarni' });
    const [decided] = await one<{ proposed: string; decided: string | null; second: boolean }>(
      `select proposed_by as proposed, decided_by as decided, needs_second_user as second
         from access_changes where id = '${signOut[0]!.id}'`,
    );
    expect(decided!.second).toBe(true);
    expect(decided!.decided).not.toBeNull();
    expect(decided!.decided).not.toBe(decided!.proposed);
    // Nobody else's access changed in the story: their page rightly says so (sweep-allowed.ts).
    for (const key of ['admin', 'hradmin', 'employee', 'director']) {
      const other = await withScope(t.client.db, await actor(key), (s) => myAccess(s));
      expect(other.changes, key).toHaveLength(0);
    }
  });

  it('paid months tie to the paisa: payslips, register and bank files', async () => {
    await expectPaidRunsTie(t.client.db, await actor('payroll'));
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

  it('the company payslip an employee first sees has real leave and a masked PF number', async () => {
    const [run] = await one<{ id: string }>(
      `select r.id from payroll_runs r
         join payroll_pay_groups g on g.id = r.pay_group_id
         join legal_entities e on e.id = g.legal_entity_id
        where e.code = 'DHE' and r.kind = 'regular' and r.status = 'paid'
        order by r.period_from desc limit 1`,
    );
    const payroll = await actor('payroll');
    const slips = await withScope(t.client.db, payroll, async (s) => {
      const out: { uan: string; strip: number[] }[] = [];
      for (const slip of await listRunPayslips(s, { runId: run!.id })) {
        const { paper } = await openPayslip(s, { slipId: slip.id });
        expect(paper, 'this entity has a payslip of its own').toBeTruthy();
        const strip = /<table class="leave">(.*?)<\/table>/s.exec(paper!)?.[1] ?? '';
        out.push({
          uan: /PF number \(UAN\)<\/td><td>([^<]*)<\/td>/.exec(paper!)?.[1] ?? '',
          strip: [...strip.matchAll(/<td class="n">([^<]*)<\/td>/g)].map((m) => Number(m[1])),
        });
      }
      return out;
    });
    // The strip reads: brought in, earned, used, casual, used, days off, used, carried out.
    const took = slips.filter((x) => x.strip[2]! + x.strip[4]! + x.strip[6]! > 0);
    expect(took.length, 'somebody took leave that month').toBeGreaterThan(0);
    for (const x of took) {
      expect(x.strip[0], 'brought in').toBeGreaterThan(0);
      expect(x.strip[7], 'carried out').toBeGreaterThan(0);
    }
    expect(took.some((x) => /^X+\d{4}$/.test(x.uan))).toBe(true);
  });

  it("the leaver's month ties: payslip, register, bank file and settlement statement", async () => {
    const [leaver] = await one<{ id: string; person: string; run: string | null; status: string }>(
      `select s.id, s.person_id as person, s.paid_run_id as run, s.status
         from settlements s join people p on p.id = s.person_id
        where p.full_name = 'Bharat Demo-Vaghela' and s.status <> 'cancelled'`,
    );
    expect(leaver?.status).toBe('paid');
    expect(leaver?.run).toBeTruthy();
    const runId = leaver!.run!;
    const payroll = await actor('payroll');
    await withScope(t.client.db, payroll, async (s) => {
      const register = await getRegister(s, { runId });
      const row = register.rows.find((r) => r.personId === leaver!.person);
      expect(row, 'Bharat in the register of his leaving month').toBeDefined();
      let slips = 0n;
      for (const slip of (await listRunPayslips(s, { runId })).filter(
        (x) => x.personId === leaver!.person,
      ))
        slips += BigInt((await openPayslip(s, { slipId: slip.id })).totals.net);
      expect(slips).toBe(BigInt(row!.payNet));
      const paid = (await listPayments(s, { runId })).filter(
        (x) => x.personId === leaver!.person && x.latest && x.fileStatus === 'released',
      );
      expect(paid.reduce((sum, x) => sum + BigInt(x.amount ?? '0'), 0n)).toBe(BigInt(row!.payNet));
      // The statement prints the settlement's figures: what the run paid now is what it says.
      const figures = await getSettlementFigures(s, {
        id: leaver!.id,
        reason: 'Checking the demo leaver',
      });
      expect(figures.result?.totals.paidNow).toBe(BigInt(row!.payNet));
    });
  });

  it('a leaver’s draft settlement is computed once the months before it are paid', async () => {
    const drafts = await one<{ name: string; result: string }>(
      `select p.full_name as name, s.result_status as result
         from settlements s join people p on p.id = s.person_id
        where s.status = 'draft' order by p.full_name`,
    );
    expect(drafts.map((d) => d.name)).toContain('Hetal Demo-Mehta');
    expect(drafts.filter((d) => d.result !== 'ok')).toEqual([]);
  });

  it('the late recovery from the stock check is recorded on the paid settlement and still due', async () => {
    const [leaver] = await one<{ id: string }>(
      `select s.id from settlements s join people p on p.id = s.person_id
        where p.full_name = 'Bharat Demo-Vaghela' and s.status = 'paid'`,
    );
    const payroll = await actor('payroll');
    const figures = await withScope(t.client.db, payroll, (s) =>
      getSettlementFigures(s, { id: leaver!.id, reason: 'Checking the late recovery' }),
    );
    expect(figures.lateRecoveries.filter((l) => l.recorded)).toHaveLength(1);
    expect(BigInt(figures.amountDue)).toBeGreaterThan(0n);
    expect(figures.receipts).toEqual([]);
  });

  it("Hetal's exit is approved with two of its four clearance items signed off", async () => {
    const items = await one<{ department: string; status: string; stage: string }>(
      `select i.department, i.status, c.stage
         from exit_clearance_items i join exit_cases c on c.id = i.case_id
         join people p on p.id = c.person_id
        where p.full_name = 'Hetal Demo-Mehta'`,
    );
    expect(items).toHaveLength(4);
    expect(items.every((i) => i.stage === 'approved')).toBe(true);
    expect(
      items
        .filter((i) => i.status === 'cleared')
        .map((i) => i.department)
        .sort(),
    ).toEqual(['Finance', 'HR']);
  });

  it('the end of a fixed-term contract is raised by HR and waits for approval', async () => {
    const rows = await one<{ stage: string; type: string | null; request: string | null }>(
      `select c.stage, d.employment_type as type, r.status as request
         from exit_cases c join people p on p.id = c.person_id
         left join employment_details d on d.employment_id = c.employment_id
         left join approval_requests r on r.id = c.approval_request_id
        where p.full_name = 'Sunil Demo-Bhati' and c.reason = 'end_of_contract'`,
    );
    expect(rows).toEqual([{ stage: 'pending', type: 'fixed_term', request: 'pending' }]);
  });

  it('a second run adds nothing, and is quick', { timeout: 900_000 }, async () => {
    const before = await counts();
    const second = release(TODAY);
    console.info(`[story test] second run ${(second.ms / 1000).toFixed(1)} s`);
    expect(second.status, second.out.slice(-4000)).toBe(0);
    expect(await counts()).toEqual(before);
    expect(storyLines(second).filter((l) => /FAILED|not run/.test(l))).toEqual([]);
  });

  it(
    'moving the clock on 20 and then 40 days adds only what time explains',
    { timeout: 1_800_000 },
    async () => {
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
    },
  );

  it(
    'a release every day for a month never uses up the leave of who is out',
    { timeout: 900_000 },
    async () => {
      const HOLIDAYS = ['01-26', '08-15', '10-02', '11-11', '12-25'];
      const reasons = OUT_PLANS.map((p) => `'${p.reason}'`).join(', ');
      const saved = process.env['DEMO_STORY_RENDER'];
      process.env['DEMO_STORY_RENDER'] = 'true';
      try {
        for (const today of eachDay(addDays(TODAY, 41), addDays(TODAY, 70))) {
          const result = await runStory(t.client.db, {
            orgSlug: getEnv().AUTH_ORG_SLUG,
            today,
            only: ['time'],
            log: () => {},
          });
          const [time] = result.chapters;
          expect(time!.outcome, `${today}: ${time!.line}`).toBe('done');
          expect(time!.skipped, today).toEqual([]);
          if ([0, 6].includes(weekday(today)) || HOLIDAYS.includes(today.slice(5))) continue;
          const [out] = await one<{ n: number }>(
            `select count(*)::int as n from leave_requests
              where status = 'approved' and '${today}'::date between from_date and to_date`,
          );
          expect(out!.n, `nobody is out on ${today}: ${time!.line}`).toBeGreaterThan(0);
        }
      } finally {
        if (saved === undefined) delete process.env['DEMO_STORY_RENDER'];
        else process.env['DEMO_STORY_RENDER'] = saved;
      }
      // More than one kind of leave was needed, and two days of each are left.
      const left = await one<{ person: string; code: string; milli: number }>(
        `select p.full_name as person, lt.code, sum(e.milli_days)::int as milli
           from leave_ledger_entries e
           join people p on p.id = e.person_id
           join leave_types lt on lt.id = e.leave_type_id
          where (e.person_id, e.leave_type_id) in
                (select person_id, leave_type_id from leave_requests where reason in (${reasons}))
          group by 1, 2`,
      );
      expect(left.length).toBeGreaterThan(1);
      for (const row of left)
        expect(row.milli, `${row.person} ${row.code}`).toBeGreaterThanOrEqual(OUT_RESERVE_MILLI);
    },
  );

  // Last: it draws the files of one month itself, as the worker would, and sets the others aside.
  it(
    'the latest paid month: each payslip is one page, and the company register one A3 sheet',
    { timeout: 600_000 },
    async () => {
      const runs = await one<{ id: string; entity: string }>(
        `select distinct on (e.code) r.id, e.code as entity
         from payroll_runs r
         join payroll_pay_groups g on g.id = r.pay_group_id
         join legal_entities e on e.id = g.legal_entity_id
        where r.kind = 'regular' and r.status = 'paid'
        order by e.code, r.period_from desc`,
      );
      expect(runs.map((r) => r.entity)).toEqual(['DHE', 'DHP']);
      const ids = runs.map((r) => `'${r.id}'`).join(', ');
      await t.client.db.execute(
        sql.raw(
          `update payroll_payslips set status = 'failed' where status = 'queued' and run_id not in (${ids})`,
        ),
      );
      const renderer = createChromiumPdfRenderer();
      try {
        for (;;) {
          const pass = await runOutputsSweep(t.client.db, { deps: { renderer } });
          expect(pass.failed).toBe(0);
          if (pass.rendered === 0) break;
        }
      } finally {
        await renderer.close();
      }
      const payroll = await actor('payroll');
      const check = async (bytes: Uint8Array, what: string) => {
        const pages = await pdfPages(bytes);
        expect.soft(pages, `${what}: pages`).toHaveLength(1);
        const { clear } = pages[0]!;
        for (const side of ['left', 'right', 'top', 'bottom'] as const)
          expect(clear[side], `${what}: ${side} ${JSON.stringify(clear)}`).toBeGreaterThanOrEqual(
            10,
          );
        return pages[0]!;
      };
      await withScope(t.client.db, payroll, async (s) => {
        for (const run of runs) {
          const slips = await listRunPayslips(s, { runId: run.id });
          expect(slips.length).toBeGreaterThan(0);
          for (const slip of slips)
            await check(await readPayslipFile(s, { slipId: slip.id }), `${run.entity} payslip`);
        }
        const register = await exportRegister(s, { runId: runs[0]!.id, format: 'pdf' });
        const page = await check(
          Buffer.from(await (await fetch(register.url)).arrayBuffer()),
          'DHE register',
        );
        // A3 on its side, in points.
        expect(Math.abs(page.width - 1191)).toBeLessThanOrEqual(2);
        // The type as printed, never under the layout's floor of 6 pt.
        expect(page.type).toBeGreaterThanOrEqual(6);
        console.info(`[layouts] the demo company's register fits one A3 sheet at ${page.type} pt`);
      });
    },
  );
});

describe.skipIf(!gate.available)('demo story on a host (letters drawn by a later deploy)', () => {
  let t: TestDatabase;
  let waiting: Run;
  let later: Run;
  const LATER = addDays(TODAY, 10);

  const release = (today: string, extra: Record<string, string> = {}): Run =>
    releaseOn(t.url, today, extra);
  const rows = async <T>(query: string): Promise<T[]> =>
    (await t.client.db.execute(sql.raw(query))).rows as T[];

  beforeAll(async () => {
    t = await createTestDatabase(getEnv().DATABASE_URL, { migrate: false });
    // The release step has no browser: offer letters and undertakings wait for the worker.
    waiting = release(TODAY, { DEMO_STORY_RENDER: 'false' });
    // Ten days on, the letters are drawn (here the story draws them, as the worker would have).
    later = release(LATER, { DEMO_STORY_RENDER: 'true' });
    console.info(
      `[story test] host path ${(waiting.ms / 1000).toFixed(1)} s + ${(later.ms / 1000).toFixed(1)} s`,
    );
  }, 2_400_000);
  afterAll(() => t?.drop());

  it('the first release waits for the worker and the later one finishes the joiners', async () => {
    expect(waiting.status, waiting.out.slice(-4000)).toBe(0);
    expect(later.status, later.out.slice(-4000)).toBe(0);
    expect(storyLines(waiting).some((l) => /waiting for the worker/.test(l))).toBe(true);
    expect(storyLines(later).filter((l) => /FAILED|not run|skipped/.test(l))).toEqual([]);
    const joined = await rows<{ full_name: string }>(
      `select p.full_name from joinings j join people p on p.id = j.person_id
        where j.status = 'joined' and p.full_name in ('Rohit Demo-Saini', 'Mahesh Demo-Prajapati')`,
    );
    expect(joined.map((r) => r.full_name).sort()).toEqual([
      'Mahesh Demo-Prajapati',
      'Rohit Demo-Saini',
    ]);
  });

  it('every joiner joins on a day still open: no closed period, no month already locked or paid', async () => {
    const joiners = await rows<{
      name: string;
      joining: string;
      entity: string;
      converted: Date | null;
    }>(
      `select p.full_name as name, j.joining_date::text as joining, j.legal_entity_id as entity,
              (select c.created_at from joining_conversions c
                where c.joining_id = j.id and c.status = 'converted' limit 1) as converted
         from joinings j join people p on p.id = j.person_id`,
    );
    expect(joiners.length).toBeGreaterThan(0);
    for (const joiner of joiners) {
      // Closed before the joining was made (a period that closes after it holds its joiner rightly).
      // Both times are the database's own: the story's clock dates its records, not their order.
      const [closed] = await rows<{ n: number }>(
        `select count(*)::int as n from period_close_periods p
          where p.legal_entity_id = '${joiner.entity}' and p.status = 'closed'
            and '${joiner.joining}'::date between p.from_date and p.to_date
            and ${
              joiner.converted
                ? `exists (select 1 from audit_log a
                    where a.entity_id = p.id::text and a.action = 'period_close.period.closed'
                      and a.occurred_at < '${new Date(joiner.converted).toISOString()}'::timestamptz)`
                : 'true'
            }`,
      );
      expect(closed!.n, `${joiner.name} joins on ${joiner.joining} in a closed period`).toBe(0);
      if (!joiner.converted) continue;
      // A run pays the month its period ends in. Locked before the joining was made: a run made as a
      // draft earlier and locked after the joining holds its joiner rightly.
      const [locked] = await rows<{ n: number }>(
        `select count(*)::int as n from payroll_runs r
          where r.legal_entity_id = '${joiner.entity}' and r.kind = 'regular'
            and r.status in ('locked', 'paid')
            and to_char(r.period_to, 'YYYY-MM') = to_char('${joiner.joining}'::date, 'YYYY-MM')
            and exists (select 1 from audit_log a
                         where a.entity_id = r.id::text and a.action = 'payroll.run.lock'
                           and a.occurred_at < '${new Date(joiner.converted).toISOString()}'::timestamptz)`,
      );
      expect(locked!.n, `${joiner.name} joins on ${joiner.joining} in a month already locked`).toBe(
        0,
      );
    }
  });

  it("a joiner's first day of time and first run are on or after the joining day", async () => {
    const joiners = await rows<{
      name: string;
      person: string;
      employment: string;
      joining: string;
    }>(
      `select p.full_name as name, j.person_id as person, j.employment_id as employment,
              j.joining_date::text as joining
         from joinings j join people p on p.id = j.person_id
        where j.status = 'joined' and j.employment_id is not null`,
    );
    expect(joiners.length).toBeGreaterThanOrEqual(2);
    for (const joiner of joiners) {
      const [day] = await rows<{ first: string | null }>(
        `select min(work_date)::text as first from attendance_daily_records
          where person_id = '${joiner.person}'`,
      );
      const [punch] = await rows<{ first: string | null }>(
        `select min((punched_at at time zone 'Asia/Kolkata')::date)::text as first
           from attendance_punches where person_id = '${joiner.person}'`,
      );
      expect(day!.first, `${joiner.name}: no day of time`).not.toBeNull();
      expect(day!.first! >= joiner.joining, `${joiner.name}: a day before joining`).toBe(true);
      if (punch!.first)
        expect(punch!.first >= joiner.joining, `${joiner.name}: a punch before joining`).toBe(true);
      const runs = await rows<{ from: string; to: string }>(
        `select r.period_from::text as from, r.period_to::text as to
           from payroll_run_people x join payroll_runs r on r.id = x.run_id
          where x.employment_id = '${joiner.employment}' and r.kind = 'regular'
          order by r.period_from`,
      );
      if (runs.length === 0) {
        // Joined in the open month: its run is still a draft (computed after the period closes).
        const [computed] = await rows<{ n: number }>(
          `select count(*)::int as n from payroll_runs
            where kind = 'regular' and status <> 'draft' and period_to >= '${joiner.joining}'`,
        );
        expect(computed!.n, `${joiner.name}: in no run`).toBe(0);
        continue;
      }
      // The first run is the one whose period holds the joining day (or the next one), never earlier.
      for (const run of runs)
        expect(run.to >= joiner.joining, `${joiner.name}: in the run of ${run.from}`).toBe(true);
      expect(runs[0]!.from <= joiner.joining, `${joiner.name}: first run ${runs[0]!.from}`).toBe(
        true,
      );
    }
  });

  it('paid months still tie to the paisa', async () => {
    const orgId = await findOrgIdBySlug(t.client.db, getEnv().AUTH_ORG_SLUG);
    const [user] = await rows<{ id: string }>(
      `select id from users where email = 'payroll@demo.solarhr.test'`,
    );
    const payroll = await loadActor(t.client.db, { orgId, userId: user!.id, on: LATER });
    await expectPaidRunsTie(t.client.db, payroll);
  });
});
