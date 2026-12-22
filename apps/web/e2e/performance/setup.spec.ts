import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { test as setup } from '@playwright/test';
import { closeOrgDb, createOrgStaff } from '../org/db';
import { signInAs } from '../org/session';
import {
  PEOPLE,
  PERF_ASHA_STATE,
  PERF_BALA_STATE,
  PERF_EXEC_STATE,
  PERF_HR_STATE,
  PERF_IDS_FILE,
  PERF_LEAD_STATE,
} from './env';
import {
  closePerformanceDb,
  createPerformanceStory,
  pinServerClock,
  removePerformanceData,
  restoreSeeds,
} from './support';

/**
 * Starts the goals, reviews and feedback browser tests from nothing of this package's: removes what an
 * earlier run made (by its own entity, seats and names), signs in the people who use the browser (two
 * employees, a team lead, an HR administrator and an HR executive), makes the other logins of the story
 * (a director, a head and two more employees) without a browser, makes the team, the goals, an annual
 * cycle in calibration and a half-year cycle still open, and fixes the server's clock on Monday 3 May
 * 2027, 10:00 in India.
 */
const own = (baseURL: string) => {
  const [a, b, c] = randomBytes(3);
  return { baseURL, extraHTTPHeaders: { 'x-forwarded-for': `10.${a}.${b}.${(c! % 250) + 1}` } };
};

setup('remove earlier data, make the story and sign in', async ({ browser, baseURL }) => {
  setup.setTimeout(600_000);
  mkdirSync(dirname(PERF_ASHA_STATE), { recursive: true });
  pinServerClock();
  await removePerformanceData();
  restoreSeeds();

  const staff: Record<string, { id: string }> = {};
  for (const [state, name, roles, key] of [
    [PERF_ASHA_STATE, PEOPLE.asha, ['employee'], 'asha'],
    [PERF_BALA_STATE, PEOPLE.bala, ['employee'], 'bala'],
    [PERF_LEAD_STATE, PEOPLE.lead, ['hiring_manager', 'employee'], 'lead'],
    [PERF_HR_STATE, PEOPLE.hr, ['hr_admin', 'employee'], 'hr'],
    [PERF_EXEC_STATE, PEOPLE.hrExec, ['hr_executive', 'employee'], 'hrExec'],
  ] as const) {
    const context = await browser.newContext(own(baseURL!));
    staff[key] = await signInAs(context, baseURL!, name, [...roles]);
    await context.storageState({ path: state });
    await context.close();
  }
  // Logins used only through the services (never in a browser).
  for (const [name, roles, key] of [
    [PEOPLE.director, ['director', 'employee'], 'director'],
    [PEOPLE.head, ['hiring_manager', 'employee'], 'head'],
    [PEOPLE.chetan, ['employee'], 'chetan'],
    [PEOPLE.dev, ['employee'], 'dev'],
  ] as const) {
    staff[key] = await createOrgStaff(name, [...roles]);
  }

  const ids = await createPerformanceStory({
    director: staff.director!.id,
    head: staff.head!.id,
    lead: staff.lead!.id,
    asha: staff.asha!.id,
    bala: staff.bala!.id,
    chetan: staff.chetan!.id,
    dev: staff.dev!.id,
    hr: staff.hr!.id,
    hrExec: staff.hrExec!.id,
  });
  writeFileSync(PERF_IDS_FILE, JSON.stringify(ids));
  await closePerformanceDb();
  await closeOrgDb();
});
