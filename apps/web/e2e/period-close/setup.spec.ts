import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { test as setup } from '@playwright/test';
import { signInAs } from '../org/session';
import { closeOrgDb } from '../org/db';
import {
  DIRECTOR_STATE,
  EMPLOYEE_STATE,
  HEAD_STATE,
  HR2_STATE,
  HR_STATE,
  IDS_FILE,
  LEAD_STATE,
  PEOPLE,
} from './env';
import {
  closeCloseDb,
  createCloseData,
  pinClocks,
  removeCloseData,
  restoreCloseSeed,
} from './support';

/**
 * Starts the period-close browser tests from nothing of this package's: removes what an earlier run
 * made (by its own entity, seats and names), signs in two HR administrators (one prepares the close,
 * the other approves it), three managers and an employee, creates the team (a three-level line with a
 * vacant seat and a joiner), their worked days for 26 June to 25 July 2031 and the overtime to approve,
 * and fixes the servers' clocks (period close, attendance and leave) on Monday 28 July 2031.
 */
const own = (baseURL: string) => {
  const [a, b, c] = randomBytes(3);
  return { baseURL, extraHTTPHeaders: { 'x-forwarded-for': `10.${a}.${b}.${(c! % 250) + 1}` } };
};

setup('remove earlier data, create the team and sign in', async ({ browser, baseURL }) => {
  setup.setTimeout(300_000);
  mkdirSync(dirname(HR_STATE), { recursive: true });
  pinClocks();
  await removeCloseData();
  restoreCloseSeed();

  const staff: Record<string, { id: string }> = {};
  for (const [state, name, role, key] of [
    [HR_STATE, PEOPLE.hr, 'hr_admin', 'hr'],
    [HR2_STATE, PEOPLE.hr2, 'hr_admin', 'hr2'],
    [DIRECTOR_STATE, PEOPLE.director, 'hiring_manager', 'director'],
    [HEAD_STATE, PEOPLE.head, 'hiring_manager', 'head'],
    [LEAD_STATE, PEOPLE.lead, 'hiring_manager', 'lead'],
    [EMPLOYEE_STATE, PEOPLE.asha, 'employee', 'asha'],
  ] as const) {
    const context = await browser.newContext(own(baseURL!));
    staff[key] = await signInAs(context, baseURL!, name, [role]);
    await context.storageState({ path: state });
    await context.close();
  }

  const ids = await createCloseData({
    director: staff.director!.id,
    head: staff.head!.id,
    lead: staff.lead!.id,
    asha: staff.asha!.id,
    hr: staff.hr!.id,
    hr2: staff.hr2!.id,
  });
  writeFileSync(
    IDS_FILE,
    JSON.stringify({
      periodId: ids.periodId,
      previousId: ids.previousId,
      deepPeriodId: ids.deepPeriodId,
      nextId: ids.nextId,
      entityId: ids.fixture.entityId,
      persons: ids.fixture.persons,
      logins: ids.logins,
    }),
  );
  await closeCloseDb();
  await closeOrgDb();

  // Warm the routes so the first real visit does not wait for compilation.
  const warm = await browser.newContext({ ...own(baseURL!), storageState: HR_STATE });
  const page = await warm.newPage();
  for (const path of [
    '/staff/attendance/periods',
    `/staff/attendance/periods/${ids.periodId}`,
    `/staff/attendance/periods/${ids.periodId}/close`,
    `/staff/attendance/periods/${ids.periodId}/register`,
    '/staff/attendance/overtime',
    '/staff/attendance/verification',
    '/staff/attendance',
  ]) {
    await page.goto(path, { waitUntil: 'networkidle' });
  }
  await warm.close();
});
