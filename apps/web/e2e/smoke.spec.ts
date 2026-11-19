import { expect, test } from '@playwright/test';

test('home page loads and shows the health result', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'SolarHR' })).toBeVisible();
  // The first API request compiles the route (auth and database code) on the dev server, which
  // can take longer than the default 5 s when other browser tests run in parallel.
  await expect(page.getByTestId('health')).toContainText(/API|unavailable/, { timeout: 30_000 });
});
