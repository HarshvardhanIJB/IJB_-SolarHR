import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { test as setup } from '@playwright/test';
import { signInAs } from '../org/session';
import { EMPLOYEE_STATE, HR2_STATE, HR_STATE, MANAGER_STATE, PEOPLE } from './env';
import {
  closeAllHomeDbs,
  createHomeData,
  pinClocks,
  removeHomeData,
  restoreHomeSeed,
} from './support';

/**
 * Starts the home browser tests from nothing of this package's: puts back the permissions and
 * workflows other packages' tests may have reset, removes what an earlier run made (by the package's
 * own seats and names), signs in two HR administrators (one proposes a change, the other decides it),
 * a manager (Lata) with three people reporting to her, and an employee (Asha), then creates their
 * seats, leave, corrections and the change. The server's attendance and leave clocks are fixed on
 * Friday 6 November 2026, 10:00 in India, so no screen depends on the day it is shot.
 */
const own = (baseURL: string) => {
  const [a, b, c] = randomBytes(3);
  return { baseURL, extraHTTPHeaders: { 'x-forwarded-for': `10.${a}.${b}.${(c! % 250) + 1}` } };
};

setup('remove earlier data, create the people and sign in', async ({ browser, baseURL }) => {
  setup.setTimeout(300_000);
  mkdirSync(dirname(HR_STATE), { recursive: true });
  pinClocks();
  // First what an earlier run made (the demo cycle seed would meet its entity), then the seeds.
  await removeHomeData();
  await restoreHomeSeed();

  const staff: Record<string, { id: string }> = {};
  for (const [state, name, roles, key] of [
    [HR_STATE, PEOPLE.hr, ['hr_admin', 'employee'], 'hr'],
    [HR2_STATE, PEOPLE.hr2, ['hr_admin', 'employee'], 'hr2'],
    [MANAGER_STATE, PEOPLE.lead, ['hiring_manager', 'employee'], 'lead'],
    [EMPLOYEE_STATE, PEOPLE.asha, ['employee', 'it_support'], 'asha'],
  ] as const) {
    const context = await browser.newContext(own(baseURL!));
    staff[key] = await signInAs(context, baseURL!, name, [...roles]);
    await context.storageState({ path: state });
    await context.close();
  }
  // Bala has a login too (the person is linked to it), never used in a browser.
  const balaContext = await browser.newContext(own(baseURL!));
  staff.bala = await signInAs(balaContext, baseURL!, PEOPLE.bala, ['employee']);
  await balaContext.close();

  await createHomeData({
    hr: staff.hr!.id,
    hr2: staff.hr2!.id,
    lead: staff.lead!.id,
    asha: staff.asha!.id,
    bala: staff.bala!.id,
  });
  await closeAllHomeDbs();
});
