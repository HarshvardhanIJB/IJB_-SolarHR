import AxeBuilder from '@axe-core/playwright';
import { expect, test as base, type Locator, type Page } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { closeTestDb } from './db';
import { rowsEntered } from '../shared/rows';

export type Theme = 'light' | 'dark';
export type { Page };

/** Each test gets its own client IP so the server's per-IP rate limits never couple tests. */
function randomIp(): string {
  const [a, b, c] = randomBytes(3);
  return `10.${a}.${b}.${(c! % 250) + 1}`;
}

/** Waits until React has hydrated the page (see src/components/auth/hydration-marker.tsx). */
export async function hydrated(page: Page) {
  await page.locator('html[data-hydrated]').waitFor({ state: 'attached' });
}

const hydratedAreas = /^\/(staff|candidate)(\/|$)/;

/**
 * A link in the staff sidebar, with its section opened first. Only the section that holds the
 * current page starts open (docs/DESIGN.md), so a link in another section is not reachable until its
 * heading is pressed. Returns the link, ready to click.
 */
export async function sidebarLink(page: Page, name: string | RegExp): Promise<Locator> {
  const list = page.locator('[data-nav-list]');
  const hidden = list.getByRole('link', { name, includeHidden: true }).first();
  await hidden.waitFor({ state: 'attached' });
  const section = list.locator('ul[id^="sh-nav-"]').filter({ has: hidden });
  const heading = list.locator(`button[aria-controls="${await section.getAttribute('id')}"]`);
  if ((await heading.count()) > 0 && (await heading.getAttribute('aria-expanded')) === 'false')
    await heading.click();
  const link = list.getByRole('link', { name }).first();
  await expect(link).toBeVisible();
  return link;
}

export const test = base.extend({
  // API calls made with the `request` fixture need their own client address too: without one the
  // server puts every caller in a single shared bucket per path.
  request: async ({ playwright, baseURL }, provide) => {
    const api = await playwright.request.newContext({
      baseURL: baseURL!,
      extraHTTPHeaders: { 'x-forwarded-for': randomIp() },
    });
    await provide(api);
    await api.dispose();
  },
  page: async ({ page }, provide) => {
    // Typing before hydration loses input: every navigation into the sign-in or account areas waits for it.
    const goto = page.goto.bind(page);
    page.goto = async (url, options) => {
      const response = await goto(url, options);
      if (hydratedAreas.test(new URL(page.url()).pathname)) await hydrated(page);
      return response;
    };
    await provide(page);
  },
  context: async ({ context }, provide) => {
    await context.setExtraHTTPHeaders({ 'x-forwarded-for': randomIp() });
    await provide(context);
  },
});

test.afterAll(async () => {
  await closeTestDb();
});

export { expect };

/** Stores the theme before first paint (the no-flash script applies it). */
export async function setTheme(page: Page, theme: Theme) {
  await page.addInitScript((t) => {
    try {
      localStorage.setItem('solarhr-theme', t);
    } catch {
      /* ignore */
    }
  }, theme);
}

/** Waits for fonts and the 150 ms reduced-motion fades to settle. */
export async function settle(page: Page) {
  if (hydratedAreas.test(new URL(page.url()).pathname)) await hydrated(page);
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(400);
}

/** WCAG 2.2 AA sweep of the current screen. */
export async function expectNoAxeViolations(page: Page, name: string) {
  await rowsEntered(page);
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  const summary = results.violations.map(
    (v) =>
      `${v.id} (${v.impact}): ${v.nodes.length} node(s) — ${v.nodes
        .slice(0, 3)
        .map((n) => `${n.target.join(' ')} ${n.html.slice(0, 160)}`)
        .join(' | ')}`,
  );
  expect.soft(summary, `${name}\n${summary.join('\n')}`).toEqual([]);
}

/** Console errors, failed page scripts: collected so a test can assert there were none. */
export function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(e.message));
  return errors;
}

/** The page's own alert messages (Next.js adds a second, empty alert for route announcements). */
export function alertOf(page: Page) {
  return page.locator('[role="alert"]:not(#__next-route-announcer__)');
}
