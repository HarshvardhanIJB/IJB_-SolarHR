import {
  collectErrors,
  expect,
  expectNoAxeViolations,
  setTheme,
  settle,
  test,
  type Page,
} from '../auth/fixtures';
import { DATE_TEXT, expectScreen } from '../shared/screen';
import { ASHA_STATE, ENTRY_STATE, MAKER_STATE, STORY } from './env';
import { expectIndianGrouping, expectNoRawKeys, fitViewportToPage } from './helpers';
import { closeIncentivesDb, readIds } from './support';

/*
 * The incentives screens in light and dark, at the project's width (1440 and 360): the schemes and one
 * scheme with its versions in words, the inputs, the cycles and one paid cycle with the working behind
 * an amount, and the employee's own statements. WCAG 2.2 AA with no violations, no raw translation or code
 * on screen, no horizontal scroll, and the words of each screen asserted. The data is this package's own
 * invented team, scheme and cycles, made by the setup project. These checks only read.
 */

test.afterAll(async () => {
  await closeIncentivesDb();
});

interface Screen {
  name: string;
  state: string;
  path: () => string;
  prepare: (page: Page) => Promise<void>;
}

const ids = () => readIds();

const screens: Screen[] = [
  {
    name: 'schemes',
    state: MAKER_STATE,
    path: () => '/staff/incentives/schemes',
    prepare: async (page) => {
      await expect(page.getByRole('heading', { name: 'Incentive schemes' }).first()).toBeVisible();
      await expect(
        page.locator('[data-testid="scheme-row"]:visible', { hasText: STORY.scheme.name }),
      ).toHaveCount(1);
      await expect(
        page.getByText('Since 1 Aug 2026').locator('visible=true').first(),
      ).toBeVisible();
      await page.getByTestId('new-scheme').click();
      await expect(page.getByText('New incentive scheme').first()).toBeVisible();
      await expect(page.getByText('Cycle length').first()).toBeVisible();
    },
  },
  {
    name: 'scheme-record',
    state: MAKER_STATE,
    path: () => `/staff/incentives/schemes/${ids().schemeId}`,
    prepare: async (page) => {
      await expect(page.getByRole('heading', { name: STORY.scheme.name }).first()).toBeVisible();
      await expect(page.getByTestId('scheme-version')).toHaveCount(1);
      await expect(page.getByTestId('scheme-version')).toHaveAttribute('data-status', 'approved');
      const words = page.getByTestId('version-words');
      await expect(words).toContainText('A slab incentive.');
      await expect(words).toContainText('A slab applies to all units.');
      await expect(words).toContainText('Beyond that: ₹1,000.00 a unit.');
      await expect(words).toContainText('every month');
    },
  },
  {
    name: 'inputs',
    state: ENTRY_STATE,
    path: () => '/staff/incentives/inputs',
    prepare: async (page) => {
      await expect(page.getByRole('heading', { name: 'Incentive inputs' }).first()).toBeVisible();
      await expect(
        page.locator('[data-testid="input-row"]:visible', { hasText: STORY.scheme.name }),
      ).toHaveCount(4);
      await expect(page.getByTestId('upload-inputs')).toBeVisible();
      await page.getByTestId('enter-input').click();
      await expect(
        page.getByText('Nobody enters an input that pays themselves').first(),
      ).toBeVisible();
    },
  },
  {
    name: 'cycles',
    state: MAKER_STATE,
    path: () => '/staff/incentives',
    prepare: async (page) => {
      await expect(page.getByRole('heading', { name: 'Incentive cycles' }).first()).toBeVisible();
      await expect(page.locator('[data-testid="cycle-row"]:visible')).toHaveCount(2);
      await expect(
        page.locator('[data-testid="cycle-status"][data-status="paid"]:visible'),
      ).toContainText('Paid');
      await expect(
        page.locator('[data-testid="cycle-status"][data-status="draft"]:visible'),
      ).toContainText('Draft');
    },
  },
  {
    name: 'cycle-record',
    state: MAKER_STATE,
    path: () => `/staff/incentives/cycles/${ids().augustCycle}`,
    prepare: async (page) => {
      await expect(
        page.getByRole('heading', { name: 'INC-PANELSDEMO-260801' }).first(),
      ).toBeVisible();
      await expect(page.getByTestId('cycle-status')).toHaveAttribute('data-status', 'paid');
      await expect(page.getByTestId('cycle-total')).toHaveText('₹19,500.00');
      await page
        .locator('[data-testid="cycle-person"]:visible', { hasText: 'Asha Pillai' })
        .first()
        .click();
      await expect(page.getByTestId('working')).toContainText('units at ₹1,000.00 each');
    },
  },
  {
    name: 'my-incentives',
    state: ASHA_STATE,
    path: () => '/staff/me/incentives',
    prepare: async (page) => {
      await expect(page.getByRole('heading', { name: 'My incentives' }).first()).toBeVisible();
      await expect(page.locator('[data-testid="statement-row"]:visible')).toHaveCount(1);
      await expect(
        page.getByText(STORY.august.ashaPaise).locator('visible=true').first(),
      ).toBeVisible();
      await expect(page.getByText('Paid').locator('visible=true').first()).toBeVisible();
    },
  },
  {
    name: 'statement',
    state: ASHA_STATE,
    path: () => `/staff/me/incentives/${ids().augustCycle}`,
    prepare: async (page) => {
      await expect(
        page.getByRole('heading', { name: 'INC-PANELSDEMO-260801' }).first(),
      ).toBeVisible();
      await expect(page.getByTestId('statement-amount')).toHaveText(STORY.august.ashaPaise);
      const working = page.getByTestId('statement-working');
      await expect(working).toContainText('12 units at ₹1,000.00 each');
      await expect(working).toContainText(`Amount: ${STORY.august.ashaPaise}`);
      // Her own working only: never a colleague's figure.
      await expect(page.locator('body')).not.toContainText(STORY.august.balaPaise);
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
        // The picture: the screen's own region, dates made the same length every day. Amounts are the
        // invented story's own (figures the screen shows to this person).
        await expectScreen(page, `${screen.name}-${theme}.png`, { fixedText: DATE_TEXT });
      });
    });
  }
}

test.describe('no console errors', () => {
  test.use({ storageState: MAKER_STATE });
  test('the lists and a cycle load without errors', async ({ page }) => {
    test.setTimeout(120_000);
    const errors = collectErrors(page);
    for (const path of [
      '/staff/incentives',
      '/staff/incentives/schemes',
      `/staff/incentives/cycles/${ids().augustCycle}`,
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
