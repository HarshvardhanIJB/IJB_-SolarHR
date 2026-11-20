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

/**
 * Pins the organisation's date the screens receive from the server (`compensation.today`), so
 * baselines do not depend on the day they are taken. The answer is patched into the real
 * response, so the request and the loading path are unchanged.
 */
export async function pinOrgToday(page: Page, date: string) {
  await page.route('**/api/trpc/**', async (route) => {
    const path = decodeURIComponent(
      new URL(route.request().url()).pathname.split('/api/trpc/')[1] ?? '',
    );
    const names = path.split(',');
    if (!names.includes('compensation.today')) return route.fallback();
    const response = await route.fetch();
    const body = (await response.json()) as unknown[];
    names.forEach((name, index) => {
      if (name === 'compensation.today') body[index] = { result: { data: date } };
    });
    return route.fulfill({ response, json: body });
  });
}
