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
import { EMPLOYEE_STATE, HEAD_STATE, HR_STATE, IDS_FILE, LEAD_STATE, PEOPLE } from './env';
import { expectNoRawKeys } from './helpers';
import { closeCloseDb } from './support';

/*
 * Every period-close screen in light and dark, at the project's width (1440 and 360): WCAG 2.2 AA with
 * no violations, no raw translation key on screen, no horizontal scroll and a visual baseline. The data
 * is this package's own invented team and worked days in June and July 2031, made by the setup project;
 * the servers' clocks are fixed on Monday 28 July 2031, so nothing here depends on the day the tests
 * run and no value needs masking. These checks only read.
 */

test.afterAll(async () => {
  await closeCloseDb();
});

const ids = (): { periodId: string; previousId: string; nextId: string } =>
  JSON.parse(readFileSync(IDS_FILE, 'utf8'));

interface Screen {
  name: string;
  state: string;
  path: () => string;
  prepare: (page: Page) => Promise<void>;
}

const screens: Screen[] = [
  {
    name: 'verification',
    state: LEAD_STATE,
    path: () => '/staff/attendance/verification',
    prepare: async (page) => {
      await expect(page.getByTestId('member-card')).toHaveCount(3);
      const asha = page.getByTestId('member-card').filter({ hasText: PEOPLE.asha });
      await expect(asha.getByTestId('member-issues')).toContainText('Absent on');
      await expect(page.getByTestId('sign-off')).toBeVisible();
    },
  },
  {
    name: 'verification-days',
    state: LEAD_STATE,
    path: () => '/staff/attendance/verification',
    prepare: async (page) => {
      const asha = page.getByTestId('member-card').filter({ hasText: PEOPLE.asha });
      await asha.getByRole('button', { name: 'Open days' }).click();
      await expect(page.getByTestId('person-days')).toBeVisible();
      await expect(page.getByTestId('person-day').first()).toBeVisible();
    },
  },
  {
    name: 'verification-head',
    state: HEAD_STATE,
    path: () => '/staff/attendance/verification',
    prepare: async (page) => {
      await expect(page.getByTestId('level-below')).toContainText(PEOPLE.lead);
      await expect(page.getByText('Waiting for the level below')).toBeVisible();
    },
  },
  {
    name: 'line',
    state: HR_STATE,
    path: () => `/staff/attendance/periods/${ids().periodId}`,
    prepare: async (page) => {
      await expect(page.getByTestId('line-hero')).toBeVisible();
      await expect(page.getByTestId('line-node')).toHaveCount(4);
      await expect(page.getByTestId('cutoff')).toContainText('Due in 2 days');
    },
  },
  {
    name: 'periods',
    state: HR_STATE,
    path: () => '/staff/attendance/periods',
    prepare: async (page) => {
      await expect(page.getByTestId('cycle-card').first()).toBeVisible();
      await expect(page.getByTestId('period-row').first()).toBeVisible();
    },
  },
  {
    name: 'close',
    state: HR_STATE,
    path: () => `/staff/attendance/periods/${ids().periodId}/close`,
    prepare: async (page) => {
      await expect(page.getByTestId('checks')).toBeVisible();
      await expect(page.getByTestId('check').first()).toBeVisible();
    },
  },
  {
    name: 'register',
    state: HR_STATE,
    path: () => `/staff/attendance/periods/${ids().periodId}/register`,
    prepare: async (page) => {
      await expect(page.getByText('Preview, not final')).toBeVisible();
      await expect(
        page.getByTestId('register').getByRole('row', { name: new RegExp(PEOPLE.chetan) }),
      ).toBeVisible();
    },
  },
  {
    name: 'overtime',
    state: HR_STATE,
    path: () => `/staff/attendance/overtime?period=${ids().periodId}`,
    prepare: async (page) => {
      await expect(page.getByTestId('overtime-row').filter({ hasText: PEOPLE.asha })).toBeVisible();
    },
  },
  {
    name: 'overtime-decision',
    state: LEAD_STATE,
    path: () => `/staff/attendance/overtime?period=${ids().periodId}`,
    prepare: async (page) => {
      const row = page.getByTestId('overtime-row').filter({ hasText: PEOPLE.asha });
      await row.getByRole('button', { name: 'Details' }).click();
      await expect(page.getByTestId('overtime-days')).toBeVisible();
      await expect(
        page.getByRole('dialog').getByRole('button', { name: /^Approve/ }),
      ).toBeVisible();
    },
  },
  {
    name: 'overtime-own',
    state: EMPLOYEE_STATE,
    path: () => `/staff/attendance/overtime?period=${ids().periodId}`,
    prepare: async (page) => {
      await expect(page.getByTestId('overtime-row').filter({ hasText: PEOPLE.asha })).toBeVisible();
      await expect(page.getByTestId('compute-overtime')).toHaveCount(0);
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
        await expect(page).toHaveScreenshot(`${screen.name}-${theme}.png`, { fullPage: true });
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth,
        );
        expect(overflow).toBeLessThanOrEqual(0);
      });
    });
  }
}

test.describe('no console errors', () => {
  test.use({ storageState: LEAD_STATE });
  test('the manager’s screen logs no errors', async ({ page }) => {
    test.setTimeout(120_000);
    const errors = collectErrors(page);
    await page.goto('/staff/attendance/verification');
    await expect(page.getByTestId('member-card').first()).toBeVisible();
    await settle(page);
    expect(errors).toEqual([]);
  });
});
