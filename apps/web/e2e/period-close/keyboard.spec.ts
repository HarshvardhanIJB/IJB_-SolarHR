import { readFileSync } from 'node:fs';
import { expect, test } from '../auth/fixtures';
import { IDS_FILE, LEAD_STATE } from './env';
import { closeCloseDb } from './support';
import { tabTo } from './helpers';
import { skipToContent } from '../shared/skip-link';

/*
 * Confirming a team with the keyboard only: tab to the confirm button, open the dialog, move to the
 * confirm action and press it. No mouse. It uses the period before the story's (still open: the
 * story closed the later one), so it does not depend on what the story did to the lead's team.
 */

test.use({ storageState: LEAD_STATE });

test.afterAll(async () => {
  await closeCloseDb();
});

test('confirm the team with the keyboard only', async ({ page }) => {
  test.setTimeout(180_000);
  const { previousId } = JSON.parse(readFileSync(IDS_FILE, 'utf8')) as { previousId: string };
  await page.goto(`/staff/attendance/verification?period=${previousId}`);
  await page.locator('html[data-hydrated]').waitFor({ state: 'attached' });
  await expect(page.getByTestId('member-card').first()).toBeVisible();

  await skipToContent(page);
  await tabTo(page, '[data-testid="sign-off"]');
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toBeVisible();
  // Focus starts on Cancel; one Tab reaches the confirm action.
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('button', { name: 'Confirm', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByText('Your team is confirmed')).toBeVisible();
});
