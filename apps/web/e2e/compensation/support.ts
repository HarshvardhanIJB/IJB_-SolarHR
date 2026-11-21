import type { Browser, Page } from '@playwright/test';
import { hydrated } from '../auth/fixtures';

/** A signed-in browser session from a saved state; every navigation waits for hydration. */
export async function sessionFrom(
  browser: Browser,
  baseURL: string,
  storageState: string,
  options: { timezoneId?: string } = {},
) {
  const context = await browser.newContext({
    baseURL,
    storageState,
    ...(options.timezoneId ? { timezoneId: options.timezoneId } : {}),
    viewport: { width: 1440, height: 900 },
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  const goto = page.goto.bind(page);
  page.goto = async (url, options) => {
    const response = await goto(url, options);
    await hydrated(page);
    return response;
  };
  return { context, page: page as Page };
}

/** Picks an option of a Combobox by its accessible name. */
export async function pickOption(page: Page, comboboxName: string, option: string) {
  await page.getByRole('combobox', { name: comboboxName, exact: true }).click();
  await page.getByRole('option', { name: option }).first().click();
}
