import { clearRateLimits, createStaff } from './db';
import { fillStaffSignIn, typeCode } from './flows';
import { expect, test, alertOf } from './fixtures';
import { latestOtp, otpCount } from './otp';

test.beforeAll(clearRateLimits);

test('staff: reset the password with a phone code; the old password stops working', async ({
  page,
}) => {
  const staff = await createStaff();
  const newPassword = `A-brand-new-passphrase-${Date.now()}`;
  const national = staff.phone.slice(3);

  await page.goto('/staff/sign-in');
  await page.getByRole('link', { name: 'Forgot your password?' }).click();
  await expect(page).toHaveURL(/\/staff\/reset-password/);

  const before = await otpCount(staff.phone, 'password_reset');
  await page.getByLabel('Mobile number').fill(national);
  await page.getByRole('button', { name: 'Send code' }).click();
  const code = await latestOtp(staff.phone, 'password_reset', before);
  await expect(page.getByText(`+91 ${national.slice(0, 5)} ${national.slice(5)}`)).toBeVisible();

  // The server's rule is shown as you type.
  const lengthRule = page.getByRole('listitem').filter({ hasText: 'Be at least 12 characters' });
  const matchRule = page.getByRole('listitem').filter({ hasText: 'Match in both fields' });
  await expect(lengthRule).toContainText('Not yet');
  await page.getByLabel('New password', { exact: true }).fill('short');
  await expect(lengthRule).toContainText('Not yet');
  await page.getByLabel('New password', { exact: true }).fill(newPassword);
  await expect(lengthRule).toContainText('Done');
  await expect(matchRule).toContainText('Not yet');
  await page.getByLabel('Confirm new password').fill(newPassword);
  await expect(matchRule).toContainText('Done');

  await typeCode(page, code);
  await page.getByRole('button', { name: 'Set new password' }).click();
  await expect(page.getByRole('heading', { name: 'Password updated' })).toBeVisible();

  await page.getByRole('link', { name: 'Go to sign in' }).click();
  await expect(page).toHaveURL(/\/staff\/sign-in/);

  // Old password: refused.
  await fillStaffSignIn(page, staff);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(alertOf(page)).toContainText("email and password don't match");

  // New password: accepted (the next stop is two-step set-up for a user without it).
  await fillStaffSignIn(page, { email: staff.email, password: newPassword });
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/staff\/setup-two-factor/);
});

test('staff: a wrong reset code is refused and the password is unchanged', async ({ page }) => {
  const staff = await createStaff();
  const national = staff.phone.slice(3);
  const before = await otpCount(staff.phone, 'password_reset');
  await page.goto('/staff/reset-password');
  await page.getByLabel('Mobile number').fill(national);
  await page.getByRole('button', { name: 'Send code' }).click();
  const code = await latestOtp(staff.phone, 'password_reset', before);

  await page.getByLabel('New password', { exact: true }).fill('Another-long-passphrase-1');
  await page.getByLabel('Confirm new password').fill('Another-long-passphrase-1');
  await typeCode(page, code === '000000' ? '111111' : '000000');
  await page.getByRole('button', { name: 'Set new password' }).click();
  await expect(alertOf(page)).toContainText("That code isn't right");

  await page.goto('/staff/sign-in');
  await fillStaffSignIn(page, staff);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/staff\/setup-two-factor/);
});

test('staff: an unknown number gets the same reply as a known one', async ({ page }) => {
  await page.goto('/staff/reset-password');
  await page.getByLabel('Mobile number').fill('9000000000');
  await page.getByRole('button', { name: 'Send code' }).click();
  await expect(page.getByLabel('New password', { exact: true })).toBeVisible();
});
