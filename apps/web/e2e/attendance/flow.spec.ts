import type { Browser, BrowserContext, Page } from '@playwright/test';
import { expect, test } from '../auth/fixtures';
import { setServerClockIst } from './clock';
import { closeAttendanceDb, resetAttendanceData } from './db';
import { EMPLOYEE_STATE, MANAGER_STATE } from './env';

/*
 * The story, told with a fixed server clock instead of waiting: an employee punches in and out on
 * a phone-sized screen, the day shows its status with the rule that decided it, a late arrival
 * beyond grace is marked, a missed punch is corrected by a request the reporting manager approves
 * (the person who asked cannot), the manager's team view shows the corrected day, and work on a
 * weekly off raises a claim that the manager approves. The data is restored first and the invented
 * people are the demo staff.
 */

test.afterAll(async () => {
  await closeAttendanceDb();
});

async function open(page: Page, path: string) {
  await page.goto(path);
  await page.locator('html[data-hydrated]').waitFor({ state: 'attached' });
}

async function phone(
  browser: Browser,
  baseURL: string,
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({
    baseURL,
    storageState: EMPLOYEE_STATE,
    viewport: { width: 360, height: 780 },
    hasTouch: true,
    reducedMotion: 'reduce',
  });
  return { context, page: await context.newPage() };
}

async function desktop(
  browser: Browser,
  baseURL: string,
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({
    baseURL,
    storageState: MANAGER_STATE,
    viewport: { width: 1440, height: 900 },
    reducedMotion: 'reduce',
  });
  return { context, page: await context.newPage() };
}

test('punch on a phone, late by the rule, a corrected missed punch, the manager’s view, and a weekly-off claim', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(300_000);
  await resetAttendanceData();
  const { context: employeeContext, page } = await phone(browser, baseURL!);
  const { context: managerContext, page: manager } = await desktop(browser, baseURL!);

  // Sunday 22 November: a weekly off. The employee works five hours.
  setServerClockIst('2026-11-22', '10:00');
  await open(page, '/staff/attendance');
  await expect(page.getByRole('heading', { name: 'Ready to start?' })).toBeVisible();
  await page.getByTestId('punch-button').click();
  await expect(page.getByText('Punched in at 10:00')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'You are in' })).toBeVisible();
  setServerClockIst('2026-11-22', '15:00');
  await open(page, '/staff/attendance');
  await page.getByTestId('punch-button').click();
  await expect(page.getByText('Punched out at 15:00')).toBeVisible();

  // Monday 23 November: arrives 20 minutes after the start, beyond the grace for the grade.
  setServerClockIst('2026-11-23', '09:20');
  await open(page, '/staff/attendance');
  await page.getByTestId('punch-button').click();
  await expect(page.getByText('Punched in at 09:20')).toBeVisible();
  setServerClockIst('2026-11-23', '18:05');
  await open(page, '/staff/attendance');
  await expect(page.getByTestId('punch-state')).toContainText('Working since 09:20');
  await page.getByTestId('punch-button').click();
  await expect(page.getByText('Punched out at 18:05')).toBeVisible();

  // The day sheet says what the status is and why.
  await page.locator('[data-day="2026-11-23"] button').first().click();
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByText('Present', { exact: true }).first()).toBeVisible();
  await expect(sheet.getByText('Late', { exact: true }).first()).toBeVisible();
  const why = sheet.getByTestId('explanation');
  await expect(why).toContainText('Arrived 20 minutes after the shift start');
  await expect(why).toContainText('The grace for the grade is 15 minutes');
  await expect(why).toContainText('attendance_policy:demo:1');
  await page.keyboard.press('Escape');

  // Tuesday 24 November: the employee forgets to punch in; the evening press becomes a check-in.
  setServerClockIst('2026-11-24', '18:00');
  await open(page, '/staff/attendance');
  await page.getByTestId('punch-button').click();
  await expect(page.getByText('Punched in at 18:00')).toBeVisible();

  // Wednesday: asks for a correction with both times and a reason.
  setServerClockIst('2026-11-25', '10:00');
  await open(page, '/staff/attendance');
  await page.locator('[data-day="2026-11-24"] button').first().click();
  // The person is told the last day they can ask: thirty days after the day itself.
  await expect(page.getByTestId('correction-until')).toContainText('24 December 2026');
  await page.getByTestId('ask-correction').click();
  const form = page.getByRole('form', { name: 'Ask for a correction' });
  await form.getByLabel('Check-in time').fill('09:05');
  await form.getByLabel('Check-out time').fill('18:01');
  await form.getByLabel('Reason').fill('Forgot to punch in at the gate');
  await page.getByTestId('send-correction').click();
  await expect(page.getByText('Correction requested. Your manager will decide.')).toBeVisible();

  // The person who asked cannot decide it.
  await open(page, '/staff/attendance/regularisations');
  await expect(
    page
      .getByText(/24 Nov · A punch I missed/)
      .locator('visible=true')
      .first(),
  ).toBeVisible();
  await expect(page.getByText('Needs your decision')).toHaveCount(0);

  // The reporting manager approves it.
  await open(manager, '/staff/attendance/regularisations');
  await expect(
    manager.getByText('Needs your decision').locator('visible=true').first(),
  ).toBeVisible();
  await manager
    .getByRole('row', { name: /Sameer Demo-Patil/ })
    .locator('visible=true')
    .first()
    .click();
  await manager.getByRole('button', { name: /^Approve/ }).click();
  await expect(
    manager.getByText('Approved', { exact: true }).locator('visible=true').first(),
  ).toBeVisible();

  // The manager's team view shows the corrected day.
  await open(manager, '/staff/attendance/team');
  const cell = manager.getByRole('button', {
    name: /Sameer Demo-Patil, Tuesday, 24 November 2026, Present/,
  });
  await expect(cell).toBeVisible();
  await cell.click();
  await expect(manager.getByRole('dialog').getByText('Corrected', { exact: true })).toBeVisible();
  await expect(manager.getByRole('dialog').getByText('Checked in').first()).toBeVisible();
  await manager.keyboard.press('Escape');

  // Work on the weekly off raised a claim; the manager approves it.
  await open(manager, '/staff/attendance/holiday-work');
  await expect(
    manager.getByText('Compensatory day off').locator('visible=true').first(),
  ).toBeVisible();
  await manager
    .getByRole('row', { name: /Sameer Demo-Patil/ })
    .locator('visible=true')
    .first()
    .click();
  await manager.getByRole('button', { name: /^Approve/ }).click();
  await expect(
    manager.getByText('Approved', { exact: true }).locator('visible=true').first(),
  ).toBeVisible();

  // The employee sees the claim decided on that day.
  await open(page, '/staff/attendance');
  await page.locator('[data-day="2026-11-22"] button').first().click();
  await expect(page.getByRole('dialog').getByText('Holiday work claim')).toBeVisible();
  await expect(page.getByRole('dialog').getByText('Approved', { exact: true })).toBeVisible();

  await employeeContext.close();
  await managerContext.close();
});
