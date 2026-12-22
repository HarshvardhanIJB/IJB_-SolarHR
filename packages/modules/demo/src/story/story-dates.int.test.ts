import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from '@solarhr/db/orm';
import { getEnv } from '@solarhr/core';
import { databaseTestGate } from '@solarhr/core/testing';
import { createTestDatabase, type TestDatabase } from '@solarhr/db/testing';
import { addDays, monthOf, weekday } from './clock';
import { periodPlan } from './timeline';

/*
 * The story on the release days its dates make hardest (the date rule itself is checked for every day
 * of two years in timeline.test.ts): 26 December 2026, the day after the period ends (a fourth
 * Saturday after Christmas), on which the period that just ended is worked out but not yet closed;
 * the 29th, the first day it closes, on the day itself; and 28 February 2027, a Sunday and the
 * month's last day, which closes the period that ended on the 25th. Each is a fresh database and a
 * full release.
 */

const gate = await databaseTestGate();
const packageDir = fileURLToPath(new URL('../..', import.meta.url));
const DATES = (process.env['DEMO_STORY_DATES'] ?? '2026-12-26,2026-12-29,2027-02-28').split(',');
/** The demo's weekly offs (Sundays, the 2nd and 4th Saturday) and its fixed holidays. */
const HOLIDAYS = ['01-26', '08-15', '10-02', '11-11', '12-25'];
const working = (date: string) => {
  const w = weekday(date);
  const week = Math.ceil(Number(date.slice(8, 10)) / 7);
  return w !== 0 && !(w === 6 && (week === 2 || week === 4)) && !HOLIDAYS.includes(date.slice(5));
};

for (const today of DATES)
  describe.skipIf(!gate.available)(`demo story released on ${today}`, () => {
    let t: TestDatabase;
    let out = '';
    let status: number | null = null;
    const rows = async <T>(query: string): Promise<T[]> =>
      (await t.client.db.execute(sql.raw(query))).rows as T[];

    beforeAll(async () => {
      t = await createTestDatabase(getEnv().DATABASE_URL, { migrate: false });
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
        },
        timeout: 900_000,
        maxBuffer: 64 * 1024 * 1024,
      });
      out = `${result.stdout}\n${result.stderr}`;
      status = result.status;
    }, 1_200_000);
    afterAll(() => t?.drop());

    it('every chapter finishes and none skips a part or waits', () => {
      expect(status, out.slice(-4000)).toBe(0);
      const lines = out.split('\n').filter((l) => l.startsWith('Demo story:'));
      expect(lines.some((l) => /chapters done/.test(l))).toBe(true);
      expect(lines.filter((l) => /FAILED|not run|skipped/.test(l))).toEqual([]);
      // Waiting for rule packs that end on 31 March 2027 is the story's plain note, not a gap.
      const waits = lines.map((l) => l.replace(/[^;]*the demo rule packs do not cover[^;]*/g, ''));
      expect(
        waits.filter((l) => /waits(:| for HR| for its attendance| for the close)/.test(l)),
      ).toEqual([]);
    });

    it('each company has worked out the period that just ended, and closed those due', async () => {
      const entities = await rows<{ id: string; code: string }>(
        `select id, code from legal_entities where code in ('DHE', 'DHP')`,
      );
      expect(entities.length).toBe(2);
      for (const entity of entities) {
        const ended = await rows<{ to: string; status: string; worked: boolean }>(
          `select p.to_date::text as to, p.status,
                exists (select 1 from period_close_overtime_runs r where r.period_id = p.id) as worked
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
        expect(newest!.worked, `${entity.code} ${newest!.to}: overtime not worked out`).toBe(true);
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
