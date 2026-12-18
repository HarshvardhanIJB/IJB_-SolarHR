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
import {
  CHAIN_LEVELS,
  DIRECTOR_STATE,
  EMPLOYEE_STATE,
  HEAD_STATE,
  HR_STATE,
  IDS_FILE,
  LEAD_STATE,
  PEOPLE,
} from './env';
import { expectNoRawKeys } from './helpers';
import { closeCloseDb } from './support';
import { expectScreen } from '../shared/screen';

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

const ids = (): { periodId: string; previousId: string; nextId: string; deepPeriodId: string } =>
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
    // A line six managers deep: every card keeps its width on a phone and no button leaves its card.
    name: 'line-deep',
    state: HR_STATE,
    path: () => `/staff/attendance/periods/${ids().deepPeriodId}`,
    prepare: async (page) => {
      await expect(page.getByTestId('line-node')).toHaveCount(CHAIN_LEVELS + 1);
      const wide = await page.evaluate(() => {
        const out: string[] = [];
        for (const button of document.querySelectorAll('[data-testid="confirm-for"]')) {
          const card = button.closest('.rounded-card');
          if (!card) continue;
          const b = button.getBoundingClientRect();
          const c = card.getBoundingClientRect();
          if (b.right > c.right + 0.5 || b.left < c.left - 0.5 || c.right > window.innerWidth + 0.5)
            out.push(`${button.textContent} ${Math.round(b.right)} > ${Math.round(c.right)}`);
        }
        return out;
      });
      expect(wide, 'buttons outside their card').toEqual([]);
      // Every card is at least as wide as the middle of the screen: depth never squeezes it.
      const narrow = await page.evaluate(() =>
        [...document.querySelectorAll('[data-testid="line-node"] .rounded-card')]
          .filter((c) => c.getBoundingClientRect().width < Math.min(260, window.innerWidth * 0.7))
          .map((c) => Math.round(c.getBoundingClientRect().width)),
      );
      if (page.viewportSize()!.width < 640) expect(narrow, 'squeezed cards').toEqual([]);
    },
  },
  {
    name: 'periods',
    state: HR_STATE,
    path: () => '/staff/attendance/periods',
    prepare: async (page) => {
      await expect(page.getByTestId('cycle-card')).toHaveCount(1);
      await expect(page.getByRole('combobox', { name: 'Legal entity' })).toBeVisible();
      // The latest periods only; the rest on request.
      await expect(page.getByTestId('period-row')).toHaveCount(6);
      await expect(page.getByTestId('show-earlier')).toBeVisible();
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
        await expectScreen(page, `${screen.name}-${theme}.png`);
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth,
        );
        expect(overflow).toBeLessThanOrEqual(0);
      });
    });
  }
}

test.describe('overtime says whether it was worked out', () => {
  test.describe('for HR', () => {
    test.use({ storageState: HR_STATE });
    test('a period nobody worked out says so beside the button, never "No overtime"', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      await page.goto(`/staff/attendance/overtime?period=${ids().previousId}`);
      const notYet = page.getByTestId('not-computed');
      await expect(notYet).toContainText('Overtime for this period has not been worked out yet');
      await expect(page.getByTestId('compute-overtime')).toBeVisible();
      await expect(page.getByText('No overtime in this period')).toHaveCount(0);
      await expectNoRawKeys(page, 'overtime not worked out (HR)');
    });
  });
  test.describe('for an employee', () => {
    test.use({ storageState: EMPLOYEE_STATE });
    test('a period nobody worked out says "not worked out yet", never "No overtime"', async ({
      page,
    }) => {
      test.setTimeout(120_000);
      await page.goto(`/staff/attendance/overtime?period=${ids().previousId}`);
      await expect(page.getByTestId('not-computed')).toContainText(
        'Overtime has not been worked out yet',
      );
      await expect(page.getByText('No overtime in this period')).toHaveCount(0);
      await expect(page.getByTestId('compute-overtime')).toHaveCount(0);
      await expectNoRawKeys(page, 'overtime not worked out (employee)');
    });
  });
});

test.describe('the periods list', () => {
  test.use({ storageState: HR_STATE });
  test('is filtered by legal entity (kept in the address), shows the latest first and the rest on request, by keyboard too', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.goto('/staff/attendance/periods?entity=all');
    await expect(page.getByTestId('cycle-card').first()).toBeVisible();
    await expect(page.getByTestId('cycle-card').nth(1)).toBeVisible();
    await expect(page.getByTestId('period-row')).toHaveCount(6);
    // Plain words for the reminders, never a bare list of numbers.
    await expect(page.getByTestId('cycle-card').first()).toContainText(
      /Reminders go out .* before it is due/,
    );
    const more = page.getByTestId('show-earlier');
    await more.focus();
    await page.keyboard.press('Enter');
    expect(await page.getByTestId('period-row').count()).toBeGreaterThan(6);
    await expect(more).toHaveAttribute('aria-expanded', 'true');
    // One entity at a time: the choice is in the address.
    await page.getByRole('combobox', { name: 'Legal entity' }).click();
    await page.getByRole('option').first().click();
    await expect(page).toHaveURL(/entity=[0-9a-f-]{36}/);
    await expect(page.getByTestId('cycle-card')).toHaveCount(1);
    await expect(page.getByTestId('period-row')).toHaveCount(6);
  });
});

test.describe('the top of the line', () => {
  test.use({ storageState: DIRECTOR_STATE });
  test('is told that HR confirms their attendance', async ({ page }) => {
    await page.goto('/staff/attendance/verification');
    await expect(page.getByText('Your own attendance is confirmed by HR.')).toBeVisible();
  });
});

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
