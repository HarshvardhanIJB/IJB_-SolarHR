import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { test as setup } from '@playwright/test';
import { ATTENDANCE_CLOCK_FILE } from '../attendance/env';
import { closeOrgDb } from '../org/db';
import { signInAs } from '../org/session';
import {
  ATTENDANCE_CLOCK_BACKUP,
  EMPLOYEE_STATE,
  HR2_STATE,
  HR_STATE,
  MANAGER_STATE,
  NOW,
  PEOPLE,
} from './env';
import {
  closeLeaveDb,
  createExistingLeave,
  createLeaveData,
  recomputeAttendanceDays,
  removeLeaveData,
  restoreLeaveSeed,
  setLeaveClock,
} from './support';

/**
 * Starts the leave browser tests from nothing of this package's: removes what an earlier run made (by
 * the package's own seats and names), signs in two HR administrators (one makes a change, the other
 * approves it), a manager and an employee, and creates their seats and people, a published 2030
 * holiday calendar and the accrued leave. The server's leave clock is fixed on Thursday 14 March 2030
 * and so is attendance's, so screens never depend on the day they run.
 */
/** A context with its own client address, so the sign-ins of one setup never share a rate-limit bucket with anyone else's. */
const own = (baseURL: string) => {
  const [a, b, c] = randomBytes(3);
  return { baseURL, extraHTTPHeaders: { 'x-forwarded-for': `10.${a}.${b}.${(c! % 250) + 1}` } };
};

setup('remove earlier data, create the people and sign in', async ({ browser, baseURL }) => {
  setup.setTimeout(300_000);
  mkdirSync(dirname(HR_STATE), { recursive: true });
  // Attendance reads the same instant, so its calendar opens in March 2030 (put back by the last test).
  if (!existsSync(ATTENDANCE_CLOCK_BACKUP)) {
    writeFileSync(
      ATTENDANCE_CLOCK_BACKUP,
      existsSync(ATTENDANCE_CLOCK_FILE) ? readFileSync(ATTENDANCE_CLOCK_FILE, 'utf8') : '',
    );
  }
  writeFileSync(ATTENDANCE_CLOCK_FILE, NOW);
  setLeaveClock(NOW);
  await removeLeaveData();
  await restoreLeaveSeed();

  const staff: Record<string, { id: string }> = {};
  for (const [state, name, role, key] of [
    [HR_STATE, PEOPLE.hr, 'hr_admin', 'hr'],
    [HR2_STATE, PEOPLE.hr2, 'hr_admin', 'hr2'],
    [MANAGER_STATE, PEOPLE.manager, 'hiring_manager', 'manager'],
    [EMPLOYEE_STATE, PEOPLE.employee, 'employee', 'employee'],
  ] as const) {
    const context = await browser.newContext(own(baseURL!));
    staff[key] = await signInAs(context, baseURL!, name, [role]);
    await context.storageState({ path: state });
    await context.close();
  }
  // The second employee has a login too (the person is linked to it), never used in a browser.
  const otherContext = await browser.newContext(own(baseURL!));
  staff.other = await signInAs(otherContext, baseURL!, PEOPLE.other, ['employee']);
  await otherContext.close();

  const ids = await createLeaveData({
    manager: staff.manager!.id,
    employee: staff.employee!.id,
    other: staff.other!.id,
  });
  await createExistingLeave({
    employee: staff.employee!.id,
    other: staff.other!.id,
    manager: staff.manager!.id,
  });
  await recomputeAttendanceDays([ids.employeeId, ids.otherId]);
  writeFileSync(
    `${dirname(HR_STATE)}/ids.json`,
    JSON.stringify({
      ...ids,
      employeeUser: staff.employee!.id,
      managerUser: staff.manager!.id,
      hrUser: staff.hr!.id,
    }),
  );
  await closeLeaveDb();
  await closeOrgDb();

  // Warm the routes so the first real visit does not wait for compilation.
  const warm = await browser.newContext({ ...own(baseURL!), storageState: HR_STATE });
  const page = await warm.newPage();
  for (const path of [
    '/staff/leave',
    '/staff/leave/team',
    '/staff/leave/requests',
    '/staff/leave/holidays',
    '/staff/leave/types',
    '/staff/leave/balances',
    '/staff/leave/loss-of-pay',
    '/staff/attendance',
  ]) {
    await page.goto(path, { waitUntil: 'networkidle' });
  }
  await warm.close();
});
