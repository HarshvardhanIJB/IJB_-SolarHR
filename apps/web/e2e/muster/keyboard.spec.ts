import type { Locator, Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { expect, test } from '../auth/fixtures';
import { skipToContent } from '../shared/skip-link';
import type { Ids } from './db';
import { HR_STATE, IDS_FILE } from './env';

/*
 * The day codes, the layout editor with its preview and the late review with the keyboard alone, after
 * the flow has saved codes, a layout and one decision: change a code and save it, preview a layout and
 * add and remove a column, open a sheet and leave it with focus back where it was, and confirm the
 * remaining deductions with "Confirm all".
 */

const ids = (): Ids => JSON.parse(readFileSync(IDS_FILE, 'utf8')) as Ids;

test.use({ storageState: HR_STATE });
test.describe.configure({ mode: 'serial' });

async function tabTo(page: Page, target: Locator) {
  await expect(target).toBeEnabled();
  for (let i = 0; i < 200; i += 1) {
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

test('changes a day’s code and saves the set', async ({ page }) => {
  await open(page, '/staff/attendance/codes');
  const code = page.getByLabel('Code for Present');
  await expect(code).toHaveValue('PR');
  await tabTo(page, code);
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('PT');
  await tabTo(page, page.getByTestId('save-codes'));
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('code-versions')).toContainText('Version 2');
});

test('previews the layout, and adds a column and takes it off again', async ({ page }) => {
  test.setTimeout(180_000);
  await open(page, '/staff/compliance/muster/design');
  const columns = page.getByTestId('muster-column');
  await expect(columns.first()).toBeVisible();
  const before = await columns.count();
  await tabTo(page, page.getByTestId('preview-layout'));
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('muster-grid')).toContainText('P total');

  await open(page, '/staff/compliance/muster/design');
  await expect(columns).toHaveCount(before);
  await tabTo(page, page.getByRole('combobox', { name: 'Add a column' }));
  await page.keyboard.press('Enter');
  await expect(page.getByRole('listbox')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(columns).toHaveCount(before + 1);
  await tabTo(page, page.getByRole('button', { name: `Remove column ${before + 1}` }));
  await page.keyboard.press('Enter');
  await expect(columns).toHaveCount(before);
});

test('leaves a reason sheet with focus back, then confirms the rest at once', async ({ page }) => {
  await open(page, '/staff/attendance/late');
  await tabTo(page, page.getByRole('button', { name: 'Previous month' }));
  await page.keyboard.press('Enter');
  const [second] = ids().others;
  const person = page.getByTestId('late-person').filter({ hasText: second! });
  const dismiss = person.getByTestId('dismiss-deduction');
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

  await open(page, '/staff/attendance/late');
  await tabTo(page, page.getByRole('button', { name: 'Previous month' }));
  await page.keyboard.press('Enter');
  const all = page.getByTestId('confirm-all');
  await expect(all).toHaveText('Confirm all 2');
  await tabTo(page, all);
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('alertdialog');
  await tabTo(page, dialog.getByRole('button', { name: 'Confirm deduction' }));
  await page.keyboard.press('Enter');
  for (const name of ids().others)
    await expect(
      page.getByTestId('late-person').filter({ hasText: name }).getByTestId('late-deduction'),
    ).toHaveAttribute('data-status', 'confirmed');
});
