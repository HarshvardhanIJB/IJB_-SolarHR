import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { IDS_FILE, MAKER_STATE, RELEASER_STATE } from './env';
import { open, session, tabTo } from './helpers';
import { closeOutputsDb } from './support';

/*
 * Making and releasing a bank file with the keyboard only: the maker reaches "Make a bank file" by Tab,
 * opens the dialog with Enter, dismisses it with Escape (focus returns to the button), opens it again and
 * makes the file from the confirm button; a second person reaches "Release" by Tab and releases with Enter,
 * then downloads with Enter. It works on September's run, which the flow test left untouched.
 */
test.afterAll(async () => {
  await closeOutputsDb();
});

const sep = (): string => JSON.parse(readFileSync(IDS_FILE, 'utf8')).runs.sep;
const focusTestId = (id: string) => `[data-testid="${id}"]`;

async function press(page: Page, id: string, key = 'Enter') {
  await tabTo(page, focusTestId(id));
  await page.keyboard.press(key);
}

/** The confirmation starts on "Not yet": Tab to its action and press it. */
async function confirmByKeyboard(page: Page, name: string) {
  const dialog = page.getByRole('alertdialog');
  await expect(dialog.getByRole('button', { name: 'Not yet' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('button', { name })).toBeFocused();
  await page.keyboard.press('Enter');
}

test('a bank file is made and released by keyboard', async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const maker = await session(browser, baseURL!, MAKER_STATE);
  const releaser = await session(browser, baseURL!, RELEASER_STATE);

  await open(maker.page, `/staff/payroll/runs/${sep()}/bank`);
  await expect(maker.page.getByTestId('make-file')).toBeVisible();
  await tabTo(maker.page, focusTestId('make-file'));
  await maker.page.keyboard.press('Enter');
  await expect(maker.page.getByRole('dialog')).toBeVisible();
  // Focus moves into the dialog before it can be dismissed from the keyboard.
  await maker.page.waitForFunction(() => !!document.activeElement?.closest('[role=dialog]'));
  // A dialog ignores Escape for a few milliseconds after it mounts: the key is pressed again until it is gone.
  await expect(async () => {
    await maker.page.keyboard.press('Escape');
    await expect(maker.page.getByRole('dialog')).toHaveCount(0, { timeout: 1000 });
  }).toPass();
  await expect(maker.page.getByTestId('make-file')).toBeFocused();
  await maker.page.keyboard.press('Enter');
  await expect(maker.page.getByRole('dialog')).toBeVisible();
  await maker.page.waitForFunction(() => !!document.activeElement?.closest('[role=dialog]'));
  // The confirm button is available once the dialog has its layouts and debit accounts from the
  // server; a disabled button is skipped by Tab, so the walk starts only then.
  await expect(maker.page.getByTestId('make-file-confirm')).toBeEnabled();
  await press(maker.page, 'make-file-confirm');
  await expect(maker.page.getByTestId('bank-file')).toHaveCount(1);
  await expect(maker.page.getByTestId('file-count')).toHaveText('7');

  await open(releaser.page, `/staff/payroll/runs/${sep()}/bank`);
  await expect(releaser.page.getByTestId('release-file')).toBeVisible();
  await press(releaser.page, 'release-file');
  await confirmByKeyboard(releaser.page, 'Release');
  await expect(releaser.page.getByTestId('bank-file')).toHaveAttribute('data-status', 'released');
  await tabTo(releaser.page, focusTestId('download-file'));
  const [download] = await Promise.all([
    releaser.page.waitForEvent('download'),
    releaser.page.keyboard.press('Enter'),
  ]);
  expect(download.suggestedFilename()).toMatch(/^bank-file-2026-09-b1\.csv$/);
  await maker.context.close();
  await releaser.context.close();
});
