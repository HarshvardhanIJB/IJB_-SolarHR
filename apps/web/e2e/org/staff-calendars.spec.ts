import { expect, expectNoAxeViolations, test } from '../auth/fixtures';
import { closeOrgDb, removeCompanyTestAdmins } from './db';
import { newSession } from './session';

/*
 * The main flow of writing to Microsoft 365 calendars: an administrator turns it on, turns their
 * own entries off and on again on their Security page, and turns the company's off. No test calls
 * Microsoft. Invented data only.
 */

test.afterAll(async () => {
  await removeCompanyTestAdmins();
  await closeOrgDb();
});

test('staff calendars: the company switch and a person’s own', async ({ browser, baseURL }) => {
  // The name ends in "Demo-Company" so that the role is taken away afterwards.
  const { context, page } = await newSession(browser, baseURL!, 'Meera Cal Demo-Company', [
    'admin',
  ]);

  await page.goto('/staff/settings/calendars');
  await expect(page.getByRole('heading', { name: 'Staff calendars' })).toBeVisible();
  const state = page.getByTestId('calendars-company-state');
  await expect(state).toHaveText('Writing to staff calendars is off.');
  await page.getByRole('button', { name: 'Turn on' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Turn on' }).click();
  await expect(state).toHaveText('Writing to staff calendars is on.');
  await expectNoAxeViolations(page, 'staff calendars');

  await page.goto('/staff/account/security');
  const own = page.getByRole('switch', { name: 'Write my entries to my calendar' });
  await expect(own).toBeChecked();
  await own.click();
  await expect(own).not.toBeChecked();
  await own.click();
  await expect(own).toBeChecked();
  await expectNoAxeViolations(page, 'own calendar switch');

  await page.goto('/staff/settings/calendars');
  await page.getByRole('button', { name: 'Turn off' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Turn off' }).click();
  await expect(state).toHaveText('Writing to staff calendars is off.');

  await context.close();
});
