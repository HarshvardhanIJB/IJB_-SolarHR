import { clearRateLimits, createStaff, randomPhone } from './db';
import { enrolTotpViaApi } from './flows';
import { expect, hydrated, test } from './fixtures';
import { latestOtp, otpCount } from './otp';
import { totpCode } from './totp';

test.beforeAll(clearRateLimits);

/** Every flow below uses the keyboard only: no mouse, no programmatic focus. */

test('keyboard: staff sign-in and the two-step challenge', async ({ page, request, baseURL }) => {
  const staff = await createStaff();
  const { secret } = await enrolTotpViaApi(request, baseURL!, staff);
  await page.goto('/staff/sign-in');
  await expect(page.getByLabel('Work email')).toBeFocused();
  await page.keyboard.type(staff.email);
  await page.keyboard.press('Tab');
  await page.keyboard.type(staff.password);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/staff\/two-factor/);
  await expect(page.getByRole('textbox', { name: 'Digit 1 of 6' })).toBeFocused();
  await page.keyboard.type(totpCode(secret));
  await expect(page).toHaveURL(/\/staff$/);
});

test('keyboard: two-step set-up from password to backup codes', async ({ page }) => {
  const staff = await createStaff();
  await page.goto('/staff/sign-in');
  await page.keyboard.type(staff.email);
  await page.keyboard.press('Tab');
  await page.keyboard.type(staff.password);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/staff\/setup-two-factor/);
  await hydrated(page);
  await expect(page.getByLabel('Password')).toBeFocused();
  await page.keyboard.type(staff.password);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('totp-secret')).toBeAttached();
  const secret = (await page.getByTestId('totp-secret').textContent())!.trim();
  await expect(page.getByRole('textbox', { name: 'Digit 1 of 6' })).toBeFocused();
  await page.keyboard.type(totpCode(secret));
  await expect(page.getByTestId('backup-codes')).toBeVisible();

  // Backup codes: Tab to Copy, then the checkbox, then Done.
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('checkbox', { name: /saved my backup codes/ })).toBeFocused();
  await page.keyboard.press('Space');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Done' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/staff$/);
});

test('keyboard: candidate sign-in by phone code', async ({ page }) => {
  const phone = randomPhone();
  const before = await otpCount(phone, 'verify');
  await page.goto('/candidate/sign-in');
  await expect(page.getByLabel('Mobile number')).toBeFocused();
  await page.keyboard.type(phone.slice(3));
  await page.keyboard.press('Enter');
  const code = await latestOtp(phone, 'verify', before);
  await expect(page.getByRole('textbox', { name: 'Digit 1 of 6' })).toBeFocused();
  await page.keyboard.type(code);
  await expect(page).toHaveURL(/\/candidate$/);
});

test('keyboard: password reset', async ({ page }) => {
  const staff = await createStaff();
  const before = await otpCount(staff.phone, 'password_reset');
  const next = `Keyboard-only-passphrase-${Date.now()}`;
  await page.goto('/staff/reset-password');
  await expect(page.getByLabel('Mobile number')).toBeFocused();
  await page.keyboard.type(staff.phone.slice(3));
  await page.keyboard.press('Enter');
  const code = await latestOtp(staff.phone, 'password_reset', before);
  await expect(page.getByRole('textbox', { name: 'Digit 1 of 6' })).toBeFocused();
  await page.keyboard.type(code);
  await page.keyboard.press('Tab'); // new password
  await page.keyboard.type(next);
  await page.keyboard.press('Tab'); // show / hide
  await page.keyboard.press('Tab'); // confirm
  await page.keyboard.type(next);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Password updated' })).toBeVisible();
});
