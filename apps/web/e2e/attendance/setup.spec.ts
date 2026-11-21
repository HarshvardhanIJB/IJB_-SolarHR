import { test as setup } from '@playwright/test';
import { signInAs } from '../org/session';
import { EMPLOYEE_STATE, HR_STATE, MANAGER_STATE, SCREEN_NOW } from './env';
import { setServerClock } from './clock';
import {
  closeAttendanceDb,
  linkLoginToSeat,
  requestDemoCorrection,
  resetAttendanceData,
  seedDemoDays,
} from './db';

/**
 * Starts the attendance browser tests from the demo seed: restores permissions, the policy, shifts
 * and the default roster, makes a few weeks of invented punches, and signs in an HR administrator,
 * a manager linked to the engineering head's seat and an employee linked to the engineer's seat.
 * The server's attendance clock is fixed so screens never depend on the day they run.
 */
setup('reset attendance data and sign in', async ({ browser, baseURL }) => {
  setup.setTimeout(240_000);
  setServerClock(SCREEN_NOW);
  await resetAttendanceData();

  const hr = await browser.newContext({ baseURL: baseURL! });
  await signInAs(hr, baseURL!, 'Ravi Demo-Admin', ['hr_admin']);
  await hr.storageState({ path: HR_STATE });
  await hr.close();

  let employeeId = '';
  for (const [state, name, role, seat] of [
    [MANAGER_STATE, 'Farhan Demo-Sheikh', 'hiring_manager', 'POS-0004'],
    [EMPLOYEE_STATE, 'Sameer Demo-Patil', 'employee', 'POS-0005'],
  ] as const) {
    const context = await browser.newContext({ baseURL: baseURL! });
    const staff = await signInAs(context, baseURL!, name, [role]);
    await linkLoginToSeat(staff.id, seat);
    if (seat === 'POS-0005') employeeId = staff.id;
    await context.storageState({ path: state });
    await context.close();
  }
  await seedDemoDays();
  await requestDemoCorrection(employeeId);
  await closeAttendanceDb();
});
