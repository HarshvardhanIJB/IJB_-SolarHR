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
import { GROUP_NAME, IDS_FILE, PEOPLE, PREPARER_STATE, READER_STATE } from './env';
import { expectIndianGrouping, expectNoRawKeys, fitViewportToPage } from './helpers';
import { closePayrollDb } from './support';
import { expectScreen } from '../shared/screen';

/*
 * Every payroll screen in light and dark, at the project's width (1440 and 360): WCAG 2.2 AA with no
 * violations, no raw translation or engine key on screen, no horizontal scroll and a visual baseline.
 * The data is this package's own invented team and August and September 2026 runs, made by the setup
 * project; the server's clock is fixed on Wednesday 28 October 2026, so nothing here depends on the day
 * the tests run. Only the time stamps of the events and approvals, which are the real time the setup
 * ran, are masked. These checks only read.
 */

test.afterAll(async () => {
  await closePayrollDb();
});

interface Ids {
  runs: { aug: string; sep: string; supp: string };
  persons: Record<'director' | 'head' | 'lead' | 'asha' | 'bala' | 'chetan' | 'dev', string>;
}
const ids = (): Ids => JSON.parse(readFileSync(IDS_FILE, 'utf8'));

interface Screen {
  name: string;
  state: string;
  path: () => string;
  prepare: (page: Page) => Promise<void>;
  mask?: (page: Page) => ReturnType<Page['locator']>[];
}

const screens: Screen[] = [
  {
    name: 'runs',
    state: PREPARER_STATE,
    path: () => '/staff/payroll',
    prepare: async (page) => {
      await expect(page.getByTestId('run-row')).toHaveCount(3);
      await expect(
        page
          .locator('[data-testid=run-row][data-kind=regular]')
          .filter({ hasText: 'September 2026' }),
      ).toContainText('Paid');
    },
  },
  {
    name: 'runs-new',
    state: PREPARER_STATE,
    path: () => '/staff/payroll',
    prepare: async (page) => {
      await page.getByTestId('open-run').click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await expect(page.getByRole('dialog')).toContainText('Pay month');
    },
  },
  {
    name: 'run-draft',
    state: PREPARER_STATE,
    path: () => `/staff/payroll/runs/${ids().runs.supp}`,
    prepare: async (page) => {
      await expect(page.getByTestId('stage-rail')).toBeVisible();
      await expect(
        page.getByTestId('check').filter({ hasText: 'waiting for approval' }).first(),
      ).toBeVisible();
      await expect(page.getByTestId('draft-actions')).toBeVisible();
    },
    mask: (page) => [page.getByTestId('history').locator('time')],
  },
  {
    name: 'run-adjustments',
    state: PREPARER_STATE,
    path: () => `/staff/payroll/runs/${ids().runs.supp}?tab=adjustments`,
    prepare: async (page) => {
      await expect(page.getByTestId('adjustment')).toHaveCount(1);
      await expect(page.getByTestId('release-chosen')).toContainText(PEOPLE.dev);
      await expect(page.getByTestId('maker-cannot-approve')).toBeVisible();
      await expect(page.getByTestId('holds')).toContainText('Nobody is held in this run.');
      // The approvers come from the approval engine in no fixed order: the shared approval card is left out of the picture.
      await page.addStyleTag({ content: '[data-testid=approval]{display:none}' });
    },
    mask: (page) => [page.getByTestId('adjustments').locator('time')],
  },
  {
    name: 'run-paid',
    state: PREPARER_STATE,
    path: () => `/staff/payroll/runs/${ids().runs.sep}`,
    prepare: async (page) => {
      await expect(page.getByTestId('paid-panel')).toBeVisible();
      await expect(page.getByTestId('totals')).toBeVisible();
      await expect(page.getByTestId('stage')).toHaveCount(5);
    },
    mask: (page) => [
      page.getByTestId('history').locator('time'),
      page.getByTestId('bank-reference'),
    ],
  },
  {
    name: 'run-people',
    state: PREPARER_STATE,
    path: () => `/staff/payroll/runs/${ids().runs.sep}?tab=people`,
    prepare: async (page) => {
      const rows = page.locator(
        '[data-testid=person-row]:visible, [data-testid=person-card]:visible',
      );
      await expect(rows).toHaveCount(7);
      await expect(rows.filter({ hasText: PEOPLE.bala }).first()).toContainText('Late loss of pay');
    },
  },
  {
    name: 'run-variance',
    state: PREPARER_STATE,
    path: () => `/staff/payroll/runs/${ids().runs.sep}?tab=variance`,
    prepare: async (page) => {
      await expect(page.getByTestId('variance-row')).toHaveCount(7);
      await expect(page.getByTestId('variance-row').filter({ hasText: PEOPLE.bala })).toContainText(
        'Late loss of pay',
      );
    },
  },
  {
    name: 'sheet',
    state: PREPARER_STATE,
    path: () => `/staff/payroll/runs/${ids().runs.sep}/people/${ids().persons.bala}`,
    prepare: async (page) => {
      await expect(page.getByTestId('hero')).toBeVisible();
      await expect(page.getByTestId('section').first()).toBeVisible();
      await expect(
        page.getByTestId('section').filter({ hasText: 'Late loss of pay' }),
      ).toBeVisible();
    },
  },
  {
    name: 'sheet-explained',
    state: PREPARER_STATE,
    path: () => `/staff/payroll/runs/${ids().runs.sep}/people/${ids().persons.bala}`,
    prepare: async (page) => {
      const basic = page
        .getByTestId('line')
        .filter({ hasText: /^Basic/ })
        .first();
      await basic.getByTestId('line-toggle').click();
      await expect(basic.getByTestId('line-detail')).toBeVisible();
      await expect(basic.getByTestId('line-detail')).toContainText('days');
    },
  },
  {
    name: 'sheet-tax',
    state: PREPARER_STATE,
    path: () => `/staff/payroll/runs/${ids().runs.sep}/people/${ids().persons.director}?tab=tax`,
    prepare: async (page) => {
      await expect(page.getByTestId('tax-sheet')).toBeVisible();
      await expect(page.getByTestId('regime-compare')).toContainText('Tax for the year');
      await expect(page.getByTestId('tax-line').first()).toBeVisible();
    },
  },
  {
    name: 'run-reader',
    state: READER_STATE,
    path: () => `/staff/payroll/runs/${ids().runs.aug}`,
    prepare: async (page) => {
      await expect(page.getByTestId('stage-rail')).toBeVisible();
      await expect(page.getByTestId('totals')).toHaveCount(0);
      await expect(page.getByText('not what people are paid')).toBeVisible();
    },
    // The bank reference is made at random by the setup.
    mask: (page) => [
      page.getByTestId('history').locator('time'),
      page.getByTestId('bank-reference'),
    ],
  },
  {
    name: 'groups',
    state: PREPARER_STATE,
    path: () => '/staff/payroll/groups',
    prepare: async (page) => {
      await expect(page.getByTestId('group').filter({ hasText: GROUP_NAME })).toBeVisible();
      // Other packages' browser tests leave legal entities of their own behind, and each has a pay group
      // from the seed: only the seeded demo company and this story's group belong on the picture.
      await page.getByTestId('group').evaluateAll(
        (cards, keep) => {
          for (const card of cards) {
            const title = card.querySelector('h2, h3')?.textContent ?? '';
            if (!keep.some((k) => title.startsWith(k)))
              (card.closest('li') ?? card).setAttribute('hidden', '');
          }
        },
        ['Demo Helios', GROUP_NAME],
      );
    },
  },
  {
    name: 'settings',
    state: PREPARER_STATE,
    path: () => '/staff/payroll/settings',
    prepare: async (page) => {
      await expect(page.getByTestId('type').first()).toBeVisible();
      await expect(page.getByTestId('policy')).toBeVisible();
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
        test.setTimeout(120_000);
        await setTheme(page, theme);
        await page.goto(screen.path());
        await screen.prepare(page);
        await settle(page);
        await expectNoAxeViolations(page, `${screen.name} ${theme} ${info.project.name}`);
        await expectNoRawKeys(page, `${screen.name} ${theme} ${info.project.name}`);
        await expectIndianGrouping(page, `${screen.name} ${theme} ${info.project.name}`);
        if (info.project.name.endsWith('phone')) await fitViewportToPage(page);
        await expectScreen(page, `${screen.name}-${theme}.png`, {
          ...(screen.mask ? { mask: screen.mask(page) } : {}),
        });
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth,
        );
        expect(overflow).toBeLessThanOrEqual(0);
      });
    });
  }
}

