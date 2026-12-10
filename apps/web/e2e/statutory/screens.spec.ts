import { readFileSync } from 'node:fs';
import {
  collectErrors,
  expect,
  expectNoAxeViolations,
  setTheme,
  settle,
  test,
  type Page,
} from '../auth/fixtures';
import { DIRECTOR_STATE, IDS_FILE, MAKER_STATE, PEOPLE } from './env';
import { expectIndianGrouping, expectNoRawKeys, fitViewportToPage } from './helpers';
import { expectDayFirst, expectScreen } from '../shared/screen';

/*
 * Every compliance screen in light and dark, at the project's width (1440 and 360): WCAG 2.2 AA with no
 * violations, no raw translation or line code on screen, no horizontal scroll and a visual baseline. The
 * data is this package's own invented entity, team and locked August 2026 run, made by the setup project;
 * the server's clock is fixed on Wednesday 28 October 2026, so nothing here depends on the day the tests
 * run. The calendar and the pickers are narrowed to this package's own entity, so what other packages leave
 * in the shared database cannot change them. These checks only read.
 */

interface Ids {
  entityName: string;
  obligations: { pf: string; esi: string; pt: string; tds: string };
}
const ids = (): Ids => JSON.parse(readFileSync(IDS_FILE, 'utf8'));

interface Screen {
  name: string;
  state: string;
  /** Screens only the desktop shows (the month view is for wide screens). */
  desktopOnly?: boolean;
  path: () => string;
  prepare: (page: Page) => Promise<void>;
  mask?: (page: Page) => ReturnType<Page['locator']>[];
  shot?: (page: Page) => ReturnType<Page['locator']>;
}

