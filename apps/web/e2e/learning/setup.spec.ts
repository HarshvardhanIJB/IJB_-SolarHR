import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { test as setup } from '@playwright/test';
import { closeOrgDb } from '../org/db';
import { signInAs } from '../org/session';
import { ASHA_STATE, BALA_STATE, HR_STATE, IDS_FILE, LEAD_STATE, PEOPLE } from './env';
import { closeLearningDb, createLearningStory, removeLearningData } from './support';

/**
 * Starts the learning browser tests from nothing of this package's: removes what an earlier run
 * made, signs in a team lead, two technicians and an HR administrator, and makes the story.
 */
const own = (baseURL: string) => {
  const [a, b, c] = randomBytes(3);
  return { baseURL, extraHTTPHeaders: { 'x-forwarded-for': `10.${a}.${b}.${(c! % 250) + 1}` } };
};

setup('remove earlier data, sign in and make the story', async ({ browser, baseURL }) => {
  setup.setTimeout(300_000);
  mkdirSync(dirname(LEAD_STATE), { recursive: true });
  await removeLearningData();

  const staff: Record<string, { id: string }> = {};
  for (const [state, name, roles, key] of [
    [LEAD_STATE, PEOPLE.lead, ['hiring_manager', 'employee'], 'lead'],
    [ASHA_STATE, PEOPLE.asha, ['employee'], 'asha'],
    [BALA_STATE, PEOPLE.bala, ['employee'], 'bala'],
    [HR_STATE, PEOPLE.hr, ['hr_admin', 'employee'], 'hr'],
  ] as const) {
    const context = await browser.newContext(own(baseURL!));
    staff[key] = await signInAs(context, baseURL!, name, [...roles]);
    await context.storageState({ path: state });
    await context.close();
  }
  const ids = await createLearningStory({
    lead: staff.lead!.id,
    asha: staff.asha!.id,
    bala: staff.bala!.id,
    hr: staff.hr!.id,
  });
  writeFileSync(IDS_FILE, JSON.stringify(ids));
  await closeLearningDb();
  await closeOrgDb();
});
