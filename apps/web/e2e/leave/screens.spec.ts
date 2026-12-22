import {
  collectErrors,
  expect,
  expectNoAxeViolations,
  setTheme,
  settle,
  test,
  type Page,
} from '../auth/fixtures';
import { CALENDAR_NAME, EMPLOYEE_STATE, HR_STATE, MANAGER_STATE, DAYS, daysText } from './env';
import { closeLeaveDb } from './support';
import { pickDateAnywhere, pickMonth } from '../shared/pick-date';
import { expectScreen } from '../shared/screen';

/*
 * Every leave screen in light and dark, at the project's width (1440 and 360): WCAG 2.2 AA with no
 * violations and a visual baseline. The data is this package's own invented people, a published 2030
 * calendar and leave on 2030 days made by the setup project; the server's leave clock is fixed on
 * Thursday 14 March 2030, so nothing here depends on the day the tests run. These checks only read it.
 */

test.afterAll(async () => {
  await closeLeaveDb();
});

interface Screen {
  name: string;
  state: string;
  path: string;
  prepare: (page: Page) => Promise<void>;
}

/** The visible match: tables and phone cards both render the text, only one is shown. */
const shown = (page: Page, text: string | RegExp) =>
  page
    .getByText(text, { exact: typeof text === 'string' })
    .locator('visible=true')
    .first();

const screens: Screen[] = [
  {
    name: 'my-leave',
    state: EMPLOYEE_STATE,
    path: '/staff/leave',
    prepare: async (page) => {
      await expect(page.getByTestId('balance-days-EL')).toHaveText(daysText('22.5'));
      await expect(page.getByTestId('upcoming-requests')).toBeVisible();
      await expect(page.getByTestId('holidays-section')).toContainText('Demo Spring Festival');
    },
  },
  {
    name: 'my-leave-ledger',
    state: EMPLOYEE_STATE,
    path: '/staff/leave',
    prepare: async (page) => {
      await page.getByTestId('balance-EL').click();
      await expect(page.getByTestId('ledger')).toBeVisible();
      await expect(
        page
          .getByTestId('ledger')
          .getByText(/Leave policy by grade and leave type, in force since 1 Jan 2026/)
          .first(),
      ).toBeVisible();
    },
  },
  {
    name: 'apply',
    state: EMPLOYEE_STATE,
    path: '/staff/leave',
    prepare: async (page) => {
      await page.getByTestId('apply-leave').click();
      const sheet = page.getByRole('dialog');
      await pickDateAnywhere(page, sheet.getByLabel('From'), DAYS.from);
      await pickDateAnywhere(page, sheet.getByLabel('To'), DAYS.to);
      await sheet.getByRole('radio', { name: 'First half' }).last().click();
      await expect(page.getByTestId('leave-total')).toHaveText('Total: 2.5 days');
      await expect(sheet.getByText('Holiday · Demo Spring Festival')).toBeVisible();
    },
  },
  {
    name: 'request',
    state: EMPLOYEE_STATE,
    path: '/staff/leave',
    prepare: async (page) => {
      await page
        .getByTestId('upcoming-requests')
        .getByRole('button', { name: /Casual leave/ })
        .click();
      await expect(page.getByTestId('request-days')).toBeVisible();
    },
  },
  {
    name: 'team',
    state: MANAGER_STATE,
    path: `/staff/leave/team?date=2030-03-07`,
    prepare: async (page) => {
      await expect(page.getByTestId('who-is-out')).toContainText('Farid Demo-LeaveEmp');
      await expect(page.getByRole('grid', { name: /March 2030/ })).toBeVisible();
    },
  },
  {
    name: 'requests',
    state: MANAGER_STATE,
    path: '/staff/leave/requests',
    prepare: async (page) => {
      await expect(shown(page, 'Farid Demo-LeaveEmp')).toBeVisible();
    },
  },
  {
    name: 'request-decide',
    state: MANAGER_STATE,
    path: '/staff/leave/requests',
    prepare: async (page) => {
      await shown(page, 'Farid Demo-LeaveEmp').click();
      await expect(
        page.getByRole('dialog').getByRole('button', { name: /^Approve/ }),
      ).toBeVisible();
    },
  },
  {
    name: 'holidays',
    state: HR_STATE,
    path: '/staff/leave/holidays',
    prepare: async (page) => {
      await expect(shown(page, CALENDAR_NAME)).toBeVisible();
    },
  },
  {
    name: 'holiday-calendar',
    state: HR_STATE,
    path: '/staff/leave/holidays',
    prepare: async (page) => {
      await shown(page, CALENDAR_NAME).click();
      await expect(page.getByTestId('published-holidays')).toContainText('Demo Spring Festival');
    },
  },
  {
    name: 'holidays-new',
    state: HR_STATE,
    path: '/staff/leave/holidays',
    prepare: async (page) => {
      await page.getByTestId('new-calendar').click();
      await expect(page.getByRole('dialog').getByText('New holiday calendar')).toBeVisible();
    },
  },
  {
    name: 'types',
    state: HR_STATE,
    path: '/staff/leave/types',
    prepare: async (page) => {
      await expect(shown(page, 'Earned leave')).toBeVisible();
    },
  },
  {
    name: 'type-edit',
    state: HR_STATE,
    path: '/staff/leave/types',
    prepare: async (page) => {
      await shown(page, 'Casual leave').click();
      await expect(page.getByRole('dialog').getByLabel('Code')).toHaveValue('CL');
    },
  },
  {
    name: 'balances',
    state: HR_STATE,
    path: '/staff/leave/balances',
    prepare: async (page) => {
      await expect(shown(page, 'Esha Demo-LeaveEmp')).toBeVisible();
    },
  },
  {
    name: 'adjustments',
    state: HR_STATE,
    path: '/staff/leave/balances',
    prepare: async (page) => {
      await page.getByRole('tab', { name: 'Adjustments' }).click();
      await expect(page.getByTestId('new-adjustment')).toBeVisible();
    },
  },
  {
    name: 'policy',
    state: HR_STATE,
    path: '/staff/leave/balances',
    prepare: async (page) => {
      await page.getByRole('tab', { name: 'Policy' }).click();
      await expect(page.getByRole('table', { name: /Entitlement per year/ })).toBeVisible();
    },
  },
  {
    name: 'loss-of-pay',
    state: HR_STATE,
    path: '/staff/leave/loss-of-pay',
    prepare: async (page) => {
      await pickMonth(page, page.getByLabel('Month'), '2030-03');
      await expect(page.getByText('No loss of pay')).toBeVisible();
    },
  },
];

