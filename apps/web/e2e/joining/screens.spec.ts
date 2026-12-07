import type { Browser, Locator, Page } from '@playwright/test';
import { expect, expectNoAxeViolations, setTheme, test } from '../auth/fixtures';
import { ready } from '../hiring/session';
import {
  JNG_APPROVER_STATE,
  JNG_EMPLOYEE_STATE,
  JNG_IT_STATE,
  JNG_MANAGER_STATE,
  jngCandidateState,
  JOINERS,
} from './env';
import { readEnv } from './support';
import { DATE_TEXT, expectScreen } from '../shared/screen';

/*
 * Every joining screen: WCAG 2.2 AA (axe) with no violations and a visual baseline, in light and dark, at
 * 1440 px (project `joining`) and 360 px (project `joining-phone`). The screens show the data the setup
 * made. Dates move with the day, so the baselines mask the dates only, narrowly, and the meaningful text is
 * asserted separately. Nothing here changes data. Every screen also asserts that no raw translation or
 * internal key is on the page.
 */

const THEMES = ['light', 'dark'] as const;
const DATE = /\b(\d{1,2} [A-Z][a-z]{2} \d{4}|[A-Z][a-z]{2} \d{1,2}, \d{4})\b/;

/** What changes from run to run: the dates (the days to joining stay the same). */
function volatile(page: Page): Locator[] {
  return [page.getByText(DATE), page.getByRole('button', { name: DATE })];
}

async function noRawKeys(page: Page) {
  // The page's text, hidden parts included, without the scripts and styles the framework puts in the body.
  const text = await page.evaluate(() => {
    const copy = document.body.cloneNode(true) as HTMLElement;
    copy.querySelectorAll('script, style, noscript, template').forEach((el) => el.remove());
    return copy.textContent ?? '';
  });
  expect(
    text.match(
      /\b(joining|onboarding|people|payroll|documents|hiring)\.[a-z_]+(\.[a-z_]+)*\b/,
    )?.[0] ?? '',
  ).toBe('');
  expect(text.match(/\berrors\.[a-z]+\./)?.[0] ?? '').toBe('');
}

async function check(page: Page, name: string, theme: string, extraMasks: Locator[] = []) {
  await ready(page);
  await noRawKeys(page);
  await expectNoAxeViolations(page, `${name} ${theme}`);
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  await page.setViewportSize({
    width: page.viewportSize()!.width,
    height: Math.min(Math.max(height, 600), 12000),
  });
  // A page scrolled to reach an item would show its fixed bars part-way down the picture.
  await page.evaluate(() => window.scrollTo(0, 0));
  await ready(page);
  await expectScreen(page, `${name}-${theme}.png`, {
    mask: [...volatile(page), ...extraMasks],
    fixedText: DATE_TEXT,
  });
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
    `${name} ${theme} scrolls sideways`,
  ).toBe(true);
}

async function as(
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
    reducedMotion: 'reduce',
    deviceScaleFactor: viewport.width < 500 ? 2 : 1,
  });
  const page = await context.newPage();
  await setTheme(page, theme as 'light');
  return { context, page };
}

