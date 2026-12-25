import { readFileSync } from 'node:fs';
import { expect, settle, test } from '../auth/fixtures';
import type { Ids } from './db';
import { HR_STATE, IDS_FILE } from './env';

/*
 * One story on a desktop: HR saves the company's codes, designs a muster layout with a total, sees
 * it in the preview and makes the Excel file, then confirms a late-arrival deduction.
 */

const ids = (): Ids => JSON.parse(readFileSync(IDS_FILE, 'utf8')) as Ids;

test.use({ storageState: HR_STATE });
test.describe.configure({ mode: 'serial' });

test('saves the company’s day codes from the screen', async ({ page }) => {
  await page.goto('/staff/attendance/codes');
  await page.getByLabel('Code for Present').fill('PR');
  await page.getByLabel('Code for Casual leave').fill('CL');
  await page.getByTestId('save-codes').click();
  await expect(page.getByTestId('code-versions')).toContainText('Version 1');
  await page.reload();
  await expect(page.getByLabel('Code for Present')).toHaveValue('PR');
});

test('designs a layout with a total, previews it and makes the muster', async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto('/staff/compliance/muster/design');
  await page.getByLabel('Name', { exact: true }).fill('Company muster');
  await page.getByLabel('Key', { exact: true }).fill('company_muster');
  await page.getByLabel('Document number').fill('HR-ATT-07');
  await page.getByRole('combobox', { name: 'Add a column' }).click();
  await page.getByRole('option', { name: 'Total of chosen codes' }).click();
  await expect(page.getByText('Each total needs the codes it adds up.')).toBeVisible();
  const total = page.getByTestId('muster-column').last();
  await total.getByLabel(/Heading of column/).fill('P total');
  await total.getByLabel('Codes added up').fill('PR');
  await page.getByTestId('preview-layout').click();
  await expect(page.getByTestId('muster-grid')).toContainText('P total');
  await expect(page.getByTestId('muster-control')).toContainText('HR-ATT-07');
  await expect(page.getByTestId('muster-legend')).toContainText('PR');
  await page.getByTestId('save-layout').click();
  await expect(page.getByTestId('muster-column')).toHaveCount(6);
  await settle(page);

  await page.goto('/staff/compliance/muster');
  await expect(page.getByTestId('muster-grid')).toContainText('P total');
  await page.getByTestId('muster-xlsx').click();
  await expect(page.getByTestId('muster-file').first()).toHaveAttribute('data-status', 'ready');
});

test('confirms a late-arrival deduction', async ({ page }) => {
  await page.goto('/staff/attendance/late');
  await page.getByRole('button', { name: 'Previous month' }).click();
  const person = page.getByTestId('late-person').filter({ hasText: ids().personName });
  await person.getByTestId('confirm-deduction').click();
  await expect(person.getByTestId('late-deduction')).toHaveAttribute('data-status', 'confirmed');
});
