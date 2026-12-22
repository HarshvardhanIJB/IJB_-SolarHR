import { expect, test } from '../auth/fixtures';
import { OFF_KEYBOARD_STATE } from './env';
import { tabTo } from './screens.shared';
import { caseOf, closeOffDb, readEnv } from './support';
import { skipToContent } from '../shared/skip-link';

/*
 * The employee's own exit by keyboard only: resign (Tab to the note, type, Tab to the button,
 * Enter), then withdraw the resignation before anyone decided it. No mouse, no programmatic focus.
 */

test.use({ storageState: OFF_KEYBOARD_STATE });
test.afterAll(closeOffDb);

test('keyboard: resign and withdraw before approval', async ({ page }) => {
  await page.goto('/staff/me/exit');
  const note = page.getByTestId('resign-note');
  await note.waitFor();
  await skipToContent(page);
  await tabTo(page, note);
  await page.keyboard.type('Leaving to study.');
  // A disabled button is skipped by Tab: wait for it before walking to it.
  await expect(page.getByTestId('resign-send')).toBeEnabled();
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('resign-send')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('my-exit')).toBeVisible();
  const withdraw = page.getByTestId('withdraw-resignation');
  await expect(withdraw).toBeEnabled();
  await tabTo(page, withdraw);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('resign')).toBeVisible();
  const env = readEnv();
  expect((await caseOf(env.persons.keyboard)).stage).toBe('withdrawn');
});
