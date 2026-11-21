import { expect, test } from '../auth/fixtures';
import { CANDIDATES, OFFERS_HR_STATE } from './env';
import { closeOffersDb, readEnv, removeOffersData } from './support';

/*
 * The builder with the keyboard alone: type the pay, choose the place of work, reach the Submit
 * button by Tab and press Enter. Nothing here uses the mouse once the page is open.
 */

test.afterAll(async () => {
  // The last test of the package: its seat, opening and people are removed again, so the other
  // packages' screens never see them.
  await removeOffersData();
  await closeOffersDb();
});

test.use({ storageState: OFFERS_HR_STATE });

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
  const submit = page.getByTestId('submit-offer');
  // The button is off while the checks run again (a disabled button is skipped by Tab).
  await expect(submit).toBeEnabled();
  for (let i = 0; i < 100 && !(await submit.evaluate((el) => el === document.activeElement)); i++) {
    await page.keyboard.press('Tab');
  }
  await expect(submit).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('offer-record')).toHaveAttribute('data-state', 'pending_approval');
});
