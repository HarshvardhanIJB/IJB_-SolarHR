import type { Locator, Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { expect, test } from '../auth/fixtures';
import { skipToContent } from '../shared/skip-link';
import type { Ids } from './db';
import { HR_STATE, IDS_FILE } from './env';

/*
 * The day codes, the late review and the muster layout with the keyboard alone: reach the controls,
 * open and leave a sheet with focus going back where it came from, add and remove a column. Nothing
 * is saved, so the story that runs next finds everything as the setup left it.
 */

const ids = (): Ids => JSON.parse(readFileSync(IDS_FILE, 'utf8')) as Ids;

test.use({ storageState: HR_STATE });
test.describe.configure({ mode: 'serial' });

async function tabTo(page: Page, target: Locator) {
  for (let i = 0; i < 150; i += 1) {
    if (await target.evaluate((node) => node === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  await expect(target).toBeFocused();
}

async function open(page: Page, path: string) {
  await page.goto(path);
  await page.locator('html[data-hydrated]').waitFor({ state: 'attached' });
  await skipToContent(page);
}

test('reaches the code of a day and the save button', async ({ page }) => {
  await open(page, '/staff/attendance/codes');
  const code = page.getByLabel('Code for Present');
  await expect(code).toBeEnabled();
  await tabTo(page, code);
  await tabTo(page, page.getByTestId('save-codes'));
});

test('opens a deduction’s reason and leaves it, with focus back on the button', async ({
  page,
}) => {
  await open(page, '/staff/attendance/late');
  const previous = page.getByRole('button', { name: 'Previous month' });
  await expect(previous).toBeEnabled();
  await tabTo(page, previous);
  await page.keyboard.press('Enter');
  const person = page.getByTestId('late-person').filter({ hasText: ids().personName });
  const dismiss = person.getByTestId('dismiss-deduction');
  await expect(dismiss).toBeVisible();
  await tabTo(page, dismiss);
  await page.keyboard.press('Enter');
  const sheet = page.getByRole('dialog');
  await tabTo(page, sheet.getByLabel('Why it should not be taken'));
  await page.keyboard.type('Only looking.');
  // The close button's shortcut tooltip, where focused, takes the first Escape.
  await expect(async () => {
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0, { timeout: 1_500 });
  }).toPass({ timeout: 15_000 });
  await expect(dismiss).toBeFocused();
  await expect(person.getByTestId('late-deduction')).toHaveAttribute('data-status', 'proposed');
});

test('adds a column to the muster layout and takes it off again', async ({ page }) => {
  await open(page, '/staff/compliance/muster/design');
  const columns = page.getByTestId('muster-column');
  await expect(columns.first()).toBeVisible();
  const before = await columns.count();
  const add = page.getByRole('combobox', { name: 'Add a column' });
  await tabTo(page, add);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('listbox')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(columns).toHaveCount(before + 1);
  const remove = page.getByRole('button', { name: `Remove column ${before + 1}` });
  await tabTo(page, remove);
  await page.keyboard.press('Enter');
  await expect(columns).toHaveCount(before);
});
