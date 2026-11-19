import { buildFixtureWorkbook, FIXTURE } from '@solarhr/module-org/testing';
import { expect, test } from '../auth/fixtures';
import { closeOrgDb } from './db';
import { newSession, signInAs } from './session';

test.afterAll(async () => {
  await closeOrgDb();
});

/**
 * The main flow of the organisation module: a maker imports the hierarchy workbook through the
 * wizard (map, review every category, change a proposed reporting line, submit); a second user
 * approves; the positions appear, inferred lines stay flagged; importing the same file again does
 * not duplicate anything. The workbook is invented (same shape as the real one).
 */
test('hierarchy import: maker submits, checker approves, no duplicates on re-import', async ({
  page,
  context,
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  await signInAs(context, baseURL!, 'Maya Demo-Maker', ['hr_admin']);
  const checker = await newSession(browser, baseURL!, 'Nikhil Demo-Checker', ['hr_admin']);
  const file = await buildFixtureWorkbook();
  const upload = (target: typeof page) =>
    target.locator('input[type="file"]').setInputFiles({
      name: 'hierarchy-sample.xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buffer: file,
    });

  // Upload.
  await page.goto('/staff/organisation/import');
  await upload(page);
  await expect(page).toHaveURL(/\/staff\/organisation\/import\/[0-9a-f-]{36}$/);
  const importUrl = page.url();

  // Map: the entity is only free text in the remark column.
  await expect(page.getByRole('heading', { name: 'Map the file to your masters' })).toBeVisible();
  const choose = async (label: RegExp, option: RegExp) => {
    await page.getByLabel(label).click();
    await page.getByRole('option', { name: option }).click();
  };
  await choose(/Remark .Alpha./, /DHE/);
  await choose(/Remark .Beta./, /DHP/);
  await page.getByRole('button', { name: 'Continue' }).click();

  // Review: every category is listed; nothing has been written.
  await expect(page.getByRole('heading', { name: 'Review the dry run' })).toBeVisible();
  await page.getByRole('button', { name: /^All/ }).click();
  for (const category of [
    'Missing entity',
    'Shared email',
    'Invalid phone',
    'Unknown grade',
    'Unknown department',
    'Possible duplicate',
    'Department mismatch',
    'Vacant seat',
    'Inferred reports-to',
  ]) {
    await expect(page.getByRole('button', { name: new RegExp(`^${category}`) })).toBeVisible();
  }
  await expect(page.getByText(`${FIXTURE.vacant}`, { exact: true }).first()).toBeVisible();

  // Change one proposed reporting line before submitting.
  await page.getByRole('button', { name: /^Inferred reports-to/ }).click();
  const row = page.getByRole('listitem').filter({ hasText: 'Accounts Executive' });
  await row.getByRole('combobox', { name: 'Change reporting line' }).click();
  await page.getByRole('option', { name: /Head - Finance/ }).click();
  await expect(row.getByRole('combobox', { name: 'Change reporting line' })).toContainText(
    'Head - Finance',
  );

  // Decide every item that needs it, then continue.
  await page.getByRole('button', { name: /^Needs a decision/ }).click();
  await page.getByRole('button', { name: /^Accept \d+ items? shown/ }).click();
  await expect(page.getByText('Every item has a decision. You can continue.')).toBeVisible();
  await page.getByRole('button', { name: 'Continue' }).click();

  // Submit for approval. The maker cannot approve their own import.
  await expect(page.getByRole('heading', { name: 'Send for approval' })).toBeVisible();
  await page.getByRole('button', { name: 'Send for approval' }).click();
  await expect(page.getByText('Waiting for approval').first()).toBeVisible();
  await expect(
    page.getByText('You made this change. A second person has to approve it.'),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0);
  await page.goto('/staff/organisation');
  await expect(page.getByText(/^15 positions/)).toBeVisible();

  // A second user approves: the import commits in one step.
  await checker.page.goto(importUrl);
  await expect(checker.page.getByRole('heading', { name: 'Send for approval' })).toBeVisible();
  await checker.page.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(checker.page.getByRole('heading', { name: 'Imported' })).toBeVisible();

  // The positions are there: filled and vacant, with the inferred lines still flagged.
  await page.goto('/staff/organisation');
  await expect(page.getByText(new RegExp(`^${15 + FIXTURE.seats} positions`))).toBeVisible();
  await page.getByRole('tab', { name: 'Vacant', exact: true }).click();
  await expect(page.getByRole('row', { name: /Design Engineer/ }).first()).toBeVisible();
  await page.getByRole('tab', { name: 'Lines to confirm' }).click();
  await expect(page.getByRole('row', { name: /Accounts Manager/ })).toBeVisible();
  await expect(page.getByRole('row', { name: /Accounts Executive/ })).toHaveCount(0); // set by hand: confirmed
  await page.getByRole('row', { name: /Accounts Manager/ }).click();
  await page.getByRole('link', { name: 'Open position' }).click();
  await expect(page.getByText('This reporting line is a proposal')).toBeVisible();
  await page.getByRole('button', { name: 'Confirm line' }).click();
  await expect(page.getByText('This reporting line is a proposal')).toHaveCount(0);

  // The same file again adds nothing.
  await page.goto('/staff/organisation/import');
  await upload(page);
  await expect(page.getByText('This file was already imported')).toBeVisible();
  await page.goto('/staff/organisation');
  await expect(page.getByText(new RegExp(`^${15 + FIXTURE.seats} positions`))).toBeVisible();
  await checker.context.close();
});
