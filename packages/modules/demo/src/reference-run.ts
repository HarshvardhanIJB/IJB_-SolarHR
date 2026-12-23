import '../../../../scripts/assert-node.mjs';
import { getEnv } from '@solarhr/core';
import { createDb } from '@solarhr/db';
import { realReleaseLines, realSiteRelease } from './real-site';

/* The real-site release step's reference data (one process, run by release-run.ts). */

const env = getEnv();
const client = createDb(env.DATABASE_URL, { max: 2 });
try {
  const outcome = await realSiteRelease(client.db, {
    slug: env.AUTH_ORG_SLUG,
    setupCodeSet: Boolean(env.SETUP_CODE),
  });
  const lines = realReleaseLines(outcome);
  for (const line of lines.info) console.info(line);
  for (const line of lines.warn) console.warn(line);
  if (outcome.status === 'wrong-slug') process.exitCode = 1;
} finally {
  await client.close();
}
