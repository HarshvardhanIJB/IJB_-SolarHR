import {
  collectErrors,
  expect,
  expectNoAxeViolations,
  hydrated,
  setTheme,
  settle,
  test,
  type Page,
} from '../auth/fixtures';
import { DATE_TEXT, expectScreen } from '../shared/screen';
import { CYCLE_NAME, EMPLOYEE_STATE } from './env';
import { closeCompDb, query } from './db';

/*
 * The three screens of the revisions package in light and dark, at the project's width (1440 and
 * 360 px): the words each shows, WCAG 2.2 AA with no violations and no sideways overflow. The data is
 * what `rev-setup` made: no revision yet, one open cycle with no proposal, a login with no letters.
 * A picture of each is compared; dates are given a fixed text, and the form's chosen day is masked.
 */

test.afterAll(async () => {
  await closeCompDb();
});

interface Screen {
  name: string;
  path: () => Promise<string>;
  prepare: (page: Page) => Promise<void>;
  /** Signed in as the login with no person record instead of the project's HR administrator. */
  employee?: boolean;
}

/** The visible match: tables and phone cards both render the text, only one is shown. */
const shown = (page: Page, text: string) =>
  page.getByText(text, { exact: true }).locator('visible=true').first();

const heading = (name: string) => async (page: Page) => {
  await expect(page.getByRole('heading', { name, exact: true }).first()).toBeVisible();
};

const cycleId = async () =>
  (await query<{ id: string }>(`select id from increment_cycles where name = $1`, [CYCLE_NAME]))[0]!
    .id;

const screens: Screen[] = [
  {
    name: 'revisions',
    path: async () => '/staff/compensation/revisions',
    prepare: async (page) => {
      await heading('Pay revisions')(page);
      await expect(shown(page, 'No revisions yet')).toBeVisible();
      await expect(page.getByRole('button', { name: 'New revision' })).toBeVisible();
    },
  },
  {
    name: 'revision-form',
    path: async () => '/staff/compensation/revisions',
    prepare: async (page) => {
      await page.getByRole('button', { name: 'New revision' }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog.getByText('Propose a pay revision').first()).toBeVisible();
      await expect(dialog.getByLabel('New annual pay', { exact: true }).last()).toBeVisible();
      await expect(dialog.getByText('Effective from').first()).toBeVisible();
      await expect(dialog.getByRole('button', { name: 'Propose revision' })).toBeVisible();
    },
  },
  {
    name: 'increments',
    path: async () => '/staff/compensation/increments',
    prepare: async (page) => {
      await heading('Increment cycles')(page);
      await expect(shown(page, CYCLE_NAME)).toBeVisible();
      await expect(shown(page, 'Open')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Open a cycle' })).toBeVisible();
    },
  },
  {
    name: 'cycle',
    path: async () => `/staff/compensation/increments/${await cycleId()}`,
    prepare: async (page) => {
      await heading(CYCLE_NAME)(page);
      await expect(page.getByText('Budget', { exact: true }).first()).toBeVisible();
      await expect(shown(page, 'No proposals yet')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Propose an increment' })).toBeVisible();
    },
  },
  {
    name: 'my-letters',
    employee: true,
    path: async () => '/staff/me/letters',
    prepare: async (page) => {
      await heading('My pay letters')(page);
      await expect(shown(page, 'No pay letters yet')).toBeVisible();
    },
  },
];

/** A page signed in as the saved employee, at the same size as the project's own page. */
async function asEmployee(page: Page, baseURL: string) {
  const browser = page.context().browser()!;
  const context = await browser.newContext({
    baseURL,
    storageState: EMPLOYEE_STATE,
    viewport: page.viewportSize() ?? { width: 1440, height: 900 },
    reducedMotion: 'reduce',
  });
  return { context, page: await context.newPage() };
}

test.describe.configure({ mode: 'parallel' });

for (const theme of ['light', 'dark'] as const) {
  for (const screen of screens) {
    test(`${screen.name} (${theme})`, async ({ page, baseURL }, info) => {
      test.setTimeout(120_000);
      let target = page;
      let extra: Awaited<ReturnType<typeof asEmployee>> | null = null;
      if (screen.employee) {
        extra = await asEmployee(page, baseURL!);
        target = extra.page;
      }
      await setTheme(target, theme);
      await target.goto(await screen.path());
      await hydrated(target);
      await screen.prepare(target);
      await settle(target);
      await expectNoAxeViolations(target, `${screen.name} ${theme} ${info.project.name}`);
      const overflow = await target.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
      await expectScreen(target, `${screen.name}-${theme}.png`, {
        fixedText: DATE_TEXT,
        mask: [target.locator('[data-date-value]')],
      });
      await extra?.context.close();
    });
  }
}

test('the revisions screens log no console errors', async ({ page }) => {
  test.setTimeout(180_000);
  const errors = collectErrors(page);
  for (const screen of screens.filter((s) => !s.employee)) {
    await page.goto(await screen.path());
    await hydrated(page);
    await screen.prepare(page);
    await settle(page);
  }
  expect(errors).toEqual([]);
});
