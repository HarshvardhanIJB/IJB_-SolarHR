import { expect, test } from '@playwright/test';

// Default deployment (demo mode off, no site password): none of the demo site's features exist.
test('demo mode off: no banner, no panel, no endpoints, no codes on screen', async ({
  page,
  request,
}) => {
  await page.goto('/staff/sign-in');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect(page.locator('[data-demo-banner]')).toHaveCount(0);
  await expect(page.locator('[data-demo-panel]')).toHaveCount(0);

  // The panel's sign-in does not exist.
  const signIn = await request.post('/api/auth/demo/sign-in', { data: { key: 'hradmin' } });
  expect(signIn.status()).toBe(404);

  // A code request answers as it always did: no code in the response, none on screen.
  const sent = await request.post('/api/auth/phone-number/send-otp', {
    data: { phoneNumber: '+919000066611' },
    headers: { 'x-forwarded-for': '10.66.1.1' },
  });
  expect(JSON.stringify(await sent.json())).not.toContain('demoCode');
  await page.goto('/candidate/sign-in');
  await page.getByLabel('Mobile number').fill('9000066612');
  await page.getByRole('button', { name: 'Send code' }).click();
  await expect(page.getByLabel('6-digit code')).toBeVisible();
  await expect(page.locator('[data-demo-code-notice]')).toHaveCount(0);

  // No suggestion box, no password screen, no export.
  expect((await request.get('/api/demo/suggestions/export')).status()).toBeGreaterThanOrEqual(401);
  await page.goto('/site-password');
  await expect(page).toHaveURL(/\/$/);
  expect((await request.get('/api/health')).status()).toBe(200);
});
