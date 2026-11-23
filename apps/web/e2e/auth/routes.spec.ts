import { createStaff, randomPhone } from './db';
import { enrolTotpViaApi, fillStaffSignIn, requestCandidateCode, typeCode } from './flows';
import { expect, test } from './fixtures';
import { totpCode } from './totp';

test('signed-out visitors to a protected route are sent to sign-in and back afterwards', async ({
  page,
  request,
  baseURL,
}) => {
  const staff = await createStaff();
  const { secret } = await enrolTotpViaApi(request, baseURL!, staff);

  await page.goto('/staff/account/security?tab=sessions');
  await expect(page).toHaveURL(
    /\/staff\/sign-in\?next=%2Fstaff%2Faccount%2Fsecurity%3Ftab%3Dsessions/,
  );
  await fillStaffSignIn(page, staff);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/staff\/two-factor\?next=/);
  await typeCode(page, totpCode(secret));
  await expect(page).toHaveURL(/\/staff\/account\/security\?tab=sessions$/);
});

test('candidates are sent to the candidate sign-in and back', async ({ page }) => {
  await page.goto('/candidate');
  await expect(page).toHaveURL(/\/candidate\/sign-in\?next=%2Fcandidate$/);
  const phone = randomPhone();
  const code = await requestCandidateCode(page, phone.slice(3));
  await typeCode(page, code);
  await expect(page).toHaveURL(/\/candidate$/);
});

test('/showcase, the home page and the API stay reachable without signing in', async ({
  page,
  request,
}) => {
  await page.goto('/showcase');
  await expect(page).toHaveURL(/\/showcase$/);
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
  await page.goto('/showcase/portal');
  await expect(page).toHaveURL(/\/showcase\/portal$/);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'SolarHR' })).toBeVisible();
  const health = await request.get('/api/trpc/health');
  expect(health.status()).toBe(200);
  const session = await request.get('/api/auth/get-session');
  expect(session.status()).toBe(200);
});

test('signed-in people do not see sign-in screens and cannot enter the other area', async ({
  page,
}) => {
  // A signed-in candidate.
  const phone = randomPhone();
  const code = await requestCandidateCode(page, phone.slice(3));
  await typeCode(page, code);
  await expect(page).toHaveURL(/\/candidate$/);
  await page.goto('/candidate/sign-in');
  await expect(page).toHaveURL(/\/candidate$/);
  // The front page sends a signed-in person to their own home.
  await page.goto('/');
  await expect(page).toHaveURL(/\/candidate$/);
  await page.goto('/staff/sign-in');
  await expect(page).toHaveURL(/\/candidate$/);
  await page.goto('/staff/account/security');
  await expect(page).toHaveURL(/\/candidate$/);
});

test('a staff user never lands in the candidate portal', async ({ page, request, baseURL }) => {
  const staff = await createStaff();
  const { secret } = await enrolTotpViaApi(request, baseURL!, staff);
  await page.goto('/staff/sign-in');
  await fillStaffSignIn(page, staff);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await typeCode(page, totpCode(secret));
  await expect(page).toHaveURL(/\/staff$/);
  await page.goto('/candidate');
  await expect(page).toHaveURL(/\/staff$/);
  await page.goto('/staff/sign-in');
  await expect(page).toHaveURL(/\/staff$/);
});

test('the return address cannot be used to leave the site', async ({ page, request, baseURL }) => {
  const staff = await createStaff();
  const { secret } = await enrolTotpViaApi(request, baseURL!, staff);
  await page.goto('/staff/sign-in?next=//evil.example/phish');
  await fillStaffSignIn(page, staff);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await typeCode(page, totpCode(secret));
  await expect(page).toHaveURL(/\/staff$/);
  expect(new URL(page.url()).origin).toBe(new URL(baseURL!).origin);
});
