import { readFile } from 'node:fs/promises';
import {
  collectErrors,
  expect,
  hydrated,
  setTheme,
  settle,
  test,
  type Page,
} from '../auth/fixtures';
import { typeCode } from '../auth/flows';
import {
  PEOPLE,
  RAW_ROLE_KEY,
  SCREENS_PAGE,
  seedScreenSuggestions,
  siteCookie,
  SITE_PASSWORD,
} from './env';
import { expectScreen } from '../shared/screen';

// Browser story of demo mode (the hosted dev site): site password, banner, "sign in as" panel,
// phone code shown on screen, suggestions from every kind of person, read and exported by an admin.
// Runs against its own server and database (playwright.config.ts): `pnpm test:e2e --project=demo`.
test.skip(!process.env.E2E_DEMO_BASE, 'The demo project runs with --project=demo');

const signInAs = async (page: Page, key: string) => {
  await page.goto('/staff/sign-in');
  await page.locator(`[data-demo-person="${key}"]`).click();
  await expect(page).toHaveURL(key === 'candidate' ? /\/candidate$/ : /\/staff$/);
  // A full navigation: typing or clicking before React has taken over loses the input.
  await hydrated(page);
};

test.beforeEach(async ({ context, baseURL }) => {
  await context.addCookies([siteCookie(baseURL!)]);
});

test('site password: everything asks for it once, API routes included', async ({
  browser,
  baseURL,
}) => {
  const context = await browser.newContext({ baseURL: baseURL! });
  const page = await context.newPage();
  const api = await context.request.get('/api/trpc/health');
  expect(api.status()).toBe(401);
  expect((await context.request.get('/api/health')).status()).toBe(200);

  await page.goto('/staff/leave');
  await expect(page).toHaveURL(/\/site-password\?next=%2Fstaff%2Fleave/);
  await expect(page.getByRole('heading', { name: 'Site password' })).toBeVisible();
  // The banner is on this screen too.
  await expect(page.locator('[data-demo-banner]')).toContainText('invented data');

  await page.getByLabel('Site password').fill('not-the-password');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText("That isn't the site password")).toBeVisible();

  await page.getByLabel('Site password').fill(SITE_PASSWORD);
  await page.getByRole('button', { name: 'Continue' }).click();
  // Through the gate: the visitor goes on to where they were headed (and is sent to sign in).
  await expect(page).toHaveURL(/\/staff\/sign-in\?next=%2Fstaff%2Fleave$/);
  expect((await context.request.get('/api/trpc/health')).status()).toBe(200);
  await context.close();
});

test('banner and "sign in as" panel: every listed role gets in', async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto('/staff/sign-in');
  await expect(page.locator('[data-demo-banner]')).toContainText('Demo.');
  const panel = page.locator('[data-demo-panel]');
  await expect(panel).toBeVisible();
  for (const [, label] of PEOPLE)
    await expect(panel.getByText(label, { exact: true })).toBeVisible();

  for (const [key, label] of PEOPLE) {
    await signInAs(page, key);
    await expect(page.locator('[data-demo-banner]')).toBeVisible();
    // Every signed-in screen offers the suggestion button.
    await expect(page.getByTestId('suggest-open')).toBeVisible();
    // Not asked for a second factor: the organisation setting is off on the demo organisation.
    await expect(page).not.toHaveURL(/setup-two-factor|two-factor/);
    void label;
    await page.context().clearCookies({ name: /session/ });
  }
  expect(errors.filter((m) => !/status of 4\d\d/.test(m))).toEqual([]);
});

test('front page: in demo mode the staff sign-in says demo people can be chosen', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: 'SolarHR' })).toBeVisible();
  await expect(page.getByTestId('home-demo-hint')).toContainText('demo people');
  await page.getByTestId('home-staff').click();
  await expect(page).toHaveURL(/\/staff\/sign-in$/);
  await expect(page.locator('[data-demo-panel]')).toBeVisible();
});

test('candidate signs in with the code shown on the screen', async ({ page }) => {
  await page.goto('/candidate/sign-in');
  await page.getByLabel('Mobile number').fill('9000044501');
  await page.getByRole('button', { name: 'Send code' }).click();
  const notice = page.locator('[data-demo-code-notice]');
  await expect(notice).toContainText('No message is sent');
  const code = (await notice.locator('strong').innerText()).trim();
  expect(code).toMatch(/^\d{6}$/);
  await typeCode(page, code);
  await expect(page).toHaveURL(/\/candidate$/);
  await expect(page.getByTestId('suggest-open')).toBeVisible();
});

test('first-password flow shows its code too', async ({ page }) => {
  await page.goto('/staff/reset-password');
  await page.getByLabel('Mobile number').fill('9000000002');
  await page.getByRole('button', { name: 'Send code' }).click();
  const code = (await page.locator('[data-demo-code-notice] strong').innerText()).trim();
  expect(code).toMatch(/^\d{6}$/);
});

