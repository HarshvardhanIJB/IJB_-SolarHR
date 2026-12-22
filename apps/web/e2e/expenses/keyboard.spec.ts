import { expect, test } from '@playwright/test';
import { VERIFIER_STATE } from './env';
import { open, session, tabTo } from './helpers';
import { closeExpensesDb, readIds } from './support';
import { skipToContent } from '../shared/skip-link';

/*
 * Checking a claim with the keyboard only: the verifier opens the desk, reaches "Send back to the
 * claimant" by Tab, opens its dialog with Enter and dismisses it with Escape (focus returns to the
 * button), accepts the line with A, reaches "Finish" by Tab and finishes with Enter. It works on the
 * claim waiting at the desk, which the flow test left untouched.
 */
test.afterAll(async () => {
  await closeExpensesDb();
});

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
