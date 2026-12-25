import { expect, test, type Locator, type Page } from '@playwright/test';
import { ASHA_STATE, VERIFIER_STATE } from './env';
import { open, session, tabTo } from './helpers';
import {
  closeExpensesDb,
  emptyClaim,
  readIds,
  readQueuedBills,
  samplePhoto,
  switchReadingOff,
  switchReadingOn,
} from './support';
import { skipToContent } from '../shared/skip-link';

/*
 * Checking a claim with the keyboard only: the verifier opens the desk, reaches "Send back to the
 * claimant" by Tab, opens its dialog with Enter and dismisses it with Escape (focus returns to the
 * button), accepts the line with A, reaches "Finish" by Tab and finishes with Enter. It works on the
 * claim waiting at the desk, which the flow test left untouched.
 */
test.afterAll(async () => {
  await switchReadingOff(readIds().logins.hr);
  await closeExpensesDb();
});

/** Presses Tab until the control has the focus. */
async function tabOnto(page: Page, control: Locator, limit = 160): Promise<void> {
  await expect(control).toBeVisible();
  for (let i = 0; i < limit; i += 1) {
    if (await control.evaluate((el) => el === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  throw new Error('Could not tab to the control');
}

test('a claim is checked by keyboard', async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const { claims } = readIds();
  const verifier = await session(browser, baseURL!, VERIFIER_STATE);
  const page = verifier.page;
  await open(page, `/staff/expenses/verify/${claims.waiting}`);
  await expect(page.getByTestId('desk')).toBeVisible();
  await expect(page.getByTestId('desk-file').locator('img')).toBeVisible();

  await skipToContent(page);
  await tabTo(page, '[data-testid="send-back-claim"]');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.waitForFunction(() => !!document.activeElement?.closest('[role=dialog]'));
  // A dialog ignores Escape for a few milliseconds after it mounts: the key is pressed again until it is gone.
  await expect(async () => {
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 1000 });
  }).toPass();
  await expect(page.locator('[data-testid="send-back-claim"]')).toBeFocused();

  // A accepts the only line; Tab reaches the finish button and Enter finishes.
  await page.locator('body').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('a');
  await expect(page.locator('[data-testid="desk-line"][data-line="1"]')).toHaveAttribute(
    'data-status',
    'accepted',
  );
  await tabTo(page, '[data-testid="finish-verification"]');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/staff\/expenses\/verify$/);
  await verifier.context.close();
});

/*
 * A bill read from its photo, with the keyboard only: the claimant chooses the file from the
 * uploader, waits while the stand-in reads it, opens "Check and save", sees which values were read,
 * corrects the misread vendor, says what the bill was for and saves. Nothing is on the claim before
 * that. The browser gives no location, which the claim records as none.
 */
test('a bill read from its photo is confirmed and corrected by keyboard', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const { logins } = readIds();
  await switchReadingOn(logins.hr);
  const claimId = await emptyClaim(logins.asha, 'Cab to the dealer meeting');
  const asha = await session(browser, baseURL!, ASHA_STATE);
  const page = asha.page;
  await open(page, `/staff/me/claims/${claimId}/edit`);
  await expect(page.getByTestId('photo-notice')).toContainText('model provider');

  await skipToContent(page);
  await tabTo(page, '[data-testid="photo-adder"] button');
  const chooser = page.waitForEvent('filechooser');
  await page.keyboard.press('Enter');
  await (
    await chooser
  ).setFiles({
    name: 'slip.png',
    mimeType: 'image/png',
    buffer: samplePhoto('taxi'),
  });
  await expect(page.getByTestId('pending-photo')).toHaveAttribute('data-state', 'queued');
  await readQueuedBills();
  await expect(page.getByTestId('pending-photo')).toHaveAttribute('data-state', 'done', {
    timeout: 20_000,
  });
  await expect(page.getByTestId('wizard-bill')).toHaveCount(0);

  await tabOnto(page, page.getByTestId('check-photo'));
  await page.keyboard.press('Enter');
  const form = page.getByTestId('bill-form');
  const vendor = form.getByLabel('Shop or vendor');
  await expect(vendor).toHaveValue('Shree Sai Travles');
  await expect(form.getByLabel('Amount on the bill')).toHaveValue(/840/);
  // The number was not read with confidence: it is left to type.
  await expect(form.getByLabel('Bill number')).toHaveValue('');
  await expect(page.getByTestId('photo-preview').locator('img')).toBeVisible();

  await tabOnto(page, vendor);
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('Shree Sai Travels');
  await tabOnto(page, form.getByLabel('What it was for'));
  await page.keyboard.type('Cab from the station');
  await tabOnto(page, form.getByRole('button', { name: 'Add this bill' }));
  await page.keyboard.press('Enter');

  const bill = page.getByTestId('wizard-bill');
  await expect(bill).toHaveCount(1);
  await expect(bill).toContainText('Shree Sai Travels');
  await expect(bill.getByTestId('correction')).toContainText('Shree Sai Travles');
  await asha.context.close();
});