test.describe('no console errors', () => {
  test.use({ storageState: PREPARER_STATE });
  test('the run screen and a calculation sheet log no errors', async ({ page }) => {
    test.setTimeout(120_000);
    const errors = collectErrors(page);
    await page.goto(`/staff/payroll/runs/${ids().runs.sep}`);
    await expect(page.getByTestId('paid-panel')).toBeVisible();
    await page.goto(`/staff/payroll/runs/${ids().runs.sep}/people/${ids().persons.asha}`);
    await expect(page.getByTestId('hero')).toBeVisible();
    await settle(page);
    expect(errors).toEqual([]);
  });
});

test.describe('money is grouped the Indian way', () => {
  test.use({ storageState: PREPARER_STATE });
  test('a six-figure amount on the run screen reads ₹3,00,000, not ₹300,000', async ({ page }) => {
    test.setTimeout(120_000);
    await page.goto(`/staff/payroll/runs/${ids().runs.sep}`);
    await expect(page.getByTestId('tile-gross')).toBeVisible();
    // The team's gross pay for a month runs to lakhs: two digits, then groups of two, then three.
    await expect(page.getByTestId('tile-gross')).toContainText(/₹\d{1,2}(,\d{2})*,\d{3}/);
    const gross = (await page.getByTestId('tile-gross').innerText()).match(/₹[\d,]+/)?.[0] ?? '';
    expect(gross.replace(/[₹,]/g, '').length).toBeGreaterThanOrEqual(6);
    expect(gross).toMatch(/^₹\d{1,2}(,\d{2})*,\d{3}$/);
    await expectIndianGrouping(page, 'run screen');
  });
});