test.describe.configure({ mode: 'parallel' });

for (const theme of ['light', 'dark'] as const) {
  for (const screen of screens) {
    test.describe(`${screen.name} (${theme})`, () => {
      test.use({ storageState: screen.state });
      test('looks right, has no accessibility violations and no horizontal scroll', async ({
        page,
      }, info) => {
        test.setTimeout(120_000);
        await setTheme(page, theme);
        await page.goto(screen.path);
        await screen.prepare(page);
        await settle(page);
        await expectNoAxeViolations(page, `${screen.name} ${theme} ${info.project.name}`);
        await expectScreen(page, `${screen.name}-${theme}.png`);
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth,
        );
        expect(overflow).toBeLessThanOrEqual(0);
      });
    });
  }
}

test.describe('no console errors', () => {
  test.use({ storageState: EMPLOYEE_STATE });
  test('the employee’s screen logs no errors', async ({ page }) => {
    test.setTimeout(120_000);
    const errors = collectErrors(page);
    await page.goto('/staff/leave');
    await expect(page.getByTestId('balance-days-EL')).toBeVisible();
    await settle(page);
    expect(errors).toEqual([]);
  });
});

test.describe('a request that could not be made is never read as "nothing"', () => {
  test.use({ storageState: EMPLOYEE_STATE });
  test('with the balances request failing My leave claims neither no holidays nor no leave, and a retry fills both', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    // The requests and the holidays can only be asked once the balances have named the person and the
    // server's date, so while that request fails they are not asked at all.
    const balances = /leave\.me\.balances/;
    await page.route(balances, (route) => route.abort());
    await page.goto('/staff/leave');
    // The balances banner uses the screen's own words for the error; what it always has is the retry.
    const failed = page
      .getByRole('alert')
      .filter({ has: page.getByRole('button', { name: 'Try again' }) });
    await expect(failed).toBeVisible();
    await settle(page);
    await expect(
      page.getByText('No holiday calendar is published for your place this year.'),
    ).toHaveCount(0);
    await expect(page.getByText('No leave yet')).toHaveCount(0);
    await expect(page.getByText('When you apply for leave it appears here.')).toHaveCount(0);
    await expect(page.getByText('No leave balances yet.')).toHaveCount(0);
    await expectNoAxeViolations(page, 'my leave not loaded');

    await page.unroute(balances);
    await failed.getByRole('button', { name: 'Try again' }).click();
    await expect(failed).toHaveCount(0);
    await expect(page.getByTestId('balance-days-EL')).toBeVisible();
    await expect(page.getByTestId('upcoming-requests').getByText('Casual leave')).toBeVisible();
    await expect(page.getByTestId('holidays-section')).toContainText('Demo Spring Festival');
  });
});
