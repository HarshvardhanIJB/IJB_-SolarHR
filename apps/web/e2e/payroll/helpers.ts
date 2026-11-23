import type { Browser, BrowserContext, Page } from '@playwright/test';
import { expect } from '../auth/fixtures';

/** A raw translation key or engine key on screen is a defect. */
export async function expectNoRawKeys(page: Page, name: string) {
  const text = await page.evaluate(() => document.body.innerText);
  const found = text.match(
    /\b(payrollRun|payroll|periodClose|attendance|leave|errors|approvals|notifications|hiring|tax\.sheet)\.[A-Za-z_]+(\.[A-Za-z_]+)*/g,
  );
  expect(found ?? [], `${name}: raw keys on screen`).toEqual([]);
  // Keys of the law, of tax-sheet lines and other snake_case names are not words either. The formula
  // traces (monospace lists) show the rules' own names on purpose and are left out.
  const machine = await page.evaluate(() => {
    const clone = document.body.cloneNode(true) as HTMLElement;
    clone.querySelectorAll('script, style, noscript, .font-mono').forEach((n) => n.remove());
    return clone.textContent ?? '';
  });
  const snake = machine.match(/\b[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)+\b/g);
  expect(snake ?? [], `${name}: snake_case names on screen`).toEqual([]);
  expect(machine, `${name}: law key on screen`).not.toMatch(/\bit_act_\d+/);
}

/** A six-figure amount is grouped the Indian way (₹3,00,000), never the Western way (₹300,000). */
export async function expectIndianGrouping(page: Page, name: string) {
  const text = await page.evaluate(() => document.body.innerText);
  const western = text.match(/₹[−-]?\d*\d{3},\d{3}\b/g);
  expect(western ?? [], `${name}: Western digit grouping`).toEqual([]);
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
export async function tabTo(page: Page, selector: string, limit = 160) {
  for (let i = 0; i < limit; i += 1) {
    if (await page.evaluate((s) => document.activeElement?.matches(s) ?? false, selector)) return;
    await page.keyboard.press('Tab');
  }
  throw new Error(`Could not tab to ${selector}`);
}

/**
 * Makes the viewport as tall as the page, so a full-page picture shows the page from its top with a
 * fixed bar (the phone's bottom navigation) where it really is, at the foot of the page, and no content
 * hidden behind it. Taller than the first guess may be needed once the layout reflows, so it settles.
 */
export async function fitViewportToPage(page: Page) {
  const width = page.viewportSize()?.width ?? 360;
  for (let i = 0; i < 4; i += 1) {
    const height = await page.evaluate(() =>
      Math.ceil(Math.max(document.documentElement.scrollHeight, document.body.scrollHeight)),
    );
    if (Math.abs(height - (page.viewportSize()?.height ?? 0)) <= 1) break;
    await page.setViewportSize({ width, height });
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve(null))));
  }
  await page.evaluate(() => window.scrollTo(0, 0));
}