test('suggestions: left from any screen, read and exported by an admin, marked as noted', async ({
  page,
}) => {
  const note = `Make the leave balance bigger ${Date.now()}`;
  await signInAs(page, 'employee');
  await page.goto('/staff/leave');
  await page.getByTestId('suggest-open').click();
  await page.getByTestId('suggest-text').fill(note);
  await page.getByTestId('suggest-send').click();
  await expect(page.getByText('Thank you. Your suggestion was saved.')).toBeVisible();

  const candidateNote = `The steps are clear ${Date.now()}`;
  await page.context().clearCookies({ name: /session/ });
  await signInAs(page, 'candidate');
  await page.getByTestId('suggest-open').click();
  await page.getByTestId('suggest-text').fill(candidateNote);
  await page.getByTestId('suggest-send').click();
  await expect(page.getByText('Thank you. Your suggestion was saved.')).toBeVisible();

  // Employees cannot read the list; the admin sees both, newest first, with page and role.
  await page.context().clearCookies({ name: /session/ });
  await signInAs(page, 'employee');
  expect((await page.request.get('/api/demo/suggestions/export')).status()).toBe(403);
  await page.context().clearCookies({ name: /session/ });
  await signInAs(page, 'hradmin');
  // Only the section of the current page starts open in the sidebar; the suggestions are in Settings.
  const settings = page
    .getByRole('navigation')
    .first()
    .getByRole('button', { name: /^Settings/ });
  if ((await settings.getAttribute('aria-expanded')) === 'false') await settings.click();
  await expect(settings).toHaveAttribute('aria-expanded', 'true');
  await page.getByRole('link', { name: 'Demo suggestions' }).first().click();
  await expect(page).toHaveURL(/\/staff\/settings\/suggestions$/);
  const rows = page.getByRole('row');
  await expect(rows.filter({ hasText: note })).toContainText('/staff/leave');
  await expect(rows.filter({ hasText: note })).toContainText('Employee');
  await expect(rows.filter({ hasText: candidateNote })).toContainText('Candidate');
  expect(await page.locator('body').innerText()).not.toMatch(RAW_ROLE_KEY);
  const order = await page.getByRole('row').allInnerTexts();
  expect(order.findIndex((r) => r.includes(candidateNote))).toBeLessThan(
    order.findIndex((r) => r.includes(note)),
  );

  // Filter by page.
  await page.getByRole('combobox', { name: 'Page' }).click();
  await page.getByRole('option', { name: /^\/staff\/leave/ }).click();
  await expect(page.getByRole('row').filter({ hasText: note })).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: candidateNote })).toHaveCount(0);

  // Mark as noted.
  await page.getByRole('row').filter({ hasText: note }).getByTestId('mark-noted').click();
  await expect(page.getByRole('row').filter({ hasText: note })).toContainText('Noted');

  // Export.
  const download = page.waitForEvent('download');
  await page.getByTestId('export-suggestions').click();
  const path = await (await download).path();
  const csv = await readFile(path, 'utf8');
  expect(csv).toContain(note);
  expect(csv).toContain(candidateNote);
});

/* ---------------------------------------------------------------- screens, both widths, both themes */
for (const [name, width, height] of [
  ['1440', 1440, 900],
  ['360', 360, 800],
] as const) {
  for (const theme of ['light', 'dark'] as const) {
    test(`screens at ${name} px (${theme}): panel, banner, suggestions list`, async ({ page }) => {
      test.setTimeout(180_000);
      await page.setViewportSize({ width, height });
      await setTheme(page, theme);
      // The front page in demo mode (with the demo hint under "Staff sign in").
      await page.goto('/');
      await settle(page);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await expect(page).toHaveScreenshot(`home-${name}-${theme}.png`, { fullPage: true });
      await page.goto('/staff/sign-in');
      await settle(page);
      expect(await page.locator('body').innerText()).not.toMatch(RAW_ROLE_KEY);
      await expect(page).toHaveScreenshot(`panel-${name}-${theme}.png`, { fullPage: true });
      await expect(page.locator('[data-demo-banner]')).toHaveScreenshot(
        `banner-${name}-${theme}.png`,
      );
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
      ).toBeLessThanOrEqual(0);

      // Suggestions list as an admin, on a page only this test writes to (fixed rows and times).
      await seedScreenSuggestions();
      await signInAs(page, 'hradmin');
      await page.goto('/staff/settings/suggestions');
      await expect(page.getByRole('heading', { name: 'Demo suggestions' })).toBeVisible();
      await page.getByRole('combobox', { name: 'Page' }).click();
      await page.getByRole('option', { name: new RegExp(`^${SCREENS_PAGE} `) }).click();
      await expect(page.getByText('Nice and clear.').filter({ visible: true })).toHaveCount(1);
      await settle(page);
      // Role names are shown as names (HR admin, Manager), never as stored keys (hr_admin).
      const listText = await page.locator('body').innerText();
      expect(listText).not.toMatch(RAW_ROLE_KEY);
      expect(listText).toContain('HR admin');
      expect(listText).toContain('Manager');
      await expectScreen(page, `suggestions-${name}-${theme}.png`);
      // The suggestion box dialog on this screen.
      await page.getByTestId('suggest-open').click();
      await expect(page.getByTestId('suggest-text')).toBeVisible();
      await expect(page).toHaveScreenshot(`suggest-dialog-${name}-${theme}.png`);
    });
  }
}
