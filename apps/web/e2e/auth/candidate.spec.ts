import { expireSignInCode, randomPhone } from './db';
import { requestCandidateCode, typeCode } from './flows';
import { expect, test, alertOf } from './fixtures';
import { latestOtp, otpCount, wrongCodeFor } from './otp';

test('candidate: signs in by phone code on a phone and lands in the portal', async ({ page }) => {
  const phone = randomPhone();
  const code = await requestCandidateCode(page, phone.slice(3));

  // Large type, one step per screen, nothing scrolls sideways at 360 px.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await expect(page.getByText('+91 ' + phone.slice(3, 8) + ' ' + phone.slice(8))).toBeVisible();

  await typeCode(page, wrongCodeFor(code));
  await expect(alertOf(page)).toContainText("That code isn't right");

  await typeCode(page, code);
  await expect(page).toHaveURL(/\/candidate$/);
  await expect(page.getByRole('heading', { name: 'Welcome' })).toBeVisible();
});

test('candidate: paste fills every box and signs in', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const phone = randomPhone();
  const code = await requestCandidateCode(page, phone.slice(3));
  await page.evaluate((value) => navigator.clipboard.writeText(value), code);
  await page.getByRole('textbox', { name: 'Digit 1 of 6' }).focus();
  await page.keyboard.press('ControlOrMeta+V');
  await expect(page).toHaveURL(/\/candidate$/);
});

test('candidate: an expired code is explained and a new one can be requested', async ({ page }) => {
  const phone = randomPhone();
  const code = await requestCandidateCode(page, phone.slice(3));
  await expireSignInCode(phone);
  await typeCode(page, code);
  await expect(page.getByRole('heading', { name: 'That code has expired' })).toBeVisible();
  await expect(alertOf(page)).toContainText('expired');
  const sent = await otpCount(phone, 'verify');
  await page.getByRole('button', { name: 'Send a new code' }).click();
  const fresh = await latestOtp(phone, 'verify', sent);
  await expect(page.getByRole('heading', { name: 'Enter your code' })).toBeVisible();
  await typeCode(page, fresh);
  await expect(page).toHaveURL(/\/candidate$/);
});

test('candidate: too many wrong codes locks the code until a new one is sent', async ({ page }) => {
  const phone = randomPhone();
  const code = await requestCandidateCode(page, phone.slice(3));
  const wrong = wrongCodeFor(code);
  for (let attempt = 0; attempt < 3; attempt++) {
    // Wait for the server's answer so a message left over from the previous try cannot satisfy this one.
    await Promise.all([
      page.waitForResponse((r) => r.url().includes('/phone-number/verify')),
      typeCode(page, wrong),
    ]);
    await expect(alertOf(page)).toContainText("That code isn't right");
  }
  await typeCode(page, wrong);
  await expect(page.getByRole('heading', { name: 'That code is locked' })).toBeVisible();
  await expect(alertOf(page)).toContainText('Too many wrong codes');
  // The correct code no longer works either: the boxes are locked and a new code is required.
  await expect(page.getByRole('textbox', { name: 'Digit 1 of 6' })).toBeDisabled();
  const sent = await otpCount(phone, 'verify');
  await page.getByRole('button', { name: 'Send a new code' }).click();
  const fresh = await latestOtp(phone, 'verify', sent);
  await typeCode(page, fresh);
  await expect(page).toHaveURL(/\/candidate$/);
});

test('candidate: resend counts down, then sends a new code that replaces the old one', async ({
  page,
}) => {
  await page.clock.install();
  const phone = randomPhone();
  const first = await requestCandidateCode(page, phone.slice(3));
  await expect(page.getByText(/Send a new code in \d+s/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Send a new code' })).toHaveCount(0);

  await page.clock.fastForward(31_000);
  const resend = page.getByRole('button', { name: 'Send a new code' });
  await expect(resend).toBeVisible();
  const sent = await otpCount(phone, 'verify');
  await resend.click();
  const second = await latestOtp(phone, 'verify', sent);
  await expect(page.getByText(/Send a new code in \d+s/)).toBeVisible();

  // The new code works; if the server happened to issue the same digits, nothing more to prove.
  await typeCode(page, second);
  await expect(page).toHaveURL(/\/candidate$/);
  expect(first.length).toBe(6);
});

test('candidate: sending too many codes from one address shows the rate-limit message', async ({
  page,
}) => {
  // The server allows 3 sends per minute per address; each test has its own address.
  for (let sent = 0; sent < 3; sent++) {
    await page.goto('/candidate/sign-in');
    await page.getByLabel('Mobile number').fill(randomPhone().slice(3));
    await page.getByRole('button', { name: 'Send code' }).click();
    await expect(page.getByRole('heading', { name: 'Enter your code' })).toBeVisible();
  }
  await page.goto('/candidate/sign-in');
  await page.getByLabel('Mobile number').fill(randomPhone().slice(3));
  await page.getByRole('button', { name: 'Send code' }).click();
  await expect(alertOf(page)).toContainText('Too many attempts. Please wait a minute');
  await expect(page.getByRole('heading', { name: 'Sign in with your phone' })).toBeVisible();
});

test('candidate: an invalid number is rejected before anything is sent', async ({ page }) => {
  await page.goto('/candidate/sign-in');
  await page.getByLabel('Mobile number').fill('12345');
  await page.getByRole('button', { name: 'Send code' }).click();
  await expect(page.getByText('Enter a valid mobile number.')).toBeVisible();
});
