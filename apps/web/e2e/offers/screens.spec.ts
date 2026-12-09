import type { Browser, Locator, Page } from '@playwright/test';
import { expect, expectNoAxeViolations, setTheme, test } from '../auth/fixtures';
import { ready } from '../hiring/session';
import { CANDIDATES, OFFERS_CANDIDATE_STATE } from './env';
import { readEnv } from './support';
import { expectDayFirst, expectPickedDate, expectScreen } from '../shared/screen';

/*
 * Every offers screen: WCAG 2.2 AA (axe) with no violations and a visual baseline, in light and dark,
 * at 1440 px (project `offers`) and 360 px (project `offers-phone`). The screens show the data the
 * setup made. Dates move with the day and amounts with the seat's grade band, so the baselines mask
 * the dates, the money and the approver list, and the meaningful text is asserted separately.
 * Nothing here changes data.
 */

const THEMES = ['light', 'dark'] as const;
const DATE = /\b\d{1,2} [A-Z][a-z]{2,3} \d{4}\b/;

/** What changes from run to run: the days and the application numbers (the seat, its band and the pay are this package's own). */
function volatile(page: Page): Locator[] {
  return [
    page.getByText(DATE),
    page.getByText(/APP\/\d{2}-\d{2}\/\d+/),
    page.getByRole('button', { name: DATE }),
  ];
}

/**
 * No engine key (`payroll.line.…`) is on the page, hidden parts included. A key has an identifier
 * right after the dot; a sentence that ends with the word "payroll." (the page carries the message
 * catalogue) is not one.
 */
async function noEngineKeys(page: Page) {
  expect(await page.evaluate(() => document.body.textContent ?? '')).not.toMatch(
    /\bpayroll\.[a-z_]/,
  );
}

async function check(page: Page, name: string, theme: string) {
  await ready(page);
  await expectNoAxeViolations(page, `${name} ${theme}`);
  // The approval panel lists every possible approver by name, which grows with the people in the
  // database: each name list reads "Approver" in the picture (the steps and their states stay as they are).
  await page.evaluate(() => {
    document
      .querySelectorAll('[data-testid="offer-approval"] p.font-medium')
      .forEach((p) => (p.textContent = 'Approver'));
  });
  // The page's bars are fixed to the window: a window as tall as the page keeps them at the foot of
  // the page in the full-page picture instead of over its middle.
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  await page.setViewportSize({
    width: page.viewportSize()!.width,
    height: Math.min(Math.max(height, 600), 4000),
  });
  await ready(page);
  await expectScreen(page, `${name}-${theme}.png`, {
    mask: volatile(page),
  });
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
    `${name} ${theme} scrolls sideways`,
  ).toBe(true);
}

/** A page of the candidate (their saved session), with the same theme and size. */
async function asCandidate(
  browser: Browser,
  baseURL: string,
  viewport: { width: number; height: number },
  theme: string,
) {
  const context = await browser.newContext({
    baseURL,
    storageState: OFFERS_CANDIDATE_STATE,
    viewport,
    reducedMotion: 'reduce',
    deviceScaleFactor: viewport.width < 500 ? 2 : 1,
  });
  const page = await context.newPage();
  await setTheme(page, theme as 'light');
  return { context, page };
}

