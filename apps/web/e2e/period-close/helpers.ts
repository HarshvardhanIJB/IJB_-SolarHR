import type { Browser, BrowserContext, Page } from '@playwright/test';
import { expect } from '../auth/fixtures';

/** A raw translation key or engine key on screen is a defect. */
export async function expectNoRawKeys(page: Page, name: string) {
  const text = await page.evaluate(() => document.body.innerText);
  const found = text.match(
    /\b(periodClose|attendance|leave|errors|approvals|notifications|hiring)\.[A-Za-z_]+(\.[A-Za-z_]+)*/g,
  );
  expect(found ?? [], `${name}: raw keys on screen`).toEqual([]);
}

export async function open(page: Page, path: string) {
  await page.goto(path);
  await page.locator('html[data-hydrated]').waitFor({ state: 'attached' });
}

/** A session with its own browser context, signed in from a saved state. */
export async function session(
  browser: Browser,
  baseURL: string,
  state: string,
  size = { width: 1440, height: 900 },
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({
    baseURL,
    storageState: state,
    viewport: size,
    reducedMotion: 'reduce',
    locale: 'en-GB',
  });
  return { context, page: await context.newPage() };
}

/** Presses Tab until the focused element matches the selector (fails after a bounded number of tabs). */
export async function tabTo(page: Page, selector: string, limit = 120) {
  for (let i = 0; i < limit; i += 1) {
    if (await page.evaluate((s) => document.activeElement?.matches(s) ?? false, selector)) return;
    await page.keyboard.press('Tab');
  }
  throw new Error(`Never reached ${selector} with Tab`);
}

/** Presses Tab until the focused element matches the selector and its text contains `text`. */
export async function tabToText(page: Page, selector: string, text: string, limit = 120) {
  for (let i = 0; i < limit; i += 1) {
    const found = await page.evaluate(
      ([s, t]) =>
        (document.activeElement?.matches(s!) ?? false) &&
        (document.activeElement?.textContent ?? '').includes(t!),
      [selector, text],
    );
    if (found) return;
    await page.keyboard.press('Tab');
  }
  throw new Error(`Never reached ${selector} containing "${text}" with Tab`);
}