async function mine(page: Page) {
  const combo = page.getByRole('combobox', { name: 'Legal entity' });
  await combo.waitFor();
  await combo.click();
  await page
    .getByRole('option', {
      name: new RegExp(ids().entityName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
    })
    .click();
}

async function dueIn(page: Page, label: string) {
  await page.getByRole('combobox', { name: 'Due in' }).click();
  await page.getByRole('option', { name: label }).click();
}

const screens: Screen[] = [
  {
    name: 'calendar-list',
    state: MAKER_STATE,
    path: () => '/staff/compliance',
    prepare: async (page) => {
      await expect(page.getByTestId('today')).toContainText('28 Oct 2026');
      await mine(page);
      await dueIn(page, 'September 2026');
      await expect(page.getByTestId('obligation-row')).toHaveCount(4);
      await expect(page.getByTestId('obligations')).toContainText(
        'Provident fund return and payment',
      );
    },
  },
  {
    name: 'calendar-month',
    state: MAKER_STATE,
    desktopOnly: true,
    path: () => '/staff/compliance',
    prepare: async (page) => {
      await mine(page);
      await page.getByRole('radio', { name: 'Calendar' }).click();
      await expect(page.getByTestId('month-view')).toBeVisible();
      await expect(page.getByTestId('month-view')).toContainText('October 2026');
      // Only this package's own entity is in the picture.
      await expect(
        page.getByTestId('obligation-row').filter({ hasNotText: ids().entityName }),
      ).toHaveCount(0);
      await expect(page.getByTestId('obligation-row').first()).toBeVisible();
    },
  },
  {
    name: 'calendar-director',
    state: DIRECTOR_STATE,
    path: () => '/staff/compliance',
    prepare: async (page) => {
      await mine(page);
      await dueIn(page, 'October 2026');
      await expect(page.getByTestId('obligation-row').first()).toBeVisible();
      // The director reads the calendar and nothing else: no registers or settings links.
      await expect(page.getByRole('link', { name: 'Registers' })).toHaveCount(0);
    },
  },
  {
    name: 'filing-members',
    state: MAKER_STATE,
    path: () => `/staff/compliance/filings/${ids().obligations.pf}`,
    prepare: async (page) => {
      await page.getByTestId('gather').click();
      await expect(page.getByTestId('member-count')).toHaveText('7');
      await expect(page.getByTestId('members-table')).toContainText(PEOPLE.bala);
      await expect(page.getByTestId('totals')).toBeVisible();
    },
  },
  {
    name: 'filing-check',
    state: MAKER_STATE,
    path: () => `/staff/compliance/filings/${ids().obligations.pf}`,
    prepare: async (page) => {
      await page.getByTestId('gather').click();
      await expect(page.getByTestId('member-count')).toHaveText('7');
      await page.getByTestId('members-next').click();
      await expect(page.getByTestId('problems')).toContainText(PEOPLE.bala);
      await expect(page.getByTestId('problem')).toHaveCount(1);
      await expect(page.getByTestId('prepare')).toBeDisabled();
      await expect(page.getByTestId('check-row').first()).toBeVisible();
    },
  },
  {
    name: 'filing-file',
    state: MAKER_STATE,
    path: () => `/staff/compliance/filings/${ids().obligations.esi}`,
    prepare: async (page) => {
      await expect(page.getByTestId('step-file')).toBeVisible();
      await expect(page.getByTestId('file-row')).toHaveCount(1);
      await expect(page.getByTestId('file-row')).toContainText('esi-contribution-2026-08.xlsx');
    },
    // The dates the return was prepared and the file made on are the real day the setup ran.
    mask: (page) => [page.getByTestId('file-row'), page.getByTestId('filing-summary')],
  },
  {
    name: 'filing-challan',
    state: MAKER_STATE,
    path: () => `/staff/compliance/filings/${ids().obligations.esi}`,
    prepare: async (page) => {
      await page.getByTestId('file-next').click();
      await expect(page.getByTestId('challan-panel')).toBeVisible();
      await expect(page.getByTestId('record-filed')).toBeEnabled();
    },
    mask: (page) => [page.getByTestId('filing-summary')],
  },
  {
    name: 'filing-proof-only',
    state: MAKER_STATE,
    path: () => `/staff/compliance/filings/${ids().obligations.tds}`,
    prepare: async (page) => {
      await expect(page.getByTestId('challan-panel')).toBeVisible();
      await expect(page.getByTestId('record-paid')).toBeEnabled();
    },
  },
  {
    name: 'registers',
    state: MAKER_STATE,
    path: () => '/staff/compliance/registers',
    prepare: async (page) => {
      await mine(page);
      await expect(page.getByTestId('register-wage')).toBeVisible();
      await expect(page.getByTestId('register-leave')).toBeVisible();
    },
  },
  {
    name: 'settings-reminders',
    state: DIRECTOR_STATE,
    path: () => '/staff/compliance/settings',
    prepare: async (page) => {
      await expect(page.getByTestId('lead-days')).toHaveValue('7, 3, 1');
    },
    shot: (page) => page.getByTestId('section-reminders'),
  },
  {
    name: 'settings-layouts',
    state: MAKER_STATE,
    path: () => '/staff/compliance/settings',
    prepare: async (page) => {
      await expect(page.getByTestId('layout-row')).toHaveCount(4);
      await expect(page.getByTestId('layouts')).toContainText('Not confirmed');
    },
    shot: (page) => page.getByTestId('section-layouts'),
  },
  {
    name: 'settings-questions',
    state: MAKER_STATE,
    path: () => '/staff/compliance/settings',
    prepare: async (page) => {
      await expect(page.getByTestId('questions').locator('li')).toHaveCount(11);
    },
    shot: (page) => page.getByTestId('section-questions'),
  },
];

test.describe.configure({ mode: 'parallel' });

for (const theme of ['light', 'dark'] as const) {
  for (const screen of screens) {
    test.describe(`${screen.name} (${theme})`, () => {
      test.use({ storageState: screen.state });
      test('looks right, has no accessibility violations, no raw key and no horizontal scroll', async ({
        page,
      }, info) => {
        const phone = info.project.name.endsWith('phone');
        test.skip(phone && !!screen.desktopOnly, 'The month view is for wide screens.');
        test.setTimeout(120_000);
        await setTheme(page, theme);
        await page.goto(screen.path());
        await screen.prepare(page);
        await settle(page);
        // The dev server's own issue badge is not part of the product; a server warning must not leak into a baseline.
        await page.addStyleTag({ content: 'nextjs-portal { display: none !important; }' });
        const name = `${screen.name} ${theme} ${info.project.name}`;
        await expectNoAxeViolations(page, name);
        await expectNoRawKeys(page, name);
        await expectIndianGrouping(page, name);
        if (phone) await fitViewportToPage(page);
        else {
          await page.evaluate(() => window.scrollTo(0, 0));
          // The top bar shows the compact title only while the page's own title is scrolled away: wait
          // until it has handed back, so the picture shows the page at rest.
          await page.waitForFunction(
            () => !document.querySelector('p.truncate.text-headline[aria-hidden="true"]'),
          );
        }
        if (screen.shot) {
          await expectDayFirst(page, `${screen.name}-${theme}.png`);
          await expect(screen.shot(page)).toHaveScreenshot(`${screen.name}-${theme}.png`);
        } else {
          await expectScreen(page, `${screen.name}-${theme}.png`, {
            ...(screen.mask ? { mask: screen.mask(page) } : {}),
          });
        }
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth,
        );
        expect(overflow).toBeLessThanOrEqual(0);
      });
    });
  }
}

test.describe('no console errors', () => {
  test.use({ storageState: MAKER_STATE });
  test('the calendar, a filing, the registers and the settings log no errors', async ({
    page,
  }, info) => {
    test.skip(info.project.name.endsWith('phone'), 'desktop project only');
    test.setTimeout(120_000);
    const errors = collectErrors(page);
    for (const path of [
      '/staff/compliance',
      `/staff/compliance/filings/${ids().obligations.pf}`,
      `/staff/compliance/filings/${ids().obligations.tds}`,
      '/staff/compliance/registers',
      '/staff/compliance/settings',
    ]) {
      await page.goto(path);
      await settle(page);
      expect(errors, path).toEqual([]);
    }
  });
});
