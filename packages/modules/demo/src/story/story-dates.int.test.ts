import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from '@solarhr/db/orm';
import { getEnv } from '@solarhr/core';
import { databaseTestGate } from '@solarhr/core/testing';
import { createTestDatabase, type TestDatabase } from '@solarhr/db/testing';
import { CHAPTERS } from './chapters';
import { addDays, monthOf, weekday } from './clock';
import { ratioText, releaseOn, statementsOf } from './release-on';
import { periodPlan } from './timeline';

/*
 * The story on the release days its dates make hardest (the date rule itself is checked for every day
 * of two years in timeline.test.ts): 26 December 2026, the day after the period ends (a fourth
 * Saturday after Christmas), on which the period that just ended is worked out but not yet closed;
 * the 29th, the first day it closes, on the day itself; and 28 February 2027, a Sunday and the
 * month's last day, which closes the period that ended on the 25th. Each is a fresh database and a
 * full release.
 *
 * And one site released on Wednesday 23 December 2026, again on 1 February 2027, which locks the month
 * Hetal left in, and again on 1 March, which pays it. The first day is chosen for two things: it is a
 * Wednesday, on which the new joiner's day moves back over a weekend and the manager's task is six
 * days late; and Hetal's notice from it ends on 14 January, inside the month the second release locks.
 *
 * Every one of these days is run with the real clock on it too (release-on.ts), so none of them
 * expires: the test proves the same on any day it runs.
 */

const gate = await databaseTestGate();
const DATES = (process.env['DEMO_STORY_DATES'] ?? '2026-12-26,2026-12-29,2027-02-28').split(',');
/** The demo's weekly offs (Sundays, the 2nd and 4th Saturday) and its fixed holidays. */
const HOLIDAYS = ['01-26', '08-15', '10-02', '11-11', '12-25'];
const working = (date: string) => {
  const w = weekday(date);
  const week = Math.ceil(Number(date.slice(8, 10)) / 7);
  return w !== 0 && !(w === 6 && (week === 2 || week === 4)) && !HOLIDAYS.includes(date.slice(5));
};

const storyLines = (out: string) => out.split('\n').filter((l) => l.startsWith('Demo story:'));

for (const today of DATES)
  describe.skipIf(!gate.available)(`demo story released on ${today}`, () => {
    let t: TestDatabase;
    let out = '';
    let status: number | null = null;
    const rows = async <T>(query: string): Promise<T[]> =>
      (await t.client.db.execute(sql.raw(query))).rows as T[];

    beforeAll(async () => {
      t = await createTestDatabase(getEnv().DATABASE_URL, { migrate: false });
      ({ status, out } = releaseOn(t.url, today));
    }, 1_200_000);
    afterAll(() => t?.drop());

    it('every chapter finishes and none skips a part or waits', () => {
      expect(status, out.slice(-4000)).toBe(0);
      const lines = storyLines(out);
      expect(lines.some((l) => /chapters done/.test(l))).toBe(true);
      expect(lines.filter((l) => /FAILED|not run|skipped/.test(l))).toEqual([]);
      // Waiting for rule packs that end on 31 March 2027 is the story's plain note, not a gap.
      const waits = lines.map((l) => l.replace(/[^;]*the demo rule packs do not cover[^;]*/g, ''));
      expect(
        waits.filter((l) => /waits(:| for HR| for its attendance| for the close)/.test(l)),
      ).toEqual([]);
    });

    it('each company has closed the periods due, with no overtime run for any period', async () => {
      const [overtime] = await rows<{ runs: number; lines: number }>(
        `select (select count(*)::int from period_close_overtime_runs) as runs,
                (select count(*)::int from period_close_overtime) as lines`,
      );
      expect(overtime).toEqual({ runs: 0, lines: 0 });
      const entities = await rows<{ id: string; code: string }>(
        `select id, code from legal_entities where code in ('DHE', 'DHP')`,
      );
      expect(entities.length).toBe(2);
      for (const entity of entities) {
        const ended = await rows<{ to: string; status: string }>(
          `select p.to_date::text as to, p.status
           from period_close_periods p
          where p.legal_entity_id = '${entity.id}' and p.to_date < '${today}'::date
            and p.to_date >= '${addDays(today, -70)}'::date
          order by p.to_date`,
        );
        const newest = ended.at(-1);
        expect(newest, `${entity.code}: no ended period`).toBeDefined();
        expect(
          newest!.to >= addDays(today, -31),
          `${entity.code}: newest ended ${newest!.to}`,
        ).toBe(true);
        for (const p of ended)
          if (periodPlan(monthOf(p.to), 26, today, working).closeOn)
            expect(p.status, `${entity.code} period to ${p.to}`).toBe('closed');
        expect(ended.filter((p) => p.status === 'closed').length, entity.code).toBeGreaterThan(0);
      }
    });

    it('no joiner joins in a period that was already closed when the joining was made', async () => {
      const closed = await rows<{ name: string; joining: string }>(
        `select pe.full_name as name, j.joining_date::text as joining
         from joinings j
         join people pe on pe.id = j.person_id
         join joining_conversions c on c.joining_id = j.id and c.status = 'converted'
         join period_close_periods p on p.legal_entity_id = j.legal_entity_id
          and j.joining_date between p.from_date and p.to_date and p.status = 'closed'
        where exists (select 1 from audit_log a
                       where a.entity_id = p.id::text and a.action = 'period_close.period.closed'
                         and a.occurred_at < c.created_at)`,
      );
      expect(closed).toEqual([]);
    });
  });

