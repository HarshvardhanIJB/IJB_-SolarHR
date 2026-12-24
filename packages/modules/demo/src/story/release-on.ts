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
    },
    timeout: 900_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  return { status: result.status, out: `${result.stdout}\n${result.stderr}` };
}