for (const theme of THEMES) {
  test.describe(`joining screens (${theme})`, () => {
    test.beforeEach(async ({ page }) => {
      await setTheme(page, theme);
    });

    // ── HR ────────────────────────────────────────────────────────────────────────────────────

    test('the joiners list: who joins when, what is outstanding and on whom', async ({ page }) => {
      await page.goto('/staff/joining');
      await expect(page.getByRole('heading', { name: 'Joiners', level: 1 })).toBeVisible();
      await expect(
        page.getByText(JOINERS.screens!.name).filter({ visible: true }).first(),
      ).toBeVisible();
      await expect(
        page.getByText(JOINERS.refusal!.name).filter({ visible: true }).first(),
      ).toBeVisible();
      // Other packages' joiners may be in the list while the whole suite runs: narrow it to this package's.
      await page.getByPlaceholder('Search joiners').fill('Demo-Joining');
      await expect(page.getByRole('row', { name: /Demo-Offer/ })).toHaveCount(0);
      if ((page.viewportSize()?.width ?? 0) >= 1000) {
        // The row fits: every column, the Policies one included, is whole in the window, and nothing scrolls sideways.
        for (const name of ['Waiting on', 'Policies', 'Conversion'])
          await expect(page.getByRole('columnheader', { name })).toBeInViewport({ ratio: 1 });
        const sideways = await page.evaluate(
          () =>
            document.documentElement.scrollWidth > window.innerWidth ||
            [...document.querySelectorAll('main *')].some(
              (el) =>
                ['auto', 'scroll'].includes(getComputedStyle(el).overflowX) &&
                el.scrollWidth > el.clientWidth + 1,
            ),
        );
        expect(sideways).toBe(false);
      }
      await check(page, 'joiners', theme);
    });

    test('one joiner: tasks, policies, the arrangements, the buddy and the joining day', async ({
      page,
    }) => {
      const env = readEnv();
      await page.goto(`/staff/joining/${env.joinings.screens}`);
      await expect(
        page.getByRole('heading', { name: JOINERS.screens!.name, level: 1 }),
      ).toBeVisible();
      await expect(page.getByTestId('tasks-card')).toBeVisible();
      await expect(
        page.getByTestId('task-row').filter({ hasText: 'Issue a laptop' }),
      ).toHaveAttribute('data-status', 'done');
      await expect(page.getByTestId('policies-card')).toContainText('1 of 5 signed');
      await expect(page.getByText('Ahmedabad Branch, ground floor, 09:30')).toBeVisible();
      await expect(page.getByText('Bina Demo-Buddy').first()).toBeVisible();
      await check(page, 'joiner-record', theme);
    });

    test('a joiner who cannot be converted yet: what stands in the way, in plain words', async ({
      page,
    }) => {
      const env = readEnv();
      await page.goto(`/staff/joining/${env.joinings.refusal}`);
      await expect(page.getByTestId('blockers')).toBeVisible();
      await expect(page.getByTestId('blockers')).toContainText(
        'The documents and details are not all verified yet.',
      );
      await expect(page.getByTestId('blockers')).toContainText('still open');
      await expect(page.getByTestId('prepare-conversion')).toBeDisabled();
      await check(page, 'joiner-refusal', theme);
    });

    test('a converted joiner shows what was made', async ({ page }) => {
      const env = readEnv();
      await page.goto(`/staff/joining/${env.joinings.employee}`);
      await expect(page.getByTestId('converted')).toBeVisible();
      // The employee code and the work email are different on every run.
      await check(page, 'joiner-converted', theme, [
        page.getByTestId('employee-code'),
        page.getByTestId('how-they-get-in'),
      ]);
    });

    test('the policy tracker and the library', async ({ page }) => {
      await page.goto('/staff/joining/policies');
      await expect(page.getByRole('heading', { name: 'Policies', level: 1 })).toBeVisible();
      await expect(
        page.getByText(JOINERS.screens!.name).filter({ visible: true }).first(),
      ).toBeVisible();
      await page.getByPlaceholder('Search people or policies').fill('Demo-Joining');
      await check(page, 'policies-tracker', theme);
      await page.getByRole('radio', { name: 'Library' }).click();
      await expect(page.getByTestId('library')).toBeVisible();
      await expect(page.getByTestId('policy-card').first()).toContainText('Code of conduct');
      // The counts include everyone asked: the joiners of other packages move them.
      await check(page, 'policies-library', theme, [page.getByTestId('policy-counts')]);
    });

    test('the settings: numbers, task templates and plans', async ({
      browser,
      baseURL,
      viewport,
    }) => {
      // Settings belong to the HR administrator.
      const { context, page } = await as(browser, baseURL!, viewport!, theme, JNG_APPROVER_STATE);
      await page.goto('/staff/joining/settings');
      await expect(page.getByTestId('numbers')).toBeVisible();
      await expect(page.getByTestId('template-row').first()).toBeVisible();
      await check(page, 'settings', theme);
      await context.close();
    });

    test('the probation tracker for HR', async ({ page }) => {
      await page.goto('/staff/people/probation');
      await expect(page.getByRole('heading', { name: 'Probation', level: 1 })).toBeVisible();
      await expect(
        page.getByText(JOINERS.employee!.name).filter({ visible: true }).first(),
      ).toBeVisible();
      await check(page, 'probation-tracker', theme);
    });

    test('one probation for HR', async ({ page }) => {
      const env = readEnv();
      await page.goto(`/staff/people/probation/${env.employee.employmentId}`);
      await expect(
        page.getByRole('heading', { name: JOINERS.employee!.name, level: 1 }),
      ).toBeVisible();
      await expect(page.getByTestId('probation-end')).toBeVisible();
      await check(page, 'probation-record', theme);
    });

    // ── a manager, an owner of tasks, the joiner, a new employee ─────────────────────────────

    test('a manager sees the probation of their own line and records a review', async ({
      browser,
      baseURL,
      viewport,
    }) => {
      const env = readEnv();
      const { context, page } = await as(browser, baseURL!, viewport!, theme, JNG_MANAGER_STATE);
      await page.goto('/staff/people/probation');
      await expect(
        page.getByText(JOINERS.employee!.name).filter({ visible: true }).first(),
      ).toBeVisible();
      await check(page, 'probation-tracker-manager', theme);
      await page.goto(`/staff/people/probation/${env.employee.employmentId}`);
      await expect(page.getByTestId('review-form')).toBeVisible();
      await check(page, 'probation-review-form', theme);
      await context.close();
    });

    test('my joining tasks for someone who owns some', async ({ browser, baseURL, viewport }) => {
      const { context, page } = await as(browser, baseURL!, viewport!, theme, JNG_IT_STATE);
      await page.goto('/staff/joining/tasks');
      await expect(page.getByRole('heading', { name: 'My joining tasks', level: 1 })).toBeVisible();
      await expect(page.getByTestId('my-task').first()).toBeVisible();
      await page.getByPlaceholder('Search by person, position or task').fill('Demo-Joining');
      await check(page, 'my-tasks', theme);
      await context.close();
    });

    test('the candidate portal home leads to the welcome page', async ({
      browser,
      baseURL,
      viewport,
    }) => {
      const { context, page } = await as(
        browser,
        baseURL!,
        viewport!,
        theme,
        jngCandidateState('screens'),
      );
      await page.goto('/candidate');
      await expect(page.getByTestId('joining-entry')).toBeVisible();
      await expect(page.getByTestId('joining-entry')).toContainText('Your first days');
      await check(page, 'candidate-home', theme);
      await context.close();
    });

    test('the welcome page of a joiner: where, when, whom to ask, the plan, the people and the policies', async ({
      browser,
      baseURL,
      viewport,
    }) => {
      const { context, page } = await as(
        browser,
        baseURL!,
        viewport!,
        theme,
        jngCandidateState('screens'),
      );
      await page.goto('/candidate/welcome');
      await expect(page.getByTestId('welcome-when')).toBeVisible();
      await expect(page.getByTestId('welcome-place')).toHaveText('Ahmedabad Branch, ground floor');
      await expect(page.getByTestId('welcome-time')).toHaveText('09:30');
      await expect(page.getByTestId('welcome-contact')).toHaveText('Kavita Demo-Rao');
      await expect(page.getByTestId('welcome-manager')).toContainText('Mira Demo-Manager');
      await expect(page.getByTestId('welcome-buddy')).toContainText('Bina Demo-Buddy');
      await expect(page.getByTestId('welcome-plan')).toContainText('Your first day');
      await expect(page.getByTestId('policy-row')).toHaveCount(5);
      // Before joining: no personal contact of anyone.
      await expect(page.getByTestId('welcome')).not.toContainText('+91');
      await check(page, 'candidate-welcome', theme);
      await context.close();
    });

    test('the welcome page of a new employee on the staff side', async ({
      browser,
      baseURL,
      viewport,
    }) => {
      const { context, page } = await as(browser, baseURL!, viewport!, theme, JNG_EMPLOYEE_STATE);
      await page.goto('/staff/welcome');
      await expect(page.getByTestId('welcome')).toBeVisible();
      await expect(page.getByTestId('welcome-when')).toContainText('You joined on');
      await check(page, 'staff-welcome', theme);
      await context.close();
    });
  });
}
