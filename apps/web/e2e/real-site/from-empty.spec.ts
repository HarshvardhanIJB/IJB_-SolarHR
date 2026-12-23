import { expect, test, type Page, type Response } from '@playwright/test';
import { hydrated } from '../auth/fixtures';
import { enrolTotp, finishEnrolment, signInStaff } from '../auth/flows';
import { REAL_SETUP_CODE } from './env';

/*
 * "Can a company be set up from empty": a real site's database made only by the real path
 * (migrations, the setup screen, reference data). The first administrator sets the site up, signs
 * in, enrols the authenticator app and opens every navigation entry. A screen may say what is not
 * set up yet; it may not crash or show a raw error. Known failures (module pages, not fixed here)
 * are listed below by route and message, so a new one fails and a fixed one is noticed.
 */

const ADMIN = {
  email: 'owner@example.test',
  password: 'a long test password, not secret',
};

/** Screens that fail on an empty company today: `route | what failed`. Reported, not fixed here. */
const KNOWN_FAILURES: readonly string[] = [];

test.describe.configure({ mode: 'serial' });

async function fill(page: Page, label: string, value: string) {
  await page.getByLabel(label, { exact: true }).fill(value);
}

test('the setup screen makes the organisation and the first administrator', async ({ page }) => {
  await page.goto('/setup');
  await expect(page.getByRole('heading', { name: 'Set up SolarHR' })).toBeVisible();
  await fill(page, 'Setup code', 'not the code');
  await fill(page, 'Organisation name', 'Example Solar Works (test)');
  await fill(page, 'Registered name', 'Example Solar Works Private Limited');
  await fill(page, 'Short code (for example HQ)', 'ESW');
  await fill(page, 'Company PAN', 'AAJCE4821K');
  await fill(page, 'Registered address', '1 Example Road');
  await fill(page, 'City', 'Pune');
  await fill(page, 'State code (for example MH)', 'MH');
  await fill(page, 'PIN code', '411001');
  await fill(page, 'Full name', 'Example Owner');
  await fill(page, 'Work email', ADMIN.email);
  await fill(page, 'Password', ADMIN.password);
  await fill(page, 'Password again', ADMIN.password);
  await page.getByRole('button', { name: 'Set up and continue' }).click();
  await expect(page.getByText('That setup code is not right.')).toBeVisible();

  await fill(page, 'Setup code', REAL_SETUP_CODE);
  await page.getByRole('button', { name: 'Set up and continue' }).click();
  await expect(page.getByRole('heading', { name: 'Your organisation is ready' })).toBeVisible({
    timeout: 120_000,
  });

  // Used once: from now on the address does not exist.
  const again = await page.goto('/setup');
  expect(again?.status()).toBe(404);
});

test('the administrator signs in, enrols two-factor and opens every navigation entry', async ({
  page,
}) => {
  test.setTimeout(600_000);
  await signInStaff(page, ADMIN);
  await enrolTotp(page, ADMIN);
  await finishEnrolment(page);
  await hydrated(page);

  const entries = await page
    .locator('aside[data-sh-chrome] a[href], header[data-sh-chrome] a[href]')
    .evaluateAll((els) => els.map((el) => new URL((el as HTMLAnchorElement).href).pathname));
  const routes = [...new Set(['/staff', ...entries])].filter((p) => p.startsWith('/staff'));
  expect(routes.length).toBeGreaterThan(5);

  const failures: string[] = [];
  let current = '';
  const onResponse = async (response: Response) => {
    const url = new URL(response.url());
    if (!url.pathname.startsWith('/api/trpc/') || response.status() < 500) return;
    let message = String(response.status());
    try {
      const body = (await response.json()) as unknown;
      const items = Array.isArray(body) ? body : [body];
      const error = items
        .map((i) => (i as { error?: { message?: string; data?: { path?: string } } }).error)
        .find(Boolean);
      if (error) message = `${error.data?.path ?? ''} ${error.message ?? ''}`.trim().slice(0, 160);
    } catch {
      // Not JSON: the status says enough.
    }
    const line = `${current} | request ${message}`;
    if (!failures.includes(line)) failures.push(line);
  };
  page.on('response', onResponse);

  for (const route of routes) {
    current = route;
    const response = await page.goto(route);
    const status = response?.status() ?? 0;
    if (status >= 500) failures.push(`${route} | page ${status}`);
    await page.waitForLoadState('networkidle').catch(() => undefined);
    const text = await page.locator('body').innerText();
    const raw = text.match(
      /Application error|Internal Server Error|Unhandled Runtime Error|\berrors\.[a-z][\w.]+/,
    );
    if (raw) failures.push(`${route} | shows "${raw[0]}"`);
  }
  page.off('response', onResponse);

  const unknown = failures.filter((f) => !KNOWN_FAILURES.includes(f));
  const fixed = KNOWN_FAILURES.filter((f) => !failures.includes(f));
  test.info().annotations.push({ type: 'failures', description: failures.join('\n') || 'none' });
  expect(unknown, 'screens that crash or show a raw error').toEqual([]);
  expect(fixed, 'known failures that no longer happen: remove them from the list').toEqual([]);
});
