import type { APIRequestContext, BrowserContext, Locator, Page } from '@playwright/test';
import { clearPhoneRateLimit, createStaff, expireSignInCode } from './db';
import { finishEnrolment, IPHONE_UA, typeCode } from './flows';
import { expect, settle } from './fixtures';
import { latestOtp, otpCount, wrongCodeFor } from './otp';
import { totpCode } from './totp';

/** Called on every new screen: run an accessibility sweep or take a baseline. */
export type OnScreen = (name: string, options?: { mask?: Locator[] }) => Promise<void>;

/**
 * Walks every new screen of the sign-in and account flows once, in a realistic order, calling
 * `onScreen` on each. Used by the accessibility sweep and the visual baselines so both cover the
 * same screens in the same states. `candidatePhone` is fixed per run so the baselines are stable.
 */
export async function walkScreens(options: {
  page: Page;
  context: BrowserContext;
  request: APIRequestContext;
  baseURL: string;
  candidateNational: string;
  /**
   * Fixed client addresses (this browser, and the other "phone" session) so the sessions list has
   * the same text length in every run. Distinct per tour, because the server limits per address.
   */
  addresses?: { browser: string; phone: string };
  onScreen: OnScreen;
}) {
  const { page, context, request, baseURL, candidateNational, onScreen, addresses } = options;
  if (addresses) await context.setExtraHTTPHeaders({ 'x-forwarded-for': addresses.browser });
  const candidatePhone = `+91${candidateNational}`;
  await clearPhoneRateLimit(candidatePhone);
  const staff = await createStaff({ name: 'Asha Verma' });

  const here = async (name: string, mask?: Locator[]) => {
    await settle(page);
    await onScreen(name, mask ? { mask } : undefined);
  };

  /* ---------------------------------------------------------------- staff sign-in */
  await page.goto('/staff/sign-in');
  await here('staff-sign-in');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Enter your work email.')).toBeVisible();
  await here('staff-sign-in-validation');
  await page.getByLabel('Work email').fill(staff.email);
  await page.getByLabel('Password').fill('wrong-password-123');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText("email and password don't match")).toBeVisible();
  await here('staff-sign-in-error');

  /* ------------------------------------------------------------- password reset */
  await page.goto('/staff/reset-password');
  await here('reset-phone');
  const resetBefore = await otpCount(staff.phone, 'password_reset');
  await page.getByLabel('Mobile number').fill(staff.phone.slice(3));
  await page.getByRole('button', { name: 'Send code' }).click();
  await latestOtp(staff.phone, 'password_reset', resetBefore);
  await expect(page.getByLabel('New password', { exact: true })).toBeVisible();
  await page.getByLabel('New password', { exact: true }).fill('long-enough-pass');
  // The phone number differs per run, so it is masked in the baseline.
  await here('reset-code', [page.getByText(/^Enter the code we sent to/)]);

  /* ------------------------------------------------------------ candidate portal */
  await page.goto('/candidate/sign-in');
  await here('candidate-phone');
  const before = await otpCount(candidatePhone, 'verify');
  await page.getByLabel('Mobile number').fill(candidateNational);
  await page.getByRole('button', { name: 'Send code' }).click();
  const code = await latestOtp(candidatePhone, 'verify', before);
  await expect(page.getByRole('heading', { name: 'Enter your code' })).toBeVisible();
  await here('candidate-code');
  await typeCode(page, wrongCodeFor(code));
  await expect(page.getByText("That code isn't right")).toBeVisible();
  await here('candidate-code-wrong');
  await expireSignInCode(candidatePhone);
  await typeCode(page, code);
  await expect(page.getByRole('heading', { name: 'That code has expired' })).toBeVisible();
  await here('candidate-code-expired');
  const sent = await otpCount(candidatePhone, 'verify');
  await page.getByRole('button', { name: 'Send a new code' }).click();
  const fresh = await latestOtp(candidatePhone, 'verify', sent);
  await expect(page.getByRole('heading', { name: 'Enter your code' })).toBeVisible();
  await typeCode(page, fresh);
  await expect(page).toHaveURL(/\/candidate$/);
  await here('candidate-landing');
  await context.clearCookies();

  /* ------------------------------------------------- staff: set-up, landing, security */
  // A second session (a phone) so the sessions list has something to show.
  const other = await request.post('/api/auth/sign-in/email', {
    headers: {
      origin: baseURL,
      'user-agent': IPHONE_UA,
      ...(addresses ? { 'x-forwarded-for': addresses.phone } : {}),
    },
    data: { email: staff.email, password: staff.password },
  });
  expect(other.ok()).toBe(true);

  await page.goto('/staff/sign-in');
  await page.getByLabel('Work email').fill(staff.email);
  await page.getByLabel('Password').fill(staff.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/staff\/setup-two-factor/);
  await here('setup-password');

  await page.getByLabel('Password').fill(staff.password);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('img', { name: /QR code/ })).toBeVisible();
  await page.getByText("Can't scan? Enter this key instead").click();
  const secret = (await page.getByTestId('totp-secret').textContent())!.trim();
  await here('setup-scan', [
    page.getByRole('img', { name: /QR code/ }),
    page.getByTestId('totp-secret'),
  ]);
  await typeCode(page, totpCode(secret));
  await expect(page.getByTestId('backup-codes')).toBeVisible();
  await here('setup-backup', [page.getByTestId('backup-codes')]);
  await finishEnrolment(page);
  await here('staff-landing');

  await page.goto('/staff/account/security');
  await expect(page.getByText('This device')).toBeVisible();
  await expect(page.getByText('Safari on iOS')).toBeVisible();
  await here('security', [page.getByTestId('session-meta')]);

  /* ---------------------------------------------- staff: the two-step challenge */
  await context.clearCookies();
  await page.goto('/staff/sign-in');
  await page.getByLabel('Work email').fill(staff.email);
  await page.getByLabel('Password').fill(staff.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/staff\/two-factor/);
  await here('two-factor');
  await page.getByRole('button', { name: 'Use a backup code instead' }).click();
  await expect(page.getByLabel('Backup code')).toBeVisible();
  await here('two-factor-backup');
}
