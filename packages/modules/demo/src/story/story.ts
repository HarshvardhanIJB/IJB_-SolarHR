// Registers offboarding's clearance gate in front of final settlements: without any gate the
// settlements service lets nothing go forward (as the web server and the worker require it too).
import '@solarhr/module-offboarding';
import { assertDemoDatabase, businessDate, DEMO_ORG_ID, findOrgIdBySlug } from '@solarhr/core';
import { eq } from '@solarhr/db/orm';
import { orgs, type Database } from '@solarhr/db';
import { realClockIsOn, resetStoryTime, StoryClock, storyToday } from './clock';
import { StoryContext, Tally } from './context';
import { CHAPTERS, type Chapter } from './chapters';

/*
 * The demo story: ordered chapters that give the invented organisation a history (people, time, pay,
 * hiring, money in and out, things and records) and leave every demo role work waiting. Runs only
 * on a database marked as a demo (checked first, before anything is read or written).
 *
 * Each chapter is idempotent (stable keys, existence checks: a second run adds nothing), logs one line
 * ("Demo story: attendance: 3 periods kept, 12 days added"), and a failed chapter is reported and does
 * not stop the chapters that do not depend on it. A chapter never updates or deletes a row the story did
 * not create; where a reviewer changed something it depends on, it skips that part and says so.
 */

export type ChapterOutcome = 'done' | 'failed' | 'not_run';

export interface ChapterResult {
  key: string;
  outcome: ChapterOutcome;
  line: string;
  skipped: string[];
  ms: number;
  /** Statements sent to the database, when they are counted (StoryOptions.statements). */
  statements?: number;
}

export interface StoryResult {
  today: string;
  chapters: ChapterResult[];
  ms: number;
}

export interface StoryOptions {
  /** Organisation slug (AUTH_ORG_SLUG). */
  orgSlug: string;
  /** Pins today (YYYY-MM-DD); default DEMO_STORY_TODAY, else the organisation's date. */
  today?: string;
  /** Only these chapters (and nothing they depend on is run for them). Tests. */
  only?: string[];
  /** Reads a running count of database statements; each chapter's share is then logged (tests). */
  statements?: () => number;
  log?: (line: string) => void;
  warn?: (line: string, error?: unknown) => void;
}

export async function runStory(db: Database, options: StoryOptions): Promise<StoryResult> {
  await assertDemoDatabase(db);
  const started = Date.now();
  const log = options.log ?? ((line: string) => console.info(line));
  const warn = options.warn ?? ((line: string) => console.warn(line));
  const orgId = await findOrgIdBySlug(db, options.orgSlug);
  // Only the demo organisation, and only when it is the database's only one.
  const all = await db.select({ id: orgs.id }).from(orgs);
  if (orgId !== DEMO_ORG_ID || all.length !== 1)
    throw new Error('the demo story runs only on the demo organisation, alone in its database');
  const [org] = await db.select({ timezone: orgs.timezone }).from(orgs).where(eq(orgs.id, orgId));
  const timeZone = org?.timezone ?? 'Asia/Kolkata';
  const today = options.today ?? storyToday(timeZone);
  // A date ahead of the real one is for tests and local runs that draw PDFs themselves only: the
  // hosted site never sets DEMO_STORY_TODAY or DEMO_STORY_RENDER.
  if (today > businessDate(timeZone) && process.env['DEMO_STORY_RENDER'] !== 'true')
    throw new Error(
      `DEMO_STORY_TODAY ${today} is later than today; allowed only with DEMO_STORY_RENDER=true (tests and local runs)`,
    );
  const clock = new StoryClock(timeZone, today);
  const ctx = new StoryContext(db, orgId, clock);
  log(`Demo story: today is ${clock.today} (${timeZone})`);

  const results: ChapterResult[] = [];
  const outcome = new Map<string, ChapterOutcome>();
  const chapters: Chapter[] = options.only
    ? CHAPTERS.filter((c) => options.only!.includes(c.key))
    : CHAPTERS;
  for (const chapter of chapters) {
    const t0 = Date.now();
    const missing = chapter.dependsOn.filter((key) => !options.only && outcome.get(key) !== 'done');
    if (missing.length > 0) {
      const line = `not run: it needs ${missing.join(', ')}, which did not finish`;
      warn(`Demo story: ${chapter.key}: ${line}`);
      outcome.set(chapter.key, 'not_run');
      results.push({ key: chapter.key, outcome: 'not_run', line, skipped: [], ms: 0 });
      continue;
    }
    const tally = new Tally();
    const sent = options.statements?.() ?? 0;
    try {
      await chapter.run(ctx, tally);
      const line = tally.line(chapter.order);
      log(`Demo story: ${chapter.key}: ${line} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
      const slow = [...tally.spent].filter(([, ms]) => ms >= 500).sort((a, b) => b[1] - a[1]);
      if (slow.length > 0)
        log(
          `Demo story: steps of ${chapter.key}: ${slow.map(([step, ms]) => `${step} ${(ms / 1000).toFixed(1)}`).join(', ')}`,
        );
      for (const skip of tally.skipped) log(`Demo story: ${chapter.key}: skipped ${skip}`);
      outcome.set(chapter.key, 'done');
      results.push({
        key: chapter.key,
        outcome: 'done',
        line,
        skipped: tally.skipped,
        ms: Date.now() - t0,
      });
    } catch (error) {
      const name = (error as { name?: string }).name ?? 'Error';
      const message = (error as { message?: string }).message ?? '';
      const line = `FAILED (continuing): ${name}: ${message}`.slice(0, 400);
      warn(`Demo story: ${chapter.key}: ${line}`, error);
      outcome.set(chapter.key, 'failed');
      results.push({
        key: chapter.key,
        outcome: 'failed',
        line,
        skipped: tally.skipped,
        ms: Date.now() - t0,
      });
    } finally {
      if (options.statements) results.at(-1)!.statements = options.statements() - sent;
      clock.pin(null);
      resetStoryTime();
      ctx.forgetActors();
    }
  }
  if (options.statements)
    log(
      `Demo story: statements: ${results.map((r) => `${r.key} ${r.statements ?? 0}`).join(', ')}`,
    );
  log(`Demo story: clock: ${realClockIsOn() ? 'the real clock is back' : 'STILL SHIFTED'}`);
  return { today: clock.today, chapters: results, ms: Date.now() - started };
}
