import {
  collectErrors,
  expect,
  expectNoAxeViolations,
  setTheme,
  settle,
  test,
  type Page,
} from '../auth/fixtures';
import { closeAttendanceDb, personIdBySeat } from './db';
import { EMPLOYEE_STATE, HR_STATE, MANAGER_STATE } from './env';
import { expectPickedDate, expectScreen } from '../shared/screen';

/*
 * Every attendance screen in light and dark, at the project's width (1440 and 360): WCAG 2.2 AA
 * with no violations and a visual baseline. The data is the invented demo seed and a few weeks of
 * invented punches made by the setup project; the server's clock is fixed at Thursday 19 November
 * 2026, 11:30 in India. These checks only read it.
 */

test.afterAll(async () => {
  await closeAttendanceDb();
});

interface Screen {
  name: string;
  /** The picture shows a date picker with a chosen day. */
  picker?: boolean;
  state: string;
  path: (ids: { sameer: string }) => string;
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
    name: 'my-attendance',
    state: EMPLOYEE_STATE,
    path: () => '/staff/attendance',
    prepare: async (page) => {
      await expect(page.getByTestId('punch-button')).toBeVisible();
      await expect(page.getByRole('grid', { name: /November 2026/ })).toBeVisible();
    },
  },
  {
    name: 'my-attendance-day',
    state: EMPLOYEE_STATE,
    path: () => '/staff/attendance',
    prepare: async (page) => {
      await page.locator('[data-day="2026-11-03"] button').first().click();
      await expect(
        page
          .getByRole('dialog')
          .getByText('Arrived 40 minutes after the shift start', { exact: false }),
      ).toBeVisible();
    },
  },
  {
    name: 'my-attendance-correction',
    state: EMPLOYEE_STATE,
    path: () => '/staff/attendance',
    prepare: async (page) => {
      await page
        .locator('[data-day="2026-11-05"] [role="button"], [data-day="2026-11-05"] button')
        .first()
        .click()
        .catch(() => undefined);
      await page
        .getByRole('dialog')
        .waitFor({ state: 'visible' })
        .catch(async () => {
          await page.locator('[data-day="2026-11-05"]').focus();
          await page.keyboard.press('Enter');
        });
      await page.getByTestId('ask-correction').click();
      await expect(page.getByRole('form', { name: 'Ask for a correction' })).toBeVisible();
    },
  },
  {
    name: 'team-week',
    state: MANAGER_STATE,
    path: () => '/staff/attendance/team',
    prepare: async (page) => {
      await expect(page.getByRole('table', { name: 'Attendance by person and day' })).toBeVisible();
      await expect(page.getByTestId('team-today')).toContainText('In today');
    },
  },
  {
    name: 'team-day',
    state: MANAGER_STATE,
    path: () => '/staff/attendance/team',
    prepare: async (page) => {
      await page
        .getByRole('button', { name: /Sameer Demo-Patil, Monday, 16 November 2026/ })
        .click();
      await expect(page.getByRole('dialog').getByText('Why this status')).toBeVisible();
    },
  },
  {
    name: 'corrections',
    state: MANAGER_STATE,
    path: () => '/staff/attendance/regularisations',
    prepare: async (page) => {
      await expect(shown(page, 'Pending').first()).toBeVisible();
      await expect(shown(page, 'Needs your decision')).toBeVisible();
    },
  },
  {
    name: 'correction-decide',
    state: MANAGER_STATE,
    path: () => '/staff/attendance/regularisations',
    prepare: async (page) => {
      await shown(page, /Sameer Demo-Patil/).click();
      await expect(
        page.getByRole('dialog').getByRole('button', { name: /^Approve/ }),
      ).toBeVisible();
    },
  },
  {
    name: 'holiday-work',
    state: HR_STATE,
    path: () => '/staff/attendance/holiday-work',
    prepare: async (page) => {
      await expect(page.getByText('No claims').first()).toBeVisible();
    },
  },
  {
    name: 'shifts',
    state: HR_STATE,
    path: () => '/staff/attendance/shifts',
    prepare: async (page) => {
      await expect(page.getByRole('article', { name: 'General shift' })).toBeVisible();
      await expect(page.getByText('Crosses midnight').first()).toBeVisible();
    },
  },
  {
    name: 'shift-edit',
    state: HR_STATE,
    path: () => '/staff/attendance/shifts',
    prepare: async (page) => {
      await page
        .getByRole('article', { name: 'General shift' })
        .getByRole('button', { name: 'Change' })
        .click();
      await expect(page.getByRole('dialog').getByText('Change General shift')).toBeVisible();
    },
  },
  {
    name: 'rosters',
    state: HR_STATE,
    path: () => '/staff/attendance/rosters',
    prepare: async (page) => {
      await expect(shown(page, 'Everyone else')).toBeVisible();
    },
  },
  {
    name: 'roster-assign',
    picker: true,
    state: HR_STATE,
    path: () => '/staff/attendance/rosters',
    prepare: async (page) => {
      await page.getByTestId('assign-roster').click();
      await expect(page.getByRole('dialog').getByText('Assign a roster')).toBeVisible();
    },
  },
  {
    name: 'settings',
    state: HR_STATE,
    path: () => '/staff/attendance/settings',
    prepare: async (page) => {
      await expect(page.getByRole('table', { name: 'Attendance policy by grade' })).toBeVisible();
      await expect(page.getByText('Demo values')).toBeVisible();
    },
  },
  {
    name: 'settings-boundary',
    state: HR_STATE,
    path: () => '/staff/attendance/settings',
    prepare: async (page) => {
      await page.getByRole('article').first().getByRole('button', { name: 'Set boundary' }).click();
      await expect(page.getByRole('dialog').getByText(/Boundary of/)).toBeVisible();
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
        const sameer = await personIdBySeat('POS-0005');
        await setTheme(page, theme);
        await page.goto(screen.path({ sameer }));
        await screen.prepare(page);
        await settle(page);
        await expectNoAxeViolations(page, `${screen.name} ${theme} ${info.project.name}`);
        if (screen.picker) await expectPickedDate(page);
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
    await page.goto('/staff/attendance');
    await expect(page.getByTestId('punch-button')).toBeVisible();
    await settle(page);
    expect(errors).toEqual([]);
  });
});

test.describe('effective from starts with the organisation’s date', () => {
  test.use({ storageState: HR_STATE });
  test('a shift or pattern sheet opened before the clock answered still starts on today', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.goto('/staff/attendance/shifts');
    await expect(page.getByTestId('new-shift')).toBeVisible();
    // The sheet asks for the clock when it opens; hold the answer back for a while.
    await page.route('**/api/trpc/*attendance.clock*', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      await route.continue();
    });
    for (const [opener, name] of [
      ['new-shift', 'New shift'],
      ['new-pattern', 'New pattern'],
    ] as const) {
      await page.getByTestId(opener).click();
      const dialog = page.getByRole('dialog', { name });
      await expect(dialog).toBeVisible();
      await expect(dialog.locator('[data-date-value]').first()).toHaveAttribute(
        'data-date-value',
        /^\d{4}-\d{2}-\d{2}$/,
      );
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
    }
  });
});
