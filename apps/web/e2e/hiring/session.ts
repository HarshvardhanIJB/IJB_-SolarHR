import { expect, type Browser, type Page } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { enrolTotpViaApi } from '../auth/flows';
import { hydrated } from '../auth/fixtures';
import { createHiringStaff, type HiringStaff } from './support';

/** A signed-in staff session of a new user (own cookies and client address; two-step verified through the API). */
export async function staffSession(
  browser: Browser,
  baseURL: string,
  name: string,
  roleKey: string,
  options: { scope?: { department: string }; width?: number; height?: number } = {},
) {
  const [a, b, c] = randomBytes(3);
  const context = await browser.newContext({
    baseURL,
    viewport: { width: options.width ?? 1440, height: options.height ?? 900 },
    reducedMotion: 'reduce',
    extraHTTPHeaders: { 'x-forwarded-for': `10.${a}.${b}.${(c! % 250) + 1}` },
  });
  const staff: HiringStaff = await createHiringStaff(name, roleKey, options.scope);
  await enrolTotpViaApi(context.request, baseURL, staff);
  const page = await context.newPage();
  const goto = page.goto.bind(page);
  page.goto = async (url, opts) => {
    const response = await goto(url, opts);
    if (/^\/(staff|candidate)(\/|$)/.test(new URL(page.url()).pathname)) await hydrated(page);
    return response;
  };
  return { context, page: page as Page, staff };
}

/** A signed-out visitor on a phone (own client address), like someone opening a shared link. */
export async function visitor(browser: Browser, baseURL: string, phone = true) {
  const [a, b, c] = randomBytes(3);
  const context = await browser.newContext({
    baseURL,
    ...(phone
      ? { viewport: { width: 360, height: 780 }, deviceScaleFactor: 2, hasTouch: true }
      : { viewport: { width: 1440, height: 900 } }),
    reducedMotion: 'reduce',
    extraHTTPHeaders: { 'x-forwarded-for': `10.${a}.${b}.${(c! % 250) + 1}` },
  });
  const page = await context.newPage();
  return { context, page };
}

/**
 * Motion has finished: every element that animates its opacity or position has the same values on
 * several frames in a row (no fixed wait). Old wizard steps that are still leaving are gone by then.
 */
export async function settleMotion(page: Page) {
  let previous = '';
  let still = 0;
  await expect
    .poll(
      async () => {
        const signature = await page.evaluate(
          () =>
            new Promise<string>((resolve) =>
              requestAnimationFrame(() =>
                resolve(
                  [...document.querySelectorAll('[style*="opacity"], [style*="transform"]')]
                    .map((e) => {
                      const s = getComputedStyle(e);
                      return `${s.opacity}${s.transform}`;
                    })
                    .join('|') +
                    `#${document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).length}`,
                ),
              ),
            ),
        );
        still = signature === previous ? still + 1 : 0;
        previous = signature;
        return still >= 4;
      },
      // Bounded: a page that keeps a decorative animation going is checked as it is.
      { message: 'waiting for motion to settle', timeout: 8_000 },
    )
    .toBe(true)
    .catch(() => undefined);
}

/** The page is hydrated (staff, candidate and career pages all carry the marker) and still. */
export async function ready(page: Page, options: { network?: boolean } = {}) {
  await page.locator('html[data-hydrated]').waitFor({ state: 'attached' });
  // A page that shows a PDF in a frame never goes quiet: those callers skip the network wait.
  if (options.network !== false) await page.waitForLoadState('networkidle');
  await page.evaluate(() => document.fonts.ready);
  await settleMotion(page);
}

/**
 * Runs the accessibility sweep on the current screen in both themes (the theme is switched in
 * place, for screens that cannot be reloaded, such as a confirmation).
 */
export async function axeBothThemes(page: Page, name: string, options: { network?: boolean } = {}) {
  const { expectNoAxeViolations } = await import('../auth/fixtures');
  await ready(page, options);
  await expectNoAxeViolations(page, `${name} light`);
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  await expect
    .poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor))
    .toBe('rgb(13, 17, 23)');
  await ready(page, options);
  await expectNoAxeViolations(page, `${name} dark`);
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
  await expect
    .poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor))
    .not.toBe('rgb(13, 17, 23)');
}