for (const theme of THEMES) {
  test.describe(`offers screens (${theme})`, () => {
    test.beforeEach(async ({ page }) => {
      await setTheme(page, theme);
    });

    test('the offers list', async ({ page }) => {
      await page.goto('/staff/hiring/offers');
      await expect(page.getByRole('heading', { name: 'Offers', level: 1 })).toBeVisible();
      // A table at desktop width, rows as cards on a phone.
      const list = page.getByRole('main');
      await expect(list).toContainText(CANDIDATES.sent!.name);
      await expect(list).toContainText(CANDIDATES.pending!.name);
      await expect(list).toContainText(CANDIDATES.draft!.name);
      // Pay is never shown in a list.
      await expect(list.getByText(/₹/)).toHaveCount(0);
      await check(page, 'offers-list', theme);
    });

    test('the builder with its checks', async ({ page }) => {
      const env = readEnv();
      await page.goto(`/staff/hiring/offers/${env.applications.draft}`);
      await expect(page.getByTestId('offer-builder')).toBeVisible();
      await expect(page.getByTestId('annual-pay')).not.toHaveValue('');
      await expect(page.getByText('Passes the wage rule')).toBeVisible();
      await expect(page.getByTestId('band-bar')).toBeVisible();
      await expect(page.getByTestId('net-pay')).toBeVisible();
      // The lines are named, not keyed.
      const lines = page.getByTestId('offer-breakdown');
      await expect(lines).toContainText('PF (employee)');
      await expect(lines).toContainText('Professional tax');
      await noEngineKeys(page);
      await expectPickedDate(page);
      await check(page, 'builder', theme);
    });

    test('an offer waiting for approval', async ({ page }) => {
      const env = readEnv();
      await page.goto(`/staff/hiring/offers/${env.applications.pending}`);
      const record = page.getByTestId('offer-record');
      await expect(record).toHaveAttribute('data-state', 'pending_approval');
      await expect(record.getByTestId('masked-pay')).toHaveText('••••••');
      await expect(page.getByTestId('offer-approval')).toBeVisible();
      await check(page, 'record-pending', theme);
    });

    test('an offer that has been sent', async ({ page }) => {
      const env = readEnv();
      await page.goto(`/staff/hiring/offers/${env.applications.sent}`);
      const record = page.getByTestId('offer-record');
      await expect(record).toHaveAttribute('data-state', 'sent');
      await expect(page.getByTestId('letter-state')).toHaveAttribute('data-letter', 'ready');
      await expect(page.getByTestId('copy-link')).toBeVisible();
      await check(page, 'record-sent', theme);
    });

    test('pay is shown only after a reason, and the dialog is accessible', async ({ page }) => {
      const env = readEnv();
      await page.goto(`/staff/hiring/offers/${env.applications.sent}`);
      await page.getByTestId('reveal-pay').click();
      const dialog = page.getByRole('dialog');
      await expect(dialog.getByTestId('reveal-reason')).toBeVisible();
      await ready(page);
      await expectNoAxeViolations(page, `reveal dialog ${theme}`);
      await expectDayFirst(page, `reveal-dialog-${theme}.png`);
      await expect(dialog).toHaveScreenshot(`reveal-dialog-${theme}.png`);
    });

    test('the candidate reads the offer', async ({ browser, baseURL, viewport }) => {
      const env = readEnv();
      const { context, page } = await asCandidate(browser, baseURL!, viewport!, theme);
      await page.goto(`/candidate/offers/${env.offers.sent}`);
      await expect(page.getByTestId('candidate-offer')).toHaveAttribute('data-state', 'sent');
      await expect(
        page.getByRole('heading', { name: 'You have an offer', level: 1 }),
      ).toBeVisible();
      await expect(page.getByTestId('accept-offer')).toBeVisible();
      await noEngineKeys(page);
      await page.getByText('See the monthly breakdown').click();
      await expect(page.getByTestId('candidate-breakdown')).toContainText('PF (employee)');
      await expect(page.getByTestId('candidate-breakdown')).toContainText('Professional tax');
      await noEngineKeys(page);
      await page.getByText('See the monthly breakdown').click();
      await check(page, 'candidate-offer', theme);
      await context.close();
    });

    test('the candidate signs', async ({ browser, baseURL, viewport }) => {
      const env = readEnv();
      const { context, page } = await asCandidate(browser, baseURL!, viewport!, theme);
      await page.goto(`/candidate/offers/${env.offers.sent}`);
      await page.getByTestId('accept-offer').click();
      const dialog = page.getByRole('dialog', { name: 'Sign to accept' });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByTestId('confirm-accept')).toBeDisabled();
      await ready(page);
      await expectNoAxeViolations(page, `sign dialog ${theme}`);
      await expectDayFirst(page, `sign-dialog-${theme}.png`);
      await expect(dialog).toHaveScreenshot(`sign-dialog-${theme}.png`);
      await context.close();
    });

    test('someone else cannot open the candidate’s offer', async ({
      browser,
      baseURL,
      viewport,
    }) => {
      const env = readEnv();
      const context = await browser.newContext({ baseURL: baseURL!, viewport: viewport! });
      const page = await context.newPage();
      const response = await page.goto(`/candidate/offers/${env.offers.sent}`);
      // Signed out: sent to sign in, never to the offer.
      expect(page.url()).not.toContain(`/candidate/offers/${env.offers.sent}`);
      expect(response?.ok()).toBe(true);
      await context.close();
    });
  });
}
