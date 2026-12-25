import '../../../../../scripts/assert-node.mjs';
import { findOrgIdBySlug, getEnv, isDemoDatabase } from '@solarhr/core';
import { createDb } from '@solarhr/db';
import pg from 'pg';
import { countStatements } from './statements';
import { runStory } from './story';

/*
 * `pnpm demo:story` (root) and the release step's last part: the demo story on a demo database.
 * Refuses unless DEMO_MODE=true and the database carries the demo marker; with DEMO_STORY=false it
 * does nothing. Exit 0 when every chapter reported, 2 when one or more failed (the release step goes
 * on and says so), 1 when it refused or could not start.
 */

try {
  process.loadEnvFile('../../../.env');
} catch {
  // No .env file: development defaults apply.
}

const env = getEnv();
if (!env.DEMO_MODE) {
  console.error('Demo story: refused: DEMO_MODE is not true. Nothing was changed.');
  process.exit(1);
}
if (process.env['DEMO_STORY'] === 'false') {
  console.info('Demo story: switched off (DEMO_STORY=false)');
  process.exit(0);
}

const statements = process.env['DEMO_STORY_STATEMENTS'] === 'true' ? countStatements() : undefined;
const client = createDb(env.DATABASE_URL, { max: 2 });
// One story at a time: a session-level advisory lock on a connection of its own, held to the end.
const lock = new pg.Client({ connectionString: env.DATABASE_URL });
let code = 0;
try {
  await lock.connect();
  const held = await lock.query<{ ok: boolean }>(
    `select pg_try_advisory_lock(hashtext('solarhr-demo-story')) as ok`,
  );
  if (!held.rows[0]?.ok) {
    console.info('Demo story: another story run is in progress; this one does nothing.');
  } else if (!(await isDemoDatabase(client.db))) {
    console.error(
      'Demo story: refused: this database is not marked as a demo database. Nothing was changed.',
    );
    code = 1;
  } else {
    await findOrgIdBySlug(client.db, env.AUTH_ORG_SLUG);
    const result = await runStory(client.db, {
      orgSlug: env.AUTH_ORG_SLUG,
      ...(statements ? { statements } : {}),
      warn: (line, error) => {
        console.warn(line);
        if (error && process.env['DEMO_STORY_DEBUG'] === 'true') console.warn(error);
      },
    });
    const failed = result.chapters.filter((c) => c.outcome !== 'done');
    console.info(
      `Demo story: ${result.chapters.length - failed.length} of ${result.chapters.length} chapters done in ${(result.ms / 1000).toFixed(1)} s`,
    );
    if (failed.length > 0) code = 2;
  }
} catch (error) {
  console.error('Demo story: stopped:', (error as Error).message);
  code = 1;
} finally {
  await client.close();
  await lock.end().catch(() => undefined);
}
process.exit(code);
