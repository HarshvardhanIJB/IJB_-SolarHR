import { expect, test } from '@playwright/test';
import { ADMIN, importPerson, personFor, signInAdministrator, useInvitation } from './support';

/*
 * The same at 360 px, after `desktop.spec.ts`: the administrator makes a login for another imported
 * person from the phone list (one person at a time: a phone list has no row selection), who uses
 * the invitation and enrols on a phone. The first appointment, already made, is shown in words.
 */

const BALA_BASE = {
  name: 'Bala Phone-Import',
  email: 'bala.phone@example.test',
  password: 'bala picks a long enough password',
};

test.describe.configure({ mode: 'serial' });

test('a login for an imported person made and used on a phone', async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(600_000);
  const BALA = personFor(BALA_BASE, test.info().retry);
  await importPerson(BALA.name, BALA.email);
  await signInAdministrator(page);

  await page.goto('/staff/settings/access');
  await expect(page.getByRole('heading', { name: 'Access', level: 1 })).toBeVisible();
  // The appointed administrator is listed as active.
  await expect(
    page
      .getByTestId('access-row')
      .filter({ hasText: 'Asha Imported-Test', visible: true })
      .first()
      .getByTestId('login-state'),
  ).toHaveText('Active');
  await page.getByText('Without a login', { exact: true }).click();
  await page
    .getByTestId('person-without-login')
    .filter({ hasText: BALA.name, visible: true })
    .click();
  await expect(
    page.getByRole('dialog', { name: `Create a login for ${BALA.name}?` }),
  ).toBeVisible();
  await expect(page.getByText('They get the employee role only', { exact: false })).toBeVisible();
  await page.getByTestId('create-one-login').click();
  await expect(page.getByText('Shown once')).toBeVisible();
  const link = (await page.getByTestId('invitation-link').textContent())?.trim() ?? '';
  expect(link).toContain('/staff/invitation#');
  await page.getByTestId('links-done').click();

  const bala = await useInvitation(browser, link, BALA, { width: 360, height: 780 }, baseURL!);
  await bala.goto('/staff/account/access');
  await expect(bala.getByRole('heading', { name: 'Your access', exact: true })).toBeVisible();
  await expect(bala.getByTestId('login-origin')).toContainText(
    `Your login was created by ${ADMIN.name} on`,
  );

  // The first appointment, made at 1440, in words on the phone too.
  await page.goto('/staff/account/access');
  await expect(page.getByText(/You appointed Asha Imported-Test.* as administrator/)).toBeVisible();
  await expect(page.getByTestId('alone-words').filter({ visible: true })).toContainText(
    'Made by one person alone',
  );
  await bala.context().close();
});
