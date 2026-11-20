import { test as setup } from '@playwright/test';
import { signInAs } from '../org/session';
import { EMPLOYEE_STATE, HR2_STATE, HR_STATE, MANAGER_STATE } from './env';
import { closePeopleDb, linkLoginToSeat, resetPeopleData } from './db';

/**
 * Starts the employee-records browser tests from the demo seed (see playwright.config.ts) and
 * signs in the users the screen checks share: an HR administrator, a manager linked to the
 * engineering head's seat and an employee linked to the engineer's seat. Sessions are saved.
 */
setup('reset people data and sign in', async ({ browser, baseURL }) => {
  setup.setTimeout(180_000);
  await resetPeopleData();

  const hr = await browser.newContext({ baseURL: baseURL! });
  await signInAs(hr, baseURL!, 'Ravi Demo-Admin', ['hr_admin']);
  await hr.storageState({ path: HR_STATE });
  await hr.close();
  // Created before any change is proposed, so they are assigned as an approver of it.
  const approver = await browser.newContext({ baseURL: baseURL! });
  await signInAs(approver, baseURL!, 'Priya Demo-Approver', ['hr_admin']);
  await approver.storageState({ path: HR2_STATE });
  await approver.close();

  for (const [state, name, role, seat] of [
    [MANAGER_STATE, 'Farhan Demo-Sheikh', 'hiring_manager', 'POS-0004'],
    [EMPLOYEE_STATE, 'Sameer Demo-Patil', 'employee', 'POS-0005'],
  ] as const) {
    const context = await browser.newContext({ baseURL: baseURL! });
    const staff = await signInAs(context, baseURL!, name, [role]);
    await linkLoginToSeat(staff.id, seat);
    await context.storageState({ path: state });
    await context.close();
  }
  await closePeopleDb();
});
