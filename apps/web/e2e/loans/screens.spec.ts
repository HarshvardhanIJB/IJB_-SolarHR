import {
  collectErrors,
  expect,
  expectNoAxeViolations,
  setTheme,
  settle,
  test,
  type Page,
} from '../auth/fixtures';
import { DATE_TEXT, expectScreen, type FixedText } from '../shared/screen';
import { ASHA_STATE, HR_STATE, STORY } from './env';
import { expectIndianGrouping, expectNoRawKeys, fitViewportToPage } from './helpers';
import { closeLoansDb, readIds } from './support';

/*
 * The three loans screens in light and dark, at the project's width (1440 and 360): the list of loans with
 * the ask sheet open and its schedule preview, one loan with its schedule, and the employee's own loans.
 * WCAG 2.2 AA with no violations, no raw translation or code on screen, no horizontal scroll, and the words
 * of each screen asserted, and a picture of each. The data is this package's own invented team and its two
 * loans, made by the setup project. No date is asserted (loans work on the real day): in the pictures dates,
 * months and the random loan numbers are given a fixed text, and what a side sheet shows is masked.
 * These checks only read.
 */

test.afterAll(async () => {
  await closeLoansDb();
});

interface Screen {
  name: string;
  state: string;
  path: () => string;
  prepare: (page: Page) => Promise<void>;
}

const ids = () => readIds();

/** What differs from one day or run to the next. */
const VARYING: FixedText[] = [
  ...DATE_TEXT,
  { pattern: /\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sept|Oct|Nov|Dec) \d{4}\b/, to: 'Mar 2026' },
  { pattern: /LN-[0-9A-F]{8}/, to: 'LN-00000000' },
];

const screens: Screen[] = [
  {
    name: 'loans-list',
    state: HR_STATE,
    path: () => '/staff/loans',
    prepare: async (page) => {
      await expect(page.getByRole('heading', { name: 'Loans and advances' }).first()).toBeVisible();
      await expect(page.locator('[data-testid="loan-row"]:visible')).toHaveCount(2);
      await expect(
        page.locator('[data-testid="loan-status"][data-status="requested"]:visible'),
      ).toContainText('Waiting for approval');
      await expect(
        page.locator('[data-testid="loan-status"][data-status="disbursed"]:visible'),
      ).toContainText('Paid out');
      // The ask sheet, with the schedule it would make for ₹30,000 over 6 instalments.
      await page.getByTestId('ask-loan').click();
      await expect(page.getByText('Raise a loan or advance').first()).toBeVisible();
      await page.getByTestId('ask-principal').fill('30000');
      await page.getByTestId('ask-principal').blur();
      await expect(page.getByTestId('preview-row')).toHaveCount(STORY.waiting.instalments);
      await expect(page.getByTestId('preview-sum')).toContainText('add up to ₹30,000');
    },
  },
  {
    name: 'loan-record',
    state: HR_STATE,
    path: () => `/staff/loans/${ids().loans.running}`,
    prepare: async (page) => {
      await expect(page.getByRole('heading', { name: ids().runningSerial }).first()).toBeVisible();
      await expect(page.getByRole('tab', { name: /Schedule/ })).toBeVisible();
      await expect(page.getByTestId('schedule')).toBeVisible();
      await expect(page.getByTestId('schedule-row')).toHaveCount(STORY.running.instalments);
      await expect(page.getByTestId('schedule-total')).toHaveText('₹60,000.00');
      await expect(page.getByText('Scheduled').first()).toBeVisible();
      await expect(page.getByText('Paid out').first()).toBeVisible();
      await expect(page.getByText('NEFT-DEMO-0001').first()).toBeVisible();
    },
  },
  {
    name: 'my-loans',
    state: ASHA_STATE,
    path: () => '/staff/me/loans',
    prepare: async (page) => {
      await expect(page.getByRole('heading', { name: 'My loans' }).first()).toBeVisible();
      await expect(page.locator('[data-testid="loan-row"]:visible')).toHaveCount(1);
      await expect(
        page.locator('[data-testid="loan-status"][data-status="requested"]:visible'),
      ).toContainText('Waiting for approval');
      await expect(page.getByTestId('ask-loan').first()).toContainText('Ask for a loan or advance');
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
        // The dev server's own issue badge is not part of the product.
        await page.addStyleTag({ content: 'nextjs-portal { display: none !important; }' });
        const name = `${screen.name} ${theme} ${info.project.name}`;
        await expectNoAxeViolations(page, name);
        await expectNoRawKeys(page, name);
        await expectIndianGrouping(page, name);
        if (phone) await fitViewportToPage(page);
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
        await expectScreen(page, `${screen.name}-${theme}.png`, {
          fixedText: VARYING,
          // The ask sheet is not part of the content region, so its months are masked instead.
          mask: [
            page.locator('[data-month-value]'),
            page.locator('[data-testid="preview-row"] td:nth-child(2)'),
          ],
        });
      });
    });
  }
}

test.describe('no console errors', () => {
  test.use({ storageState: HR_STATE });
  test('the list and a loan load without errors', async ({ page }) => {
    test.setTimeout(120_000);
    const errors = collectErrors(page);
    for (const path of ['/staff/loans', `/staff/loans/${ids().loans.running}`]) {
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
