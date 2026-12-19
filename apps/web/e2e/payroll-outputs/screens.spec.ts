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
import { ASHA_STATE, IDS_FILE, MAKER_STATE, PEOPLE, VIEWER_STATE } from './env';
import { expectIndianGrouping, expectNoRawKeys, fitViewportToPage } from './helpers';
import { closeOutputsDb, slipId } from './support';
import { expectDayFirst, expectScreen } from '../shared/screen';

/*
 * Every payroll outputs screen in light and dark, at the project's width (1440 and 360): WCAG 2.2 AA
 * with no violations, no raw translation, engine or layout key on screen, no horizontal scroll and a
 * visual baseline. The data is this package's own invented team and its August, September and
 * supplementary 2026 runs, made by the setup project; the server's clock is fixed on Wednesday 28 October
 * 2026, so nothing here depends on the day the tests run. Only the date the register was locked on, which
 * is the real day the setup ran, is masked. These checks only read.
 */

test.afterAll(async () => {
  await closeOutputsDb();
});

interface Ids {
  runs: { aug: string; sep: string; supp: string };
  persons: Record<'director' | 'head' | 'lead' | 'asha' | 'bala' | 'chetan' | 'dev', string>;
}
const ids = (): Ids => JSON.parse(readFileSync(IDS_FILE, 'utf8'));

interface Screen {
  name: string;
  state: string;
  /** Which project size the screen belongs to: an employee's screens are the phone's, payroll's the desktop's. */
  size: 'desktop' | 'phone';
  path: () => string | Promise<string>;
  prepare: (page: Page) => Promise<void>;
  mask?: (page: Page) => ReturnType<Page['locator']>[];
  /** Take the picture of one element instead of the page. */
  shot?: (page: Page) => ReturnType<Page['locator']>;
}

