import {
  collectErrors,
  expect,
  expectNoAxeViolations,
  setTheme,
  settle,
  test,
  type Page,
} from '../auth/fixtures';
import { closeCompDb, personIdBySeat, query } from './db';
import { expectPickedDate, expectScreen } from '../shared/screen';

/*
 * Every compensation screen in light and dark, at the project's width (1440 and 360): WCAG 2.2 AA
 * with no violations and a visual baseline. The data is the invented demo seed (restored by the
 * setup project before each run) and one invented draft that breaks the wage rule; these checks
 * only read it. The browser clock is fixed so dates on screen do not depend on the day.
 */

test.afterAll(async () => {
  await closeCompDb();
});

const FIXED_TIME = new Date('2026-11-20T10:00:00+05:30');

interface Screen {
  name: string;
  /** The picture shows a date picker with a chosen day. */
  picker?: boolean;
  path: () => Promise<string>;
  prepare: (page: Page) => Promise<void>;
}

/** The visible match: tables and phone cards both render the text, only one is shown. */
const shown = (page: Page, text: string) =>
  page.getByText(text, { exact: true }).locator('visible=true').first();

const heading = (name: string) => async (page: Page) => {
  await expect(page.getByRole('heading', { name, exact: true }).first()).toBeVisible();
};

const structureId = async (code: string) =>
  (await query<{ id: string }>(`select id from salary_structures where code = $1`, [code]))[0]!.id;
const versionId = async (code: string, versionNo: number) =>
  (
    await query<{ id: string }>(
      `select v.id from salary_structure_versions v join salary_structures s on s.id = v.structure_id
        where s.code = $1 and v.version_no = $2`,
      [code, versionNo],
    )
  )[0]!.id;

const screens: Screen[] = [
  {
    name: 'structures',
    path: async () => '/staff/compensation/structures',
    prepare: async (page) => {
      await expect(shown(page, 'Staff standard')).toBeVisible();
    },
  },
  {
    name: 'structure-detail',
    picker: true,
    path: async () => `/staff/compensation/structures/${await structureId('STD')}`,
    prepare: heading('Staff standard'),
  },
  {
    name: 'designer-approved',
    picker: true,
    path: async () =>
      `/staff/compensation/structures/${await structureId('STD')}/versions/${await versionId('STD', 1)}`,
    prepare: async (page) => {
      await expect(page.getByTestId('breakdown')).toBeVisible();
      await expect(page.getByTestId('validation-report')).toContainText('Valid');
    },
  },
  {
    name: 'designer-invalid',
    picker: true,
    path: async () =>
      `/staff/compensation/structures/${await structureId('HEAVY')}/versions/${await versionId('HEAVY', 1)}`,
    prepare: async (page) => {
      await expect(page.getByTestId('report-findings')).toBeVisible();
      await expect(page.getByTestId('breakdown')).toBeVisible();
    },
  },
  {
    name: 'components',
    path: async () => '/staff/compensation/components',
    prepare: async (page) => {
      await expect(shown(page, 'House rent allowance')).toBeVisible();
    },
  },
  {
    name: 'component-sheet',
    path: async () => '/staff/compensation/components',
    prepare: async (page) => {
      await shown(page, 'House rent allowance').click();
      await expect(
        page.getByRole('dialog').getByRole('textbox', { name: 'Formula', exact: true }),
      ).toBeVisible();
    },
  },
  {
    name: 'policy',
    picker: true,
    path: async () => '/staff/compensation/policy',
    prepare: async (page) => {
      await expect(shown(page, 'L4')).toBeVisible();
    },
  },
  {
    name: 'assignments',
    path: async () => '/staff/compensation/assignments',
    prepare: async (page) => {
      await expect(shown(page, 'Sameer Demo-Patil')).toBeVisible();
    },
  },
  {
    name: 'assignment-inspector',
    path: async () => '/staff/compensation/assignments',
    prepare: async (page) => {
      await shown(page, 'Sameer Demo-Patil').click();
      await expect(page.getByTestId('pay-amount')).toHaveText('••••••');
      await page.mouse.move(0, 0);
    },
  },
  {
    name: 'pay-tab',
    path: async () => `/staff/people/${await personIdBySeat('POS-0005')}`,
    prepare: async (page) => {
      await page.getByRole('tab', { name: 'Pay', exact: true }).click();
      await expect(page.getByTestId('pay-amount')).toHaveText('••••••');
      await expect(page.getByTestId('band-place').first()).toBeVisible();
    },
  },
  {
    name: 'pay-propose',
    picker: true,
    path: async () => `/staff/people/${await personIdBySeat('POS-0012')}`,
    prepare: async (page) => {
      await page.getByRole('tab', { name: 'Pay', exact: true }).click();
      await page.getByRole('button', { name: 'Assign pay' }).click();
      await expect(page.getByRole('dialog').getByLabel('Annual pay')).toBeVisible();
    },
  },
  {
    name: 'exceptions',
    path: async () => '/staff/compensation/exceptions',
    prepare: heading('Allowance exceptions'),
  },
  {
    name: 'exception-request',
    picker: true,
    path: async () => '/staff/compensation/exceptions',
    prepare: async (page) => {
      await page.getByRole('button', { name: 'Request exception' }).click();
      await expect(page.getByRole('dialog').getByLabel('Reason')).toBeVisible();
    },
  },
];

test.describe.configure({ mode: 'parallel' });

for (const theme of ['light', 'dark'] as const) {
  for (const screen of screens) {
    test(`${screen.name} (${theme})`, async ({ page }, info) => {
      test.setTimeout(120_000);
      await page.clock.setFixedTime(FIXED_TIME);
      await setTheme(page, theme);
      await page.goto(await screen.path());
      await screen.prepare(page);
      await settle(page);
      await expectNoAxeViolations(page, `${screen.name} ${theme} ${info.project.name}`);
      if (screen.picker) await expectPickedDate(page);
      // The organisation's date comes from the server and moves every day: the date fields and the
      // sentence naming the month are masked so the baselines do not depend on the day.
      await expectScreen(page, `${screen.name}-${theme}.png`, {
        mask: [
          page.locator(
            'main button[aria-haspopup="dialog"], [role="dialog"] button[aria-haspopup="dialog"]',
          ),
          page.getByText(/^Month \d{4}-\d{2}-\d{2} to /),
        ],
      });
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
    });
  }
}

test('the compensation screens log no console errors', async ({ page }) => {
  test.setTimeout(180_000);
  await page.clock.setFixedTime(FIXED_TIME);
  const errors = collectErrors(page);
  for (const screen of screens.slice(0, 9)) {
    await page.goto(await screen.path());
    await screen.prepare(page);
    await settle(page);
  }
  expect(errors).toEqual([]);
});
