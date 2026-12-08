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
import { DATE_TEXT, expectScreen } from '../shared/screen';
import { CHETAN_STATE, IDS_FILE, MAKER_STATE, PEOPLE, VERIFIER_STATE } from './env';
import { expectIndianGrouping, expectNoRawKeys, fitViewportToPage } from './helpers';
import type { FnfIds } from './support';

/*
 * Every settlement, bonus and gratuity screen in light and dark, at the project's width (1440 and
 * 360): WCAG 2.2 AA with no violations, no raw translation key or line code on screen, Indian digit
 * grouping, no horizontal scroll and a picture of the main region (e2e/shared/screen.ts). The data is
 * this package's own invented entity and team (setup.spec.ts); the server's clock is fixed on
 * Wednesday 28 October 2026. The trail's times are the real instants the setup ran, so they are masked.
 * These checks only read.
 */

const ids = (): FnfIds => JSON.parse(readFileSync(IDS_FILE, 'utf8'));
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

interface Screen {
  name: string;
  state: string;
  path: () => string;
  prepare: (page: Page) => Promise<void>;
  mask?: (page: Page) => ReturnType<Page['locator']>[];
}

/** Only this package's own legal entity in a picture. */
async function mine(page: Page) {
  const combo = page.getByRole('combobox', { name: 'Legal entity' }).first();
  await combo.click();
  await page.getByRole('option', { name: new RegExp(escape(ids().entityName)) }).click();
}

const screens: Screen[] = [
  {
    name: 'settlements-list',
    state: MAKER_STATE,
    path: () => '/staff/payroll/settlements',
    prepare: async (page) => {
      await expect(page.getByTestId('settlement-row')).toHaveCount(2);
      await expect(page.getByTestId('settlements')).toContainText(PEOPLE.bala);
      await expect(page.getByTestId('settlements')).toContainText(PEOPLE.dev);
    },
  },
  {
    name: 'settlements-all',
    state: MAKER_STATE,
    path: () => '/staff/payroll/settlements',
    prepare: async (page) => {
      await page.getByRole('radio', { name: 'All' }).click();
      await expect(page.getByTestId('settlement-row')).toHaveCount(3);
      await expect(
        page.getByTestId('settlement-row').filter({ hasText: PEOPLE.chetan }),
      ).toHaveAttribute('data-deadline', 'paid_late');
    },
  },
  {
    name: 'settlement-paid',
    state: MAKER_STATE,
    path: () => `/staff/payroll/settlements/${ids().settlements.chetan}`,
    prepare: async (page) => {
      await expect(page.getByTestId('stage-bar')).toHaveAttribute('data-status', 'paid');
      await expect(page.getByTestId('totals')).toBeVisible();
      await expect(page.getByTestId('group-settlement')).toContainText('Notice not served');
      await expect(page.getByTestId('statement-download')).toBeVisible();
    },
    mask: (page) => [page.getByTestId('trail')],
  },
  {
    name: 'settlement-explain',
    state: MAKER_STATE,
    path: () => `/staff/payroll/settlements/${ids().settlements.chetan}`,
    prepare: async (page) => {
      const line = page.getByTestId('group-recoveries').getByTestId('line').first();
      await line.getByTestId('line-toggle').click();
      await expect(line.getByTestId('line-detail')).toContainText('Notice');
    },
    mask: (page) => [page.getByTestId('trail')],
  },
  {
    name: 'settlement-draft',
    state: MAKER_STATE,
    path: () => `/staff/payroll/settlements/${ids().settlements.bala}`,
    prepare: async (page) => {
      await expect(page.getByTestId('stage-bar')).toHaveAttribute('data-status', 'draft');
      await expect(page.getByTestId('next-action')).toHaveAttribute('data-action', 'prepare');
      await expect(page.getByTestId('send')).toBeEnabled();
      await expect(page.getByTestId('recovery-add')).toBeVisible();
    },
    mask: (page) => [page.getByTestId('trail')],
  },
  {
    name: 'settlement-checking',
    state: VERIFIER_STATE,
    path: () => `/staff/payroll/settlements/${ids().settlements.dev}`,
    prepare: async (page) => {
      await expect(page.getByTestId('next-action')).toHaveAttribute('data-action', 'verify');
      await expect(page.getByTestId('verify')).toBeVisible();
      // His August pay was held: it is part of what is payable.
      await expect(page.getByTestId('group-held')).toBeVisible();
    },
    mask: (page) => [page.getByTestId('trail')],
  },
  {
    name: 'start-settlement',
    state: MAKER_STATE,
    path: () => '/staff/payroll/settlements',
    prepare: async (page) => {
      await page.getByTestId('start-settlement').click();
      await expect(page.getByRole('dialog')).toBeVisible();
    },
  },
  {
    name: 'bonus-runs',
    state: MAKER_STATE,
    path: () => '/staff/payroll/bonus',
    prepare: async (page) => {
      await expect(page.getByTestId('bonus-run-row')).toHaveCount(1);
    },
  },
  {
    name: 'bonus-run',
    state: MAKER_STATE,
    path: () => `/staff/payroll/bonus/${ids().bonusRunId}`,
    prepare: async (page) => {
      await expect(page.getByTestId('bonus-register')).toBeVisible();
      await expect(
        page.getByTestId('register-row').filter({ hasText: PEOPLE.chetan }),
      ).toHaveAttribute('data-outcome', 'excluded');
    },
  },
  {
    name: 'gratuity',
    state: MAKER_STATE,
    path: () => '/staff/payroll/gratuity',
    prepare: async (page) => {
      await mine(page);
      await expect(page.getByTestId('gratuity-row').first()).toBeVisible();
      await expect(page.getByTestId('gratuity-table')).not.toContainText(PEOPLE.chetan);
      await expect(page.getByTestId('accrual-row').first()).toBeVisible();
    },
  },
  {
    name: 'my-statement',
    state: CHETAN_STATE,
    path: () => '/staff/me/payslips',
    prepare: async (page) => {
      await expect(page.getByTestId('my-statement')).toHaveCount(1);
      await expect(page.getByTestId('my-statement-download')).toBeEnabled();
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
        await page.addStyleTag({ content: 'nextjs-portal { display: none !important; }' });
        const name = `${screen.name} ${theme} ${info.project.name}`;
        await expectNoAxeViolations(page, name);
        await expectNoRawKeys(page, name);
        await expectIndianGrouping(page, name);
        if (phone) await fitViewportToPage(page);
        else {
          await page.evaluate(() => window.scrollTo(0, 0));
          await page.waitForFunction(
            () => !document.querySelector('p.truncate.text-headline[aria-hidden="true"]'),
          );
        }
        await expectScreen(page, `${screen.name}-${theme}.png`, {
          ...(screen.mask ? { mask: screen.mask(page) } : {}),
          fixedText: DATE_TEXT,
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
  test.use({ storageState: MAKER_STATE });
  test('the settlement, bonus and gratuity pages log no errors', async ({ page }, info) => {
    test.skip(info.project.name.endsWith('phone'), 'desktop project only');
    test.setTimeout(120_000);
    const errors = collectErrors(page);
    for (const path of [
      '/staff/payroll/settlements',
      `/staff/payroll/settlements/${ids().settlements.chetan}`,
      '/staff/payroll/bonus',
      `/staff/payroll/bonus/${ids().bonusRunId}`,
      '/staff/payroll/gratuity',
    ]) {
      await page.goto(path);
      await settle(page);
      expect(errors, path).toEqual([]);
    }
  });
});