const screens: Screen[] = [
  {
    name: 'my-payslips',
    state: ASHA_STATE,
    size: 'phone',
    path: () => '/staff/me/payslips',
    prepare: async (page) => {
      await expect(page.getByTestId('my-payslip')).toHaveCount(2);
      await expect(page.getByTestId('my-payslip').first()).toContainText('September 2026');
    },
  },
  {
    name: 'my-payslip',
    state: ASHA_STATE,
    size: 'phone',
    path: async () => `/staff/me/payslips/${await slipId(ids().runs.aug, ids().persons.asha)}`,
    prepare: async (page) => {
      await expect(page.getByTestId('payslip-sheet')).toBeVisible();
      await expect(page.getByTestId('slip-net')).toContainText('₹');
      await expect(page.getByTestId('slip-words')).toContainText('Rupees');
      await expect(page.getByTestId('slip-tax')).toBeVisible();
    },
  },
  {
    name: 'home-payslip',
    state: ASHA_STATE,
    size: 'phone',
    path: () => '/staff',
    prepare: async (page) => {
      await expect(page.getByTestId('home-payslip')).toBeVisible();
      await expect(page.getByTestId('home-payslip')).toContainText(
        'September 2026 payslip is ready',
      );
      await expect(page.getByTestId('home-payslip')).toContainText('Paid on 30 Sept 2026');
      // The amount is never on the home.
      await expect(page.getByTestId('home-payslip')).not.toContainText('₹');
    },
    // The rest of the home holds the date, the greeting, holidays and leave of the day: the card is the picture.
    shot: (page) => page.getByTestId('home-payslip'),
  },
  {
    name: 'run-payslips',
    state: MAKER_STATE,
    size: 'desktop',
    path: () => `/staff/payroll/runs/${ids().runs.aug}/payslips`,
    prepare: async (page) => {
      await expect(page.getByTestId('run-payslip')).toHaveCount(6);
      await expect(page.getByTestId('run-payslips')).not.toContainText(PEOPLE.dev);
    },
  },
  {
    name: 'register',
    state: MAKER_STATE,
    size: 'desktop',
    path: () => `/staff/payroll/runs/${ids().runs.aug}/register`,
    prepare: async (page) => {
      await expect(page.getByTestId('register-table')).toBeVisible();
      await expect(page.getByTestId('register-totals')).toBeVisible();
      await expect(page.getByTestId('register-table')).toContainText(PEOPLE.dev);
    },
    mask: (page) => [page.getByTestId('register-header')],
  },
  {
    name: 'bank-empty',
    state: MAKER_STATE,
    size: 'desktop',
    path: () => `/staff/payroll/runs/${ids().runs.aug}/bank`,
    prepare: async (page) => {
      await expect(page.getByTestId('settlement')).toBeVisible();
      await expect(page.getByTestId('make-file')).toBeVisible();
      await expect(page.getByTestId('settle-payable')).toHaveText('6');
    },
  },
  {
    name: 'bank-make',
    state: MAKER_STATE,
    size: 'desktop',
    path: () => `/staff/payroll/runs/${ids().runs.aug}/bank`,
    prepare: async (page) => {
      await page.getByTestId('make-file').click();
      await expect(page.getByRole('dialog')).toContainText('Bank layout');
      await expect(page.getByRole('dialog')).toContainText('Company account to debit');
    },
    // The value date defaults to today's date, which moves with the day.
    mask: (page) => [page.getByRole('dialog').locator('[data-date-value]')],
  },
  {
    name: 'journal',
    state: MAKER_STATE,
    size: 'desktop',
    path: () => `/staff/payroll/runs/${ids().runs.sep}/journal`,
    prepare: async (page) => {
      await expect(page.getByTestId('unmapped-list')).toBeVisible();
      await expect(page.getByTestId('journal-excel')).toBeDisabled();
    },
  },
  {
    name: 'ledgers',
    state: MAKER_STATE,
    size: 'desktop',
    path: () => `/staff/payroll/settings/ledgers?run=${ids().runs.sep}`,
    prepare: async (page) => {
      await expect(page.getByTestId('needed-list')).toBeVisible();
      await expect(page.getByTestId('needed-row').first()).toBeVisible();
    },
  },
  {
    name: 'layouts',
    state: MAKER_STATE,
    size: 'desktop',
    path: () => '/staff/payroll/settings/bank-layouts',
    prepare: async (page) => {
      await expect(page.getByTestId('layout-row')).toHaveCount(2);
    },
  },
  {
    name: 'reports',
    state: VIEWER_STATE,
    size: 'desktop',
    path: () => '/staff/payroll/reports',
    prepare: async (page) => {
      // One run of this package's own, so what other packages leave in the database cannot change it.
      await page.getByText('One run', { exact: true }).click();
      await page.getByRole('combobox', { name: 'Run' }).click();
      await page.getByRole('option', { name: /^WPY monthly payroll · August 2026$/ }).click();
      await expect(page.getByTestId('cost-table')).toBeVisible();
      await expect(page.getByTestId('cost-chart')).toBeVisible();
      await expect(page.getByTestId('cost-row')).toHaveCount(1);
    },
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
        test.skip(
          (screen.size === 'phone') !== phone,
          'The employee screens are the phone project’s; payroll’s are the desktop project’s.',
        );
        test.setTimeout(120_000);
        await setTheme(page, theme);
        await page.goto(await screen.path());
        await screen.prepare(page);
        await settle(page);
        // The dev server's own issue badge is not part of the product; a server warning must not leak into a baseline.
        await page.addStyleTag({ content: 'nextjs-portal { display: none !important; }' });
        const name = `${screen.name} ${theme} ${info.project.name}`;
        await expectNoAxeViolations(page, name);
        await expectNoRawKeys(page, name);
        await expectIndianGrouping(page, name);
        if (phone) await fitViewportToPage(page);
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

test.describe('payroll screens at phone width and employee screens at desktop width', () => {
  test.use({ storageState: MAKER_STATE });
  test('the register and the bank page do not scroll the page sideways at 360 px', async ({
    page,
  }, info) => {
    test.skip(!info.project.name.endsWith('phone'), 'phone project only');
    test.setTimeout(120_000);
    for (const path of ['register', 'bank', 'journal', 'payslips']) {
      await page.goto(`/staff/payroll/runs/${ids().runs.aug}/${path}`);
      await settle(page);
      await expect(page.getByTestId('outputs-nav')).toBeVisible();
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow, path).toBeLessThanOrEqual(0);
    }
  });
});

test.describe('no console errors', () => {
  test.use({ storageState: MAKER_STATE });
  test('the register, the bank page and the journal log no errors', async ({ page }, info) => {
    test.skip(info.project.name.endsWith('phone'), 'desktop project only');
    test.setTimeout(120_000);
    const errors = collectErrors(page);
    const paths = [
      ...['register', 'bank', 'journal', 'payslips'].map(
        (p) => `/staff/payroll/runs/${ids().runs.aug}/${p}`,
      ),
      `/staff/payroll/settings/ledgers?run=${ids().runs.sep}`,
      '/staff/payroll/settings/bank-layouts',
    ];
    for (const path of paths) {
      await page.goto(path);
      await settle(page);
      expect(errors, path).toEqual([]);
    }
  });
});
