import { expect, test } from '../auth/fixtures';
import { ready } from '../hiring/session';
import { pickDateAnywhere } from '../shared/pick-date';
import { ANALYTICS_HR_STATE, detail, overview } from './env';

/*
 * The main flow, after the read-only checks: by keyboard into a measure, export its rows, record a
 * cost and see the figure move, then void it and see it move back.
 */

test.use({ storageState: ANALYTICS_HR_STATE });

test('HR opens a measure by keyboard and exports the rows behind it', async ({ page }) => {
  await page.goto(overview());
  await ready(page);
  const tile = page.getByTestId('hiring-analytics').getByRole('link', { name: /Time to fill/ });
  await tile.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Time to fill' })).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export to Excel' }).click();
  expect((await download).suggestedFilename()).toBe(
    'hiring-time-to-fill-2026-03-01-2026-05-31.xlsx',
  );
});

test('HR records a cost and voids it', async ({ page }) => {
  await page.goto(detail('cost'));
  await ready(page);
  const total = page.getByTestId('hiring-analytics').getByRole('link', { name: /Total cost/ });
  await expect(total).toContainText('₹10,000');

  await page.getByRole('button', { name: 'Record a cost' }).click();
  const dialog = page.getByRole('dialog', { name: 'Record a cost' });
  await dialog.getByRole('combobox', { name: 'Requisition' }).click();
  await page.getByRole('option', { name: /REQ\/E2E-AN\/0001/ }).click();
  await dialog.getByLabel('Amount').fill('1500');
  await pickDateAnywhere(
    page,
    dialog.getByRole('button', { name: 'Date of the cost' }),
    '2026-03-20',
  );
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(total).toContainText('₹11,500');

  const costs = page.getByTestId('recorded-costs');
  await costs.getByRole('button', { name: 'Void Job board of ₹1,500 on REQ/E2E-AN/0001' }).click();
  const confirm = page.getByRole('dialog', { name: 'Void this cost entry' });
  await confirm.getByLabel('Reason').fill('Entered twice');
  await confirm.getByRole('button', { name: 'Void' }).click();
  await expect(total).toContainText('₹10,000');
  await expect(costs).toContainText('Voided: Entered twice');
});
