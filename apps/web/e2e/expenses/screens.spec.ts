import {
  collectErrors,
  expect,
  expectNoAxeViolations,
  setTheme,
  settle,
  test,
  type Page,
} from '../auth/fixtures';
import {
  ASHA_STATE,
  FINANCE_STATE,
  HR_STATE,
  LEAD_STATE,
  PAYER_STATE,
  VERIFIER_STATE,
} from './env';
import { expectIndianGrouping, expectNoRawKeys, fitViewportToPage } from './helpers';
import { closeExpensesDb, readIds } from './support';
import { expectScreen } from '../shared/screen';

/*
 * Every expenses screen in light and dark, at the project's width (1440 and 360): WCAG 2.2 AA with
 * no violations, no raw translation or code on screen, no horizontal scroll and a visual baseline.
 * The data is this package's own invented team and its claims at every stage, made by the setup
 * project; the server's clock is fixed on Monday 28 September 2026, so nothing here depends on the day
 * the tests run. The trail's times are the real minutes the setup ran, so only those time lines are masked. These
 * checks only read.
 */

test.afterAll(async () => {
  await closeExpensesDb();
});

interface Screen {
  name: string;
  state: string;
  path: () => string;
  prepare: (page: Page) => Promise<void>;
  mask?: (page: Page) => ReturnType<Page['locator']>[];
}

const ids = () => readIds();

const screens: Screen[] = [
  {
    name: 'my-claims',
    state: ASHA_STATE,
    path: () => '/staff/me/claims',
    prepare: async (page) => {
      await expect(page.locator('[data-testid="claim-row"]:visible').first()).toBeVisible();
      await expect(page.locator('[data-testid="claim-row"]:visible')).toHaveCount(3);
      await expect(
        page.locator('[data-testid="claim-status"][data-status="sent_back"]:visible'),
      ).toBeVisible();
    },
  },
  {
    name: 'wizard-bills',
    state: ASHA_STATE,
    path: () => `/staff/me/claims/${ids().claims.draft}/edit`,
    prepare: async (page) => {
      await expect(page.getByTestId('wizard-bill')).toHaveCount(2);
      await expect(page.getByTestId('claim-summary')).toBeVisible();
      await expect(page.locator('[data-flag="over_bill_limit"]').first()).toBeVisible();
    },
  },
  {
    name: 'claim-sent-back',
    state: ASHA_STATE,
    path: () => `/staff/me/claims/${ids().claims.sentBack}`,
    prepare: async (page) => {
      await expect(page.getByTestId('record-bill')).toHaveCount(1);
      await expect(
        page.getByText('Please add the bill number to the meal bill.').first(),
      ).toBeVisible();
    },
    mask: (page) => [page.locator('[data-testid="claim-trail"] time')],
  },
  {
    name: 'dashboard',
    state: FINANCE_STATE,
    path: () => '/staff/expenses',
    prepare: async (page) => {
      await expect(page.getByTestId('dashboard')).toBeVisible();
      await expect(page.getByTestId('tile-paid-total')).toBeVisible();
      await expect(page.getByTestId('ageing-table')).toBeVisible();
    },
  },
  {
    name: 'verify-list',
    state: VERIFIER_STATE,
    path: () => '/staff/expenses/verify',
    prepare: async (page) => {
      await expect(page.locator('[data-testid="verify-row"]:visible').first()).toBeVisible();
    },
  },
  {
    name: 'desk',
    state: VERIFIER_STATE,
    path: () => `/staff/expenses/verify/${ids().claims.waiting}`,
    prepare: async (page) => {
      await expect(page.getByTestId('desk')).toBeVisible();
      await expect(page.getByTestId('desk-file').locator('img')).toBeVisible();
      await page.waitForFunction(() => {
        const img = document.querySelector(
          '[data-testid="desk-file"] img',
        ) as HTMLImageElement | null;
        return Boolean(img && img.complete && img.naturalWidth > 0);
      });
    },
  },
  {
    name: 'decision',
    state: LEAD_STATE,
    path: () => `/staff/expenses/claims/${ids().claims.awaitingManager}`,
    prepare: async (page) => {
      await expect(page.getByRole('button', { name: 'Approve' })).toBeVisible();
      await expect(page.getByTestId('record-bill')).toHaveCount(1);
    },
    mask: (page) => [page.locator('[data-testid="claim-trail"] time')],
  },
  {
    name: 'payments',
    state: PAYER_STATE,
    path: () => '/staff/expenses/payments',
    prepare: async (page) => {
      await expect(page.locator('[data-testid="pay-row"]:visible').first()).toBeVisible();
    },
  },
  {
    name: 'claims',
    state: HR_STATE,
    path: () => '/staff/expenses/claims',
    prepare: async (page) => {
      await expect(page.locator('[data-testid="claim-row"]:visible').first()).toBeVisible();
    },
  },
  {
    name: 'settings',
    state: FINANCE_STATE,
    path: () => '/staff/expenses/settings',
    prepare: async (page) => {
      await expect(page.getByTestId('dimension-category')).toBeVisible();
      await expect(page.getByTestId('dimension-project')).toBeVisible();
      await expect(page.getByTestId('dimension-row').first()).toBeVisible();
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
        await expectScreen(page, `${screen.name}-${theme}.png`, {
          ...(screen.mask ? { mask: screen.mask(page) } : {}),
        });
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth,
        );
        const wide = await page.evaluate(() =>
          [...document.querySelectorAll('body *')]
            .filter(
              (e) =>
                e.getBoundingClientRect().right > window.innerWidth + 0.5 &&
                !e.parentElement?.closest('[class*="overflow-x-auto"]'),
            )
            .slice(0, 6)
            .map((e) => `${e.tagName}.${String(e.className).slice(0, 90)}`),
        );
        expect(overflow, JSON.stringify(wide)).toBeLessThanOrEqual(0);
      });
    });
  }
}

test.describe('no console errors', () => {
  test.use({ storageState: FINANCE_STATE });
  test('the dashboard, the desk and the payments page load without errors', async ({ page }) => {
    test.setTimeout(120_000);
    const errors = collectErrors(page);
    for (const path of [
      '/staff/expenses',
      '/staff/expenses/verify',
      '/staff/expenses/payments',
      '/staff/expenses/settings',
    ]) {
      await page.goto(path);
      await settle(page);
    }
    expect(
      errors.filter(
        (e) =>
          !/favicon|Failed to load resource: the server responded with a status of 40[34]/.test(e),
      ),
    ).toEqual([]);
  });
});
