import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/*
 * Test-only: `pnpm release` on a fixed day, as if that day were the real one. The story's own clock
 * (DEMO_STORY_TODAY) is not enough for a day written in a test: services with no clock of their own
 * read the real one, so the interview the hiring chapter books for the next working day is refused as
 * past once that day has really gone by. Here the whole release (migration, seeds, story) runs with
 * its process clock at noon of the day, through the preload the browser tests use
 * (apps/web/e2e/pin-date/preload.mjs; storage requests are still signed at the real time). A fixed day
 * therefore means the same thing whenever the test runs, before the day or long after it.
 *
 * The database keeps its real clock: its stamps (created_at, the audit log) say when the test ran, so
 * a check may compare them with each other, never with the release day.
 */

const packageDir = fileURLToPath(new URL('../..', import.meta.url));
const PRELOAD = new URL('../../../../../apps/web/e2e/pin-date/preload.mjs', import.meta.url).href;

/** The environment that puts a Node process, and every process it starts, at noon in India on a day. */
export function clockAt(day: string): Record<string, string> {
  return {
    E2E_PIN_NOW_MS: String(Date.parse(`${day}T12:00:00+05:30`)),
    E2E_PIN_REAL_MS: String(Date.now()),
    E2E_PIN_BROWSER: 'off',
    NODE_OPTIONS: `${process.env['NODE_OPTIONS'] ?? ''} --import=${PRELOAD}`.trim(),
  };
}

/** A release on a database on a fixed day (the story draws its own PDFs). */
export function releaseOn(url: string, day: string): { status: number | null; out: string } {
  const result = spawnSync(process.execPath, ['--import', 'tsx', 'src/release-run.ts'], {
    cwd: packageDir,
    encoding: 'utf8',
    env: {
      ...process.env,
      ...clockAt(day),
      DATABASE_URL: url,
      DEMO_MODE: 'true',
      NODE_ENV: 'development',
      DEMO_STORY_TODAY: day,
      DEMO_STORY_RENDER: 'true',
      DEMO_STORY_STATEMENTS: 'true',
    },
    timeout: 900_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  return { status: result.status, out: `${result.stdout}\n${result.stderr}` };
}

/** The database statements each chapter sent, from a release's output (only `releaseOn` counts them). */
export function statementsOf(out: string): Map<string, number> {
  const line = /^Demo story: statements: (.*)$/m.exec(out)?.[1] ?? '';
  return new Map(
    line.split(', ').flatMap((part) => {
      const m = /^(.+) (\d+)$/.exec(part);
      return m ? [[m[1]!, Number(m[2])] as [string, number]] : [];
    }),
  );
}

/** The seconds each chapter took, from a release's output. */
export function secondsOf(out: string): Map<string, number> {
  return new Map(
    [...out.matchAll(/^Demo story: ([^:\n]+): .*\(([\d.]+) s\)$/gm)].map(
      (m) => [m[1]!, Number(m[2])] as [string, number],
    ),
  );
}

/**
 * The most `pay` or `time` may take against `people` in the same run. A slow machine slows all three,
 * so the ratios move far less than the seconds: 2.7 to 3.7 and 1.8 to 2.4 while the whole story ranged
 * from 84 to 187 s, growing and on different machines. This sees what a statement budget cannot: work
 * that sends no statements (encryption, the pay engine, drawing PDFs).
 */
export const MOST_TO_PEOPLE = 5;

/** How long `pay` and `time` took against `people`, from a release's output. */
export function ratiosOf(out: string): { key: string; ratio: number }[] {
  const seconds = secondsOf(out);
  return ['pay', 'time'].map((key) => ({
    key,
    ratio: (seconds.get(key) ?? NaN) / (seconds.get('people') ?? NaN),
  }));
}

export const ratioText = (out: string): string =>
  ratiosOf(out)
    .map((r) => `${r.key} to people ${r.ratio.toFixed(2)}`)
    .join(', ');
