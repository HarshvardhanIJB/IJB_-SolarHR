import { expect, test } from '@playwright/test';
import { MAKER_STATE, PEOPLE } from './env';
import { open, session, tabTo } from './helpers';
import { closeFnfDb } from './support';
import { skipToContent } from '../shared/skip-link';

/*
 * Starting a settlement and sending it for checking with the keyboard only: the maker reaches "Start
 * settlement" by Tab, opens it with Enter, dismisses it with Escape (focus returns to the button), opens
 * it again, chooses Lata from the person list by typing, starts the settlement, then reaches "Send for
 * checking" on its page by Tab, presses Enter and confirms in the dialog.
 */
test.afterAll(async () => {
  await closeFnfDb();
});

const focus = (id: string) => `[data-testid="${id}"]`;

test('a settlement is started and sent by keyboard', async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const maker = await session(browser, baseURL!, MAKER_STATE);
  const page = maker.page;
  await open(page, '/staff/payroll/settlements');
  await expect(page.getByTestId('tracker')).toBeVisible();
  await skipToContent(page);
  await tabTo(page, focus('start-settlement'));
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.waitForFunction(() => !!document.activeElement?.closest('[role=dialog]'));
  // A dialog ignores Escape for a few milliseconds after it mounts: press it again until it is gone.
  await expect(async () => {
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 1000 });
  }).toPass();
  await expect(page.getByTestId('start-settlement')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.waitForFunction(() => !!document.activeElement?.closest('[role=dialog]'));
  await tabTo(page, '[role=dialog] [role=combobox][aria-label="Person"]');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Lata Shah');
  await expect(page.getByRole('option', { name: new RegExp(PEOPLE.lead) }).first()).toBeVisible();
  // Enter picks the highlighted option; pressed before the list highlights it, the list stays open
  // and Tab stays inside it. Press until the list has closed on the choice.
  await expect(async () => {
    if ((await page.getByRole('listbox').count()) > 0) await page.keyboard.press('Enter');
    await expect(page.getByRole('listbox')).toHaveCount(0, { timeout: 1000 });
  }).toPass();
  await expect(page.getByRole('dialog').getByRole('combobox', { name: 'Person' })).toContainText(
    PEOPLE.lead,
  );
  await tabTo(page, focus('notice-served'));
  await page.keyboard.press('Control+A');
  await page.keyboard.type('15');
  await tabTo(page, focus('start-confirm'));
  await page.keyboard.press('Enter');
  await page.waitForURL(/\/staff\/payroll\/settlements\/[0-9a-f-]{36}$/);
  await expect(page.getByTestId('stage-bar')).toHaveAttribute('data-status', 'draft');
  await tabTo(page, focus('send'));
  await page.keyboard.press('Enter');
  // The confirmation starts on "Cancel": Tab to its action and press it.
  const confirm = page.getByRole('alertdialog');
  await expect(confirm.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(confirm.getByRole('button', { name: 'Send settlement' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('stage-bar')).toHaveAttribute('data-status', 'verifying');
  await maker.context.close();
});
