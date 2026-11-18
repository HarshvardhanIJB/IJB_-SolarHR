import { expect, test } from '@playwright/test';

test('home page loads and shows the health result', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'SolarHR' })).toBeVisible();
  await expect(page.getByTestId('health')).toContainText(/API|unavailable/);
});
