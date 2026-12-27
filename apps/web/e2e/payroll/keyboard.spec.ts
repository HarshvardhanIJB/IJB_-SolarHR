import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { APPROVER_STATE, IDS_FILE, PAYER_STATE, PREPARER_STATE, VERIFIER_STATE } from './env';
import { open, session, tabTo } from './helpers';
import { closePayrollDb } from './support';

/*
 * The verify step, and the stages after it, with the keyboard only: the verifier reaches "Pass to approval"
 * and "Send back" by Tab, opens and dismisses the send-back dialog with Enter and Escape, and passes the run
 * on with Enter; the approver approves with Enter; the preparer locks by holding Space; the payer records the
 * payment by keyboard. It continues the September supplementary run the flow test left with the verifier.
 */
test.afterAll(async () => {
  await closePayrollDb();
});

const supp = (): string => JSON.parse(readFileSync(IDS_FILE, 'utf8')).runs.supp;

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

test('the verifier, the approver, the preparer and the payer take a run through by keyboard', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(300_000);
  const ver = await session(browser, baseURL!, VERIFIER_STATE);
  const appr = await session(browser, baseURL!, APPROVER_STATE);
  const prep = await session(browser, baseURL!, PREPARER_STATE);
  const payer = await session(browser, baseURL!, PAYER_STATE);

  // Verify: Tab to "Send back", open and dismiss the dialog, then Tab to "Pass to approval".
  await open(ver.page, `/staff/payroll/runs/${supp()}`);
  await expect(ver.page.getByTestId('run-status')).toHaveText('With the verifier');
  await tabTo(ver.page, focusTestId('send-back'));
  await ver.page.keyboard.press('Enter');
  await expect(ver.page.getByRole('dialog')).toBeVisible();
  // Focus moves into the dialog before it can be dismissed from the keyboard.
  await ver.page.waitForFunction(() => !!document.activeElement?.closest('[role=dialog]'));
  // A dialog ignores Escape for a few milliseconds after it mounts (its layer is not yet the top one),
  // so the key is pressed again until the dialog is gone; a second Escape on the page does nothing.
  await expect(async () => {
    await ver.page.keyboard.press('Escape');
    await expect(ver.page.getByRole('dialog')).toHaveCount(0, { timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  await expect(ver.page.getByTestId('send-back')).toBeFocused();
  await press(ver.page, 'verify');
  await confirmByKeyboard(ver.page, 'Pass to approval');
  await expect(ver.page.getByTestId('run-status')).toHaveText('With the approver');

  // Approve.
  await open(appr.page, `/staff/payroll/runs/${supp()}`);
  await press(appr.page, 'approve');
  await confirmByKeyboard(appr.page, 'Approve');
  await expect(appr.page.getByTestId('run-status')).toHaveText('Approved');

  // Lock: hold Space on the lock button.
  await open(prep.page, `/staff/payroll/runs/${supp()}`);
  await tabTo(prep.page, focusTestId('lock'));
  await prep.page.keyboard.down('Space');
  await expect(prep.page.getByTestId('run-status')).toHaveText('Locked', { timeout: 15_000 });
  await prep.page.keyboard.up('Space');

  // Pay: the dialog is filled and confirmed by keyboard.
  await open(payer.page, `/staff/payroll/runs/${supp()}`);
  await press(payer.page, 'pay');
  const dialog = payer.page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Bank reference').fill('UTR-KEY-0001');
  // The confirm button is available once the dialog has today's date from the server; a disabled
  // button is skipped by Tab, so the walk starts only then.
  await expect(payer.page.getByTestId('pay-confirm')).toBeEnabled();
  await tabTo(payer.page, focusTestId('pay-confirm'));
  await payer.page.keyboard.press('Enter');
  await expect(payer.page.getByTestId('run-status')).toHaveText('Paid');
  for (const s of [ver, appr, prep, payer]) await s.context.close();
});
