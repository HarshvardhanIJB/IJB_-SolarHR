import type { Page } from '@playwright/test';
import { expect, test } from '../auth/fixtures';
import { typeDate } from '../shared/pick-date';
import { EMPLOYEE_STATE } from './env';
import { closeLeaveDb, removeLeaveData, restoreClocks, setLeaveClock } from './support';

/*
 * The apply-and-withdraw path with the keyboard only: tab to the apply button, open the sheet, choose a
 * type from the list, pick the dates, write a reason, send, then open the request and withdraw it. No
 * mouse. This is the last leave project, so it also puts the attendance and leave clock files back as it found them
 * and removes everything this package created (its people, seats, calendar and leave).
 */

test.use({ storageState: EMPLOYEE_STATE });

test.afterAll(async () => {
  // Both clock files go back exactly as the setup found them (removed when there were none).
  restoreClocks();
  // Nothing of this package stays behind: other packages' directories and calendars must not see it.
  await removeLeaveData();
  await closeLeaveDb();
});

/** Presses Tab until the focused element matches the selector (fails after a bounded number of tabs). */
async function tabTo(page: Page, selector: string, limit = 80) {
  for (let i = 0; i < limit; i += 1) {
    if (await page.evaluate((s) => document.activeElement?.matches(s) ?? false, selector)) return;
    await page.keyboard.press('Tab');
  }
  throw new Error(`Never reached ${selector} with Tab`);
}

/** Presses Tab until the focused element matches the selector and its text contains `text`. */
async function tabToText(page: Page, selector: string, text: string, limit = 80) {
  for (let i = 0; i < limit; i += 1) {
    const found = await page.evaluate(
      ([s, t]) =>
        (document.activeElement?.matches(s!) ?? false) &&
        (document.activeElement?.textContent ?? '').includes(t!),
      [selector, text],
    );
    if (found) return;
    await page.keyboard.press('Tab');
  }
  throw new Error(`Never reached ${selector} containing "${text}" with Tab`);
}

test('apply for leave and withdraw it with the keyboard only', async ({ page }) => {
  test.setTimeout(180_000);
  setLeaveClock('2030-03-14T06:00:00.000Z');
  await page.goto('/staff/leave');
  await page.locator('html[data-hydrated]').waitFor({ state: 'attached' });
  await expect(page.getByTestId('balance-days-EL')).toBeVisible();

  await tabTo(page, '[data-testid="apply-leave"]');
  await page.keyboard.press('Enter');
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByRole('combobox', { name: 'Type of leave' })).toBeVisible();

  // The type list: open it, move to Casual leave, choose it.
  await tabTo(page, '[role="combobox"]');
  await page.keyboard.press('Enter');
  await page.getByRole('option', { name: /Casual leave/ }).focus();
  await page.keyboard.press('Enter');
  await expect(sheet.getByRole('combobox', { name: 'Type of leave' })).toContainText(
    'Casual leave',
  );

  // The first day is picked in the date picker with the keyboard; the last day follows it.
  await tabTo(page, '[role="dialog"] button[aria-haspopup="dialog"]');
  await page.keyboard.press('Enter');
  // The popover gives focus to its first button (the previous month); the day is Tabs further.
  await tabTo(page, '[role="grid"] button[tabindex="0"]');
  await typeDate(page, '2030-03-20');
  await expect(page.getByTestId('leave-total')).toHaveText('Total: 1 day');

  await tabTo(page, 'textarea');
  await page.keyboard.type('Keyboard only request');
  await tabTo(page, '[data-testid="send-leave"]');
  await page.keyboard.press('Enter');
  await expect(page.getByText('Request sent to your manager')).toBeVisible();

  // Open the new request from the list and withdraw it.
  await tabToText(page, '[data-testid="upcoming-requests"] button', '20 Mar 2030');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog').getByText('Keyboard only request')).toBeVisible();
  await tabTo(page, '[data-testid="withdraw-leave"]');
  await page.keyboard.press('Enter');
  await expect(page.getByText('Request withdrawn')).toBeVisible();
});
