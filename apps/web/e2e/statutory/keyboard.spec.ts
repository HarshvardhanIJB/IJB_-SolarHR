import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { IDS_FILE, MAKER_STATE } from './env';
import { open, session, tabTo } from './helpers';
import { closeStatDb } from './support';
import { skipToContent } from '../shared/skip-link';

/*
 * Recording that a return was filed with the keyboard only: from the filing page of the ESI return (made
 * ready by the setup), the maker reaches "Next" by Tab, opens "Record filing" with Enter, dismisses it with
 * Escape (focus returns to the button), opens it again, types the acknowledgement number and records it
 * from the save button. It works on the ESI return, which the flow test left untouched.
 */
test.afterAll(async () => {
  await closeStatDb();
});

const esi = (): string => JSON.parse(readFileSync(IDS_FILE, 'utf8')).obligations.esi;
const focus = (id: string) => `[data-testid="${id}"]`;

test('a challan record is made by keyboard', async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const maker = await session(browser, baseURL!, MAKER_STATE);
  const page = maker.page;
  await open(page, `/staff/compliance/filings/${esi()}`);
  await expect(page.getByTestId('step-file')).toBeVisible();
  await skipToContent(page);
  await tabTo(page, focus('file-next'));
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('challan-panel')).toBeVisible();
  await tabTo(page, focus('record-filed'));
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toBeVisible();
  // Focus moves into the dialog before it can be dismissed from the keyboard.
  await page.waitForFunction(() => !!document.activeElement?.closest('[role=dialog]'));
  // A dialog ignores Escape for a few milliseconds after it mounts: the key is pressed again until it is gone.
  await expect(async () => {
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 1000 });
  }).toPass();
  await expect(page.getByTestId('record-filed')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.waitForFunction(() => !!document.activeElement?.closest('[role=dialog]'));
  await tabTo(page, focus('record-reference'));
  await page.keyboard.type('ACK-ESI-KEY-1');
  await tabTo(page, focus('record-save'));
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('challan-row')).toHaveCount(1);
  await expect(page.getByTestId('challan-row')).toHaveAttribute('data-status', 'pending');
  await maker.context.close();
});
