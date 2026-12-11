import type { Browser, Locator, Page } from '@playwright/test';
import { expect, expectNoAxeViolations, setTheme } from '../auth/fixtures';
import { ready } from '../hiring/session';
import { DATE_TEXT, expectScreen, type FixedText } from '../shared/screen';

/*
 * One check for every offboarding screen: no raw keys, WCAG 2.2 AA (axe), no sideways scroll and a
 * picture of the content with dates made the same length.
 */

export const THEMES = ['light', 'dark'] as const;

export async function check(
  page: Page,
  name: string,
  theme: string,
  mask: Locator[] = [],
  fixed: FixedText[] = [],
) {
  await ready(page);
  const text = await page.evaluate(() => {
    const copy = document.body.cloneNode(true) as HTMLElement;
    copy.querySelectorAll('script, style, noscript, template').forEach((el) => el.remove());
    return copy.textContent ?? '';
  });
  expect(text.match(/\b(offboarding|records)\.[a-z_]+\.[a-zA-Z_]+\b/)?.[0] ?? '').toBe('');
  expect(text.match(/\berrors\.[a-z]+\./)?.[0] ?? '').toBe('');
  await expectNoAxeViolations(page, `${name} ${theme}`);
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  await page.setViewportSize({
    width: page.viewportSize()!.width,
    height: Math.min(Math.max(height, 600), 12000),
  });
  await page.evaluate(() => window.scrollTo(0, 0));
  await ready(page);
  await expectScreen(page, `${name}-${theme}.png`, { mask, fixedText: [...DATE_TEXT, ...fixed] });
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
    `${name} ${theme} scrolls sideways`,
  ).toBe(true);
}

export async function sessionOf(
  browser: Browser,
  baseURL: string,
  viewport: { width: number; height: number },
  theme: string,
  storageState: string,
) {
  const context = await browser.newContext({
    baseURL,
    storageState,
    viewport,
    locale: 'en-GB',
    reducedMotion: 'reduce',
    deviceScaleFactor: viewport.width < 500 ? 2 : 1,
  });
  const page = await context.newPage();
  await setTheme(page, theme as 'light');
  return { context, page };
}
