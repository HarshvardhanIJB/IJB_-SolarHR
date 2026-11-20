import { test as setup } from '@playwright/test';
import { closeOrgDb } from '../org/db';
import { signInAs } from '../org/session';
import { PIPELINE_HR_STATE } from './env';
import {
  applicationIdOf,
  closePipelineDb,
  DEMO,
  demoOpeningId,
  readResume,
  restorePipelineData,
  seedDemoCandidates,
} from './support';

/**
 * Starts the pipeline tests from the demo data: the demo opening with seven invented candidates in
 * their stages (one tagged, one with a note and a message, one rejected with a reason), resume
 * reading switched on with one resume already read by the fake extractor. Signs in the HR
 * administrator the screen checks share and warms the routes.
 */
setup('restore the demo data, sign in and warm the routes', async ({ context, baseURL }) => {
  setup.setTimeout(420_000);
  await restorePipelineData();
  await seedDemoCandidates();
  await readResume(await applicationIdOf(DEMO[0]!.phone));
  const openingId = await demoOpeningId();
  await closePipelineDb();

  await signInAs(context, baseURL!, 'Hana Demo-Pipeline', ['hr_admin']);
  await closeOrgDb();
  await context.storageState({ path: PIPELINE_HR_STATE });

  const page = await context.newPage();
  for (const path of [
    `/staff/hiring/openings/${openingId}/pipeline`,
    '/staff/hiring/candidates',
    '/staff/hiring/talent-pool',
    '/staff/hiring/pipeline-settings',
    '/staff/hiring/openings',
  ]) {
    await page.goto(path, { waitUntil: 'networkidle' });
  }
  await page.close();
});
