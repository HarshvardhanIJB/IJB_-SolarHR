import { createStaff, disableUser } from './db';
import {
  enrolTotp,
  enrolTotpViaApi,
  finishEnrolment,
  IPHONE_UA,
  signInStaff,
  signOutStaff,
  typeCode,
} from './flows';
import { expect, test, alertOf } from './fixtures';
import { totpCode } from './totp';

test('staff: sign in, enrol two-step verification, sign out, sign in with a code, revoke another session', async ({
  page,
  request,
  baseURL,
}) => {
  const staff = await createStaff();

  // A second session for this user, as if signed in on a phone.
  const other = await request.post('/api/auth/sign-in/email', {
    headers: { origin: baseURL!, 'user-agent': IPHONE_UA },
    data: { email: staff.email, password: staff.password },
  });
  expect(other.ok()).toBe(true);

  // Protected route → sign-in → straight to set-up, because the organisation requires a second step.
  await page.goto('/staff/account/security');
  await expect(page).toHaveURL(/\/staff\/sign-in\?next=%2Fstaff%2Faccount%2Fsecurity/);
  await page.getByLabel('Work email').fill(staff.email);
  await page.getByLabel('Password').fill('not-the-password-123');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(alertOf(page)).toContainText("email and password don't match");
  await page.getByLabel('Password').fill(staff.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/staff\/setup-two-factor/);

  const { secret } = await enrolTotp(page, staff);
  await finishEnrolment(page);
  await expect(
    page.getByRole('heading', { name: `Hello, ${staff.name.split(' ')[0]}` }),
  ).toBeVisible();

  await signOutStaff(page);

  // Back in, through the two-step challenge, to where they were going.
  await signInStaff(page, staff, '/staff/sign-in?next=%2Fstaff%2Faccount%2Fsecurity');
  await expect(page).toHaveURL(/\/staff\/two-factor/);
  await typeCode(page, totpCode(secret));
  await expect(page).toHaveURL(/\/staff\/account\/security$/);
  await expect(page.getByRole('heading', { name: 'Account security', level: 1 })).toBeVisible();

  // Two-step status and sessions.
  await expect(page.getByText('An authenticator app code is asked for each time')).toBeVisible();
  const sessions = page.getByRole('list').filter({ hasText: 'This device' });
  await expect(sessions.getByRole('listitem')).toHaveCount(2);
  await expect(sessions.locator('[data-current]')).toContainText('This device');
  await expect(sessions).toContainText('Safari on iOS');

  await page
    .getByRole('listitem')
    .filter({ hasText: 'Safari on iOS' })
    .getByRole('button', { name: 'Sign out' })
    .click();
  await expect(sessions.getByRole('listitem')).toHaveCount(1);
  await expect(page.getByText('You are signed in on this device only.')).toBeVisible();

  // The landing greets by name. Only the section of the current page starts open in the sidebar,
  // and this page (the account) is not in the one that holds Home.
  const mySpace = page
    .getByRole('navigation')
    .first()
    .getByRole('button', { name: /^My space/ });
  if ((await mySpace.getAttribute('aria-expanded')) === 'false') await mySpace.click();
  await expect(mySpace).toHaveAttribute('aria-expanded', 'true');
  await page.getByRole('link', { name: 'Home' }).first().click();
  await expect(
    page.getByRole('heading', { name: `Hello, ${staff.name.split(' ')[0]}` }),
  ).toBeVisible();
});

test('staff: a wrong two-step code is refused with a clear message and a backup code works', async ({
  page,
  request,
  baseURL,
}) => {
  const staff = await createStaff();
  const { secret, backupCodes } = await enrolTotpViaApi(request, baseURL!, staff);
  const wrong = totpCode(secret) === '000000' ? '111111' : '000000';

  await signInStaff(page, staff);
  await expect(page).toHaveURL(/\/staff\/two-factor/);
  await typeCode(page, wrong);
  await expect(alertOf(page)).toContainText("That code isn't right");

  await page.getByRole('button', { name: 'Use a backup code instead' }).click();
  await page.getByLabel('Backup code').fill(backupCodes[0]!);
  await page.getByRole('button', { name: 'Verify backup code' }).click();
  await expect(page).toHaveURL(/\/staff$/);
});

test('staff: a refused sign-in (disabled account) shows a clear policy message, never raw error text', async ({
  page,
}) => {
  const staff = await createStaff();
  await disableUser(staff.email);
  await signInStaff(page, staff);
  const alert = alertOf(page);
  await expect(alert).toContainText("couldn't sign you in");
  await expect(alert).toContainText('Contact your administrator');
  await expect(alert).not.toContainText('FAILED_TO_CREATE_SESSION');
  await expect(page).toHaveURL(/\/staff\/sign-in/);
});
