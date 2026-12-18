import type { Page } from '@playwright/test';

/**
 * Makes the page ask again for everything on screen, as returning to the tab does: React Query
 * refetches every stale query when the tab becomes visible. Used with a route that fails the
 * request, to see a screen survive a background refresh that fails.
 */
export async function refreshInBackground(page: Page): Promise<void> {
  await page.evaluate(() => {
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
    window.dispatchEvent(new Event('focus'));
  });
}
