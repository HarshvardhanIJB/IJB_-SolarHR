import { expect, type APIRequestContext, type Page } from '@playwright/test';
import type { TestStaff } from './db';
import { hydrated } from './fixtures';
import { latestOtp, otpCount } from './otp';
import { totpCode } from './totp';

/**
 * The first arrival at /staff after a sign-in (and at the sign-in screen after a sign-out) can be the
 * first time the development server compiles that screen, which takes far longer than the default 15 s
 * on a loaded machine. Same allowance as `open()` in the real-site specs; the assertion itself is unchanged.
 */
const FIRST_NAVIGATION = { timeout: 90_000 };

export const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

/** Types a 6-digit code into the segmented input (focus starts on the first box). */
export async function typeCode(page: Page, code: string) {
  await page.getByRole('textbox', { name: 'Digit 1 of 6' }).first().focus();
  await page.keyboard.type(code);
}

export async function fillStaffSignIn(page: Page, staff: Pick<TestStaff, 'email' | 'password'>) {
  await page.getByLabel('Work email').fill(staff.email);
  await page.getByLabel('Password').fill(staff.password);
}

export async function signInStaff(
  page: Page,
  staff: Pick<TestStaff, 'email' | 'password'>,
  path = '/staff/sign-in',
) {
  await page.goto(path);
  await fillStaffSignIn(page, staff);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

/** Runs the whole two-step set-up wizard on /staff/setup-two-factor; returns what was shown. */
export async function enrolTotp(page: Page, staff: Pick<TestStaff, 'password'>) {
  await expect(page).toHaveURL(/\/staff\/setup-two-factor/, FIRST_NAVIGATION);
  await hydrated(page);
  await page.getByLabel('Password').fill(staff.password);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('img', { name: /QR code/ })).toBeVisible();
  const secret = (await page.getByTestId('totp-secret').textContent())?.trim() ?? '';
  expect(secret.length).toBeGreaterThan(10);
  await typeCode(page, totpCode(secret));
  await expect(page.getByTestId('backup-codes')).toBeVisible();
  const backupCodes = await page
    .getByTestId('backup-codes')
    .getByRole('listitem')
    .allTextContents();
  expect(backupCodes.length).toBeGreaterThanOrEqual(5);
  return { secret, backupCodes };
}

export async function finishEnrolment(page: Page) {
  await page.getByRole('checkbox', { name: /saved my backup codes/ }).check();
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(page).toHaveURL(/\/staff$/, FIRST_NAVIGATION);
}

export async function signOutStaff(page: Page) {
  await hydrated(page);
  await page.getByRole('button', { name: /Account menu for/ }).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/staff\/sign-in/, FIRST_NAVIGATION);
}

/**
 * Enrols two-step verification through the API (fast set-up for tests that are about something
 * else). `http` must have its own cookie jar. Returns the TOTP secret and backup codes.
 */
export async function enrolTotpViaApi(
  http: APIRequestContext,
  baseURL: string,
  staff: Pick<TestStaff, 'email' | 'password'>,
) {
  const headers = { origin: baseURL };
  const signIn = await http.post('/api/auth/sign-in/email', {
    headers,
    data: { email: staff.email, password: staff.password },
  });
  expect(signIn.ok()).toBe(true);
  const enable = await http.post('/api/auth/two-factor/enable', {
    headers,
    data: { password: staff.password },
  });
  expect(enable.ok()).toBe(true);
  const body = (await enable.json()) as { totpURI: string; backupCodes: string[] };
  const secret = new URL(body.totpURI).searchParams.get('secret') ?? '';
  const verify = await http.post('/api/auth/two-factor/verify-totp', {
    headers,
    data: { code: totpCode(secret) },
  });
  expect(verify.ok()).toBe(true);
  return { secret, backupCodes: body.backupCodes };
}

/** Candidate sign-in up to the code screen; returns the code the server sent. */
export async function requestCandidateCode(page: Page, nationalNumber: string) {
  const phone = `+91${nationalNumber}`;
  const before = await otpCount(phone, 'verify');
  await page.goto('/candidate/sign-in');
  await page.getByLabel('Mobile number').fill(nationalNumber);
  await page.getByRole('button', { name: 'Send code' }).click();
  await expect(page.getByRole('heading', { name: 'Enter your code' })).toBeVisible();
  return latestOtp(phone, 'verify', before);
}