describe.skipIf(!gate.available)('one site released in December, February and March', () => {
  const RELEASES = ['2026-12-23', '2027-02-01', '2027-03-01'] as const;
  let t: TestDatabase;
  const runs: { today: string; status: number | null; out: string }[] = [];
  let openTasks: { key: string; joiner: string }[] = [];
  const budgets = new Map(CHAPTERS.map((c) => [c.key, c.statementBudget]));
  const rows = async <T>(query: string): Promise<T[]> =>
    (await t.client.db.execute(sql.raw(query))).rows as T[];

  beforeAll(async () => {
    t = await createTestDatabase(getEnv().DATABASE_URL, { migrate: false });
    for (const today of RELEASES) {
      runs.push({ today, ...releaseOn(t.url, today) });
      if (today === RELEASES[0]) {
        // Printed before anything is checked, so a failing run shows it too. A GitHub notice: readable
        // on the run without its log. The first release of a fixed day, so the counts can be compared
        // from run to run.
        const { out } = runs[0]!;
        const counts = [...statementsOf(out)].sort((a, b) => b[1] - a[1]);
        const against = counts.map(([key, n]) => {
          const budget = budgets.get(key);
          if (budget === undefined) return `${key} ${n} (no budget yet)`;
          return `${key} ${n} of ${budget}${n > budget ? ' (OVER)' : ''}`;
        });
        console.info(
          `\n::notice title=Demo story statements on ${today}::${counts.reduce((sum, [, n]) => sum + n, 0)} (${against.join(', ')}); ${ratioText(out)}`,
        );
        openTasks = await rows(
          `select k.key, p.full_name as joiner
             from joining_tasks k join joinings j on j.id = k.joining_id
             join people p on p.id = j.person_id join users u on u.id = k.assignee_user_id
            where k.status = 'open' and u.email = 'manager@demo.solarhr.test'`,
        );
      }
    }
  }, 2_700_000);
  afterAll(() => t?.drop());

  it('no chapter fails, skips a part or waits for HR on any of the three', () => {
    for (const run of runs) {
      expect(run.status, `${run.today}\n${run.out.slice(-4000)}`).toBe(0);
      const wrong = storyLines(run.out).filter((l) =>
        /FAILED|not run|skipped|waits for HR/.test(l),
      );
      expect(wrong, run.today).toEqual([]);
    }
  });

  it('no chapter sends more statements than its budget', () => {
    const counts = statementsOf(runs[0]!.out);
    // The counter must be seeing the statements: a budget is met by counting nothing.
    expect([...counts.keys()].sort()).toEqual([...budgets.keys()].sort());
    expect(counts.get('people')).toBeGreaterThan(1000);
    const over = [...counts].filter(([key, n]) => n > (budgets.get(key) ?? Infinity));
    expect(
      over.map(([key, n]) => `${key}: ${n}, budget ${budgets.get(key)}`),
      'batch the reads, or raise the budget beside the chapter and say why (chapters/index.ts)',
    ).toEqual([]);
  });

  it('shows one field day with three check-ins, and a punch outside its site’s boundary', async () => {
    const checkIns = await rows<{ name: string; n: number; placed: number }>(
      `select p.full_name as name, count(*)::int as n, count(x.id)::int as placed
         from attendance_check_ins c
         join people p on p.id = c.person_id
         left join attendance_positions x on x.check_in_id = c.id
        group by p.full_name`,
    );
    // Three releases later there is still the one field day.
    expect(checkIns).toEqual([{ name: 'Jignesh Demo-Parmar', n: 3, placed: 3 }]);
    const [timed] = await rows<{ ok: boolean }>(
      `select bool_and(x.captured_at = a.punched_at) as ok
         from attendance_positions x join attendance_punches a on a.id = x.punch_id`,
    );
    expect(timed!.ok).toBe(true);
    const outside = await rows<{ name: string; fenced: boolean }>(
      `select p.full_name as name, x.fence is not null as fenced
         from attendance_punches a
         join people p on p.id = a.person_id
         join attendance_positions x on x.punch_id = a.id
        where a.location_status = 'outside'`,
    );
    expect(outside).toEqual([{ name: 'Ramesh Demo-Meena', fenced: true }]);
  });

  it('released on a Wednesday, the manager still has the new joiner’s goals to set', () => {
    expect(openTasks).toEqual([{ key: 'first_week_plan', joiner: 'Neeraj Demo-Kulkarni' }]);
  });

  it('whoever served their notice is settled by the run of the month they left in', async () => {
    const settled = await rows<{ name: string; last: string; status: string; run: string | null }>(
      `select p.full_name as name, s.last_working_day::text as last, s.status,
              (select to_char(r.period_from, 'YYYY-MM') from payroll_runs r
                where r.id = s.paid_run_id) as run
         from settlements s join people p on p.id = s.person_id
        where p.full_name in ('Hetal Demo-Mehta', 'Pooja Demo-Nair') and s.status <> 'cancelled'
          and s.last_working_day < '2027-03-01'`,
    );
    expect(settled.map((s) => s.name)).toContain('Hetal Demo-Mehta');
    for (const s of settled) {
      const month = monthOf(s.last);
      // January is paid on 1 March; February, the newest closed month, is locked and not yet paid.
      const paid = month === '2027-01';
      expect(s.status, `${s.name}, last day ${s.last}`).toBe(paid ? 'paid' : 'approved');
      expect(s.run, `${s.name}, last day ${s.last}`).toBe(paid ? month : null);
    }
  });
});
