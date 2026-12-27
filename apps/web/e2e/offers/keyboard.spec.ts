import type { Locator, Page } from '@playwright/test';
import { expect, test } from '../auth/fixtures';
import { CANDIDATES, OFFERS_HR_STATE } from './env';
import { closeOffersDb, readEnv } from './support';

/*
 * The builder with the keyboard alone: type the pay, choose the place of work, save the draft, add a
 * paragraph to this candidate's letter, then reach the Submit button by Tab and press Enter. Nothing
 * here uses the mouse once the page is open.
 */

/** Presses Tab until the element has the focus. */
async function tabTo(page: Page, target: Locator, most = 150) {
  for (
    let i = 0;
    i < most && !(await target.evaluate((el) => el === document.activeElement));
    i++
  ) {
    await page.keyboard.press('Tab');
  }
  await expect(target).toBeFocused();
}

test.afterAll(async () => {
  await closeOffersDb();
});

test.use({ storageState: OFFERS_HR_STATE });

test('a pay field left before the next frame does not take the focus back', async ({ page }) => {
  await page.goto(`/staff/hiring/offers/${readEnv().applications.keyboard}`);
  await expect(page.getByTestId('offer-builder')).toBeVisible();
  const place = page.getByRole('combobox', { name: 'Place of work' });
  // Through both money fields and on, all between two frames: fast Tab presses on a busy page. In
  // one script, so that no frame can be drawn between the three moves.
  await place.evaluate((next: HTMLElement) => {
    for (const id of ['annual-pay', 'current-pay'])
      document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!.focus();
    next.focus();
  });
  // A field that calls the focus back does it on the next frame.
  await page.evaluate(
    () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
  );
  await expect(place).toBeFocused();
});

test('the builder can be filled, checked and submitted with the keyboard', async ({ page }) => {
  const env = readEnv();
  void CANDIDATES;
  await page.goto(`/staff/hiring/offers/${env.applications.keyboard}`);
  await expect(page.getByTestId('offer-builder')).toBeVisible();
  const pay = page.getByTestId('annual-pay');
  await pay.focus();
  await expect(pay).toBeFocused();
  await page.evaluate(
    () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
  );
  await page.keyboard.type((BigInt(env.goodPay) / 100n).toString());
  // Let the live checks settle (the page re-renders when they arrive) before moving on by Tab.
  await expect(page.getByTestId('net-pay')).toBeVisible();
  await expect(page.getByText('Passes the wage rule', { exact: true })).toBeVisible();
  // Tab on through the fields to the place of work (the date pickers are buttons: skipped by Tab).
  const location = page.getByRole('combobox', { name: 'Place of work' });
  for (
    let i = 0;
    i < 14 && !(await location.evaluate((el) => el === document.activeElement));
    i++
  ) {
    await page.keyboard.press('Tab');
  }
  await expect(location).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('listbox')).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(page.getByText('Passes the wage rule', { exact: true })).toBeVisible();
  await expect(page.getByText('Ready to submit for approval.')).toBeVisible();

  // The wording of this candidate's letter, which needs a saved draft.
  const saveDraft = page.getByRole('button', { name: 'Save draft' });
  await expect(saveDraft).toBeEnabled();
  await tabTo(page, saveDraft);
  await page.keyboard.press('Enter');
  await expect(page.getByText('Draft saved')).toBeVisible();
  await tabTo(page, page.getByRole('tab', { name: 'Pay breakdown' }));
  // The tabs move the focus on the next tick: a second arrow pressed before then repeats the first.
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'Letter', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'Wording' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('wording-editor')).toBeVisible();
  await tabTo(page, page.getByRole('button', { name: 'Add a paragraph below paragraph 2' }));
  await page.keyboard.press('Enter');
  const added = page.getByTestId('paragraph-3');
  await expect(added).toBeFocused();
  await page.keyboard.type('Please bring your safety shoes on your first day.');
  const saveWording = page.getByTestId('save-wording');
  await tabTo(page, saveWording);
  await page.keyboard.press('Enter');
  await expect(page.getByText('Wording saved')).toBeVisible();
  await expect(added).toHaveValue('Please bring your safety shoes on your first day.');

  const submit = page.getByTestId('submit-offer');
  // The button is off while the checks run again (a disabled button is skipped by Tab).
  await expect(submit).toBeEnabled();
  await tabTo(page, submit);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('offer-record')).toHaveAttribute('data-state', 'pending_approval');
});
