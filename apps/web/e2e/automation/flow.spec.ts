import { expect, expectNoAxeViolations, settle, test } from '../auth/fixtures';
import { SUFFIX } from './env';

/*
 * A rule written, tried and switched on; a webhook address added with its secret shown once; and the
 * task list. Run at the wide and the phone width.
 */

test('writes a rule, tries it and switches it on', async ({ page }, info) => {
  const name = `Welcome ${info.project.name} ${info.retry} ${SUFFIX}`;
  await page.goto('/staff/settings/automation');
  await expect(page.getByTestId('automation-page')).toBeVisible();
  await page.getByTestId('rule-new').first().click();
  await expect(page.getByTestId('rule-editor')).toBeVisible();

  await page.getByTestId('rule-name').fill(name);
  await page.getByTestId('action-title').fill('A new colleague');
  await page.getByTestId('action-message').fill('{{personName}} joined on {{date}}.');
  await page.getByTestId('rule-try').click();
  await expect(page.getByTestId('rule-try-result')).toBeVisible();
  await settle(page);
  await expectNoAxeViolations(page, 'rule editor');

  await page.getByTestId('rule-save-on').click();
  await expect(page.getByTestId('rule-page')).toBeVisible();
  await expect(page.getByTestId('rule-enabled')).toBeChecked();
  await expect(page.getByTestId('rule-summary')).toContainText('A person joins');
  await settle(page);
  await expectNoAxeViolations(page, 'rule page');

  await page.goto('/staff/settings/automation');
  // The shared table keeps both its wide and its phone rows in the page: the one on screen.
  await expect(page.getByTestId('rule-row').filter({ hasText: name, visible: true })).toBeVisible();
});

test('refuses a private address and shows a new secret once', async ({ page }, info) => {
  const name = `Accounts ${info.project.name} ${info.retry} ${SUFFIX}`;
  await page.goto('/staff/settings/automation/webhooks');
  await page.getByTestId('webhook-add').click();
  await page.getByTestId('webhook-name').fill(name);
  await page.getByTestId('webhook-url').fill('https://10.0.0.5/hook');
  await page.getByTestId('webhook-save').click();
  await expect(page.getByText('That address is private or local.')).toBeVisible();

  await page.getByTestId('webhook-url').fill('https://hooks.demo.invalid/solarhr');
  await page.getByTestId('webhook-save').click();
  await expect(page.getByTestId('webhook-secret')).toContainText('whsec_');
  await page.getByTestId('secret-done').click();
  const row = page.getByTestId('webhook-row').filter({ hasText: name });
  await expect(row).toBeVisible();
  await expect(page.getByText('whsec_')).toHaveCount(0);
  await row.getByTestId('webhook-test').click();
  await expect(page.getByTestId('delivery-row').first()).toBeVisible();
  await settle(page);
  await expectNoAxeViolations(page, 'webhook addresses');
});

test('shows an empty task list in words', async ({ page }) => {
  await page.goto('/staff/tasks');
  await expect(page.getByTestId('tasks-page')).toContainText('Nothing to do');
  await settle(page);
  await expectNoAxeViolations(page, 'tasks');
});
