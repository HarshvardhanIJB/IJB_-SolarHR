import { expect, test } from '@playwright/test';
import { ADMIN, importPerson, personFor, signInAdministrator, useInvitation } from './support';

/*
 * Access administration on the real site, at 1440 px, after the setup screen
 * (`real-site/from-empty.spec.ts`): the first administrator makes a login for an imported person,
 * who uses the one-time invitation, enrols a second factor and sees who made the login; then the
 * first administrator appoints them as the second administrator, alone and once, and both people's
 * history says so in words.
 */

const ASHA_BASE = {
  name: 'Asha Imported-Test',
  email: 'asha.imported@example.test',
  password: 'asha picks a long enough password',
};
const ALONE = 'Made by one person alone';

test.describe.configure({ mode: 'serial' });

test('a login for an imported person, its invitation used once, then the first appointment', async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(600_000);
  const ASHA = personFor(ASHA_BASE, test.info().retry);
  await importPerson(ASHA.name, ASHA.email);
  await signInAdministrator(page);

  // Settings › Access: the person has no login yet; make one, with its invitation link.
  await page.goto('/staff/settings/access');
  await expect(page.getByRole('heading', { name: 'Access', level: 1 })).toBeVisible();
  await expect(page.getByText('Who can sign in, with which roles.')).toBeVisible();
  await page.getByText('Without a login', { exact: true }).click();
  const row = page.getByRole('row').filter({ hasText: ASHA.name });
  await row.getByRole('checkbox', { name: 'Select row' }).check();
  await page.getByTestId('create-logins').click();
  await expect(page.getByRole('heading', { name: 'Invitation links' })).toBeVisible();
  await expect(page.getByText('Shown once')).toBeVisible();
  const link = (await page.getByTestId('invitation-link').textContent())?.trim() ?? '';
  expect(link).toContain('/staff/invitation#');
  await page.getByTestId('links-done').click();

  // The person, in their own browser: the link once, then sign-in and the second factor.
  const asha = await useInvitation(browser, link, ASHA, { width: 1440, height: 900 }, baseURL!);
  await asha.goto('/staff/account/access');
  await expect(asha.getByRole('heading', { name: 'Your access', exact: true })).toBeVisible();
  await expect(asha.getByTestId('login-origin')).toContainText(
    `Your login was created by ${ADMIN.name} on`,
  );
  await expect(asha.getByTestId('login-origin')).toContainText('It was first used on');

  // Their access as a Record: active, second factor on, the employee role only.
  await page.goto('/staff/settings/access');
  await page.getByRole('row').filter({ hasText: ASHA.name }).getByText(ASHA.name).click();
  await expect(page.getByRole('heading', { name: ASHA.name, level: 1 })).toBeVisible();
  await expect(page.getByTestId('login-state').first()).toHaveText('Active');
  await expect(page.getByText('Second factor on')).toBeVisible();
  await expect(page.getByTestId('role-held')).toHaveCount(1);
  await expect(page.getByTestId('role-held')).toContainText('Employee');

  // The first appointment: by the only administrator, alone, once.
  await expect(page.getByText('Appoint a second administrator')).toBeVisible();
  await page.getByTestId('appoint-first').click();
  await expect(
    page.getByText('This can be done once only.', { exact: false }).first(),
  ).toBeVisible();
  await page.getByTestId('dialog-confirm').click();
  await expect(
    page.getByTestId('role-held').filter({ hasText: 'System administrator' }),
  ).toBeVisible();
  await expect(page.getByTestId('alone-words').first()).toContainText(ALONE);
  await expect(page.getByText('Appoint a second administrator')).toHaveCount(0);

  // Both people's own history says it in words.
  await asha.goto('/staff/account/access');
  await expect(asha.getByText('Appointed administrator (first appointment)')).toBeVisible();
  await expect(asha.getByTestId('alone-words').filter({ visible: true })).toContainText(ALONE);
  await page.goto('/staff/account/access');
  await expect(page.getByText(`You appointed ${ASHA.name} as administrator`)).toBeVisible();
  await expect(page.getByTestId('alone-words').filter({ visible: true })).toContainText(ALONE);

  // Roles: read-only, with the sensitive ones marked.
  await page.goto('/staff/settings/roles');
  await expect(page.getByRole('heading', { name: 'Roles', level: 1 })).toBeVisible();
  await expect(
    page
      .locator('[data-testid="role-row"][data-key="admin"]')
      .filter({ visible: true })
      .getByText('Sensitive'),
  ).toBeVisible();
  await asha.context().close();
});
