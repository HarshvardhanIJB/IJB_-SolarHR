import type { Locator, Page } from '@playwright/test';
import { expect, test } from '../auth/fixtures';
import { restoreServerClock, setServerClockIst } from './clock';
import { closeAttendanceDb, resetAttendanceData } from './db';
import { EMPLOYEE_STATE, MANAGER_STATE } from './env';
import { skipToContent } from '../shared/skip-link';

/*
 * The attendance paths with the keyboard alone: punch, open a day from the calendar, ask for a
 * correction, and (as a manager) open a day from the team grid. Focus is always visible and
 * returns where it came from; Escape closes the sheet.
 */

test.afterAll(async () => {
  // The last attendance project: the clock goes back as the first one found it.
  restoreServerClock();
  await closeAttendanceDb();
});

test.beforeAll(async () => {
  await resetAttendanceData();
});

/**
 * Escape closes the sheet. The close button shows its shortcut tooltip while focused, and that
 * tooltip is the first layer Escape dismisses, so a second press closes the sheet itself.
 */
async function closeSheet(page: Page) {
  await expect(async () => {
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 1_500 });
  }).toPass({ timeout: 15_000 });
}

async function tabTo(page: Page, target: Locator) {
  for (let i = 0; i < 60; i += 1) {
    if (await target.evaluate((node) => node === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  await expect(target).toBeFocused();
}

test.describe('an employee', () => {
  test.use({ storageState: EMPLOYEE_STATE });

  test('punches, opens a day and asks for a correction without a mouse', async ({ page }) => {
    test.setTimeout(180_000);
    setServerClockIst('2026-11-23', '09:05');
    await page.goto('/staff/attendance');
    await page.locator('html[data-hydrated]').waitFor({ state: 'attached' });
    const punch = page.getByTestId('punch-button');
    await skipToContent(page);
    await tabTo(page, punch);
    await page.keyboard.press('Enter');
    await expect(page.getByText('Punched in at 09:05')).toBeVisible();

    // The calendar is one tab stop; arrows move between days; Enter opens the day.
    const day = page.locator('[data-day="2026-11-23"]');
    await tabTo(page, day);
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    const sheet = page.getByRole('dialog');
    await expect(sheet.getByRole('heading', { name: 'Tuesday, 24 November 2026' })).toBeVisible();
    await closeSheet(page);
    await expect(page.locator('[data-day="2026-11-24"]')).toBeFocused();

    // Evening: forgot to punch out. Ask for a correction for Monday, from the button through the form.
    setServerClockIst('2026-11-23', '19:00');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog')).toBeVisible();
    await tabTo(page, page.getByTestId('ask-correction'));
    await page.keyboard.press('Enter');
    const form = page.getByRole('form', { name: 'Ask for a correction' });
    await tabTo(page, form.getByLabel('Check-out time'));
    await page.keyboard.type('1800');
    await tabTo(page, form.getByLabel('Reason'));
    await page.keyboard.type('The tablet at the gate was off');
    await tabTo(page, page.getByTestId('send-correction'));
    await page.keyboard.press('Enter');
    await expect(page.getByText('Correction requested. Your manager will decide.')).toBeVisible();
  });
});

test.describe('a manager', () => {
  test.use({ storageState: MANAGER_STATE });

  test('opens a day from the team grid with the keyboard', async ({ page }) => {
    test.setTimeout(180_000);
    setServerClockIst('2026-11-23', '12:00');
    await page.goto('/staff/attendance/team');
    await page.locator('html[data-hydrated]').waitFor({ state: 'attached' });
    const cell = page.getByRole('button', { name: /Sameer Demo-Patil, Monday, 23 November 2026/ });
    await skipToContent(page);
    await tabTo(page, cell);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog').getByText('Why this status')).toBeVisible();
    await closeSheet(page);
    await expect(cell).toBeFocused();
  });
});
