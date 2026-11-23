import { expect, test } from '@playwright/test';

test('front page welcomes a visitor and the API is healthy', async ({ page, request }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'SolarHR' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Staff sign in' })).toBeVisible();
  // The first API request compiles the route (auth and database code) on the dev server, which
  // can take longer than the default 5 s when other browser tests run in parallel.
  const health = await request.get('/api/health?deep=1', { timeout: 30_000 });
  expect(health.status()).toBe(200);
  expect(await health.json()).toMatchObject({ ok: true, database: { ok: true } });
});
