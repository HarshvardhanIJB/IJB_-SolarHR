import { expect, type Page } from '@playwright/test';

/**
 * The way a keyboard user starts on a staff page: the first Tab reaches the shell's "Skip to content"
 * link, and Enter moves focus to the page's main area, past the navigation. Tests that then Tab
 * through the page do not count the navigation's entries, which grow with every package.
 */
export async function skipToContent(page: Page): Promise<void> {
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('main#main')).toBeFocused();
}
