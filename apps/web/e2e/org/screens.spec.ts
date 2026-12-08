import type { Locator } from '@playwright/test';
import { expect, expectNoAxeViolations, setTheme, settle, test, type Page } from '../auth/fixtures';
import { closeOrgDb, positionIdByCode } from './db';
import { expectPickedDate, expectScreen } from '../shared/screen';

/*
 * Every organisation screen (except the import steps, see import-screens.spec.ts) in light and
 * dark, at the project's width (1440 and 360): WCAG 2.2 AA with no violations, and a visual
 * baseline. The data is the invented demo seed, restored by the setup project before each run.
 */

test.afterAll(async () => {
  await closeOrgDb();
});

interface Screen {
  name: string;
  /** The picture shows a date picker with a chosen day. */
  picker?: boolean;
  path: (ids: { four: string }) => string;
  /** Ready condition and any interaction before the check. */
  prepare: (page: Page) => Promise<void>;
  /** Parts that change from day to day (today's date) are masked in the baseline. */
  mask?: (page: Page) => Locator[];
}

/** The visible match: tables and phone cards both render the text, only one is shown. */
const shown = (page: Page, text: string) =>
  page.getByText(text, { exact: true }).locator('visible=true').first();

const screens: Screen[] = [
  {
    name: 'positions',
    path: () => '/staff/organisation',
    prepare: async (page) => {
      await expect(shown(page, 'Chief Executive Officer')).toBeVisible();
    },
  },
  {
    name: 'positions-vacant',
    path: () => '/staff/organisation',
    prepare: async (page) => {
      await page.getByRole('tab', { name: 'Vacant', exact: true }).click();
      await expect(shown(page, 'Design Engineer')).toBeVisible();
    },
  },
  {
    name: 'positions-inspector',
    path: () => '/staff/organisation',
    prepare: async (page) => {
      await shown(page, 'Head of Engineering').click();
      await page.mouse.move(0, 0);
      await expect(page.getByRole('link', { name: 'Open position' })).toBeVisible();
    },
  },
  {
    name: 'position-new',
    picker: true,
    path: () => '/staff/organisation',
    prepare: async (page) => {
      await page.getByRole('button', { name: 'New position' }).click();
      await expect(
        page.getByRole('dialog').getByRole('heading', { name: 'New position' }),
      ).toBeVisible();
    },
    mask: (page) => [page.getByRole('dialog').getByLabel('Effective from')],
  },
  {
    name: 'position-overview',
    path: ({ four }) => `/staff/organisation/positions/${four}`,
    prepare: async (page) => {
      await expect(page.getByRole('heading', { name: 'Head of Engineering' })).toBeVisible();
      await expect(page.getByText('Farhan Demo-Sheikh')).toBeVisible();
    },
  },
  {
    name: 'position-job',
    path: ({ four }) => `/staff/organisation/positions/${four}`,
    prepare: async (page) => {
      await page.getByRole('tab', { name: 'Job description' }).click();
      await expect(page.getByText('Own the design standards and review process')).toBeVisible();
    },
  },
  {
    name: 'position-history',
    path: ({ four }) => `/staff/organisation/positions/${four}`,
    prepare: async (page) => {
      await page.getByRole('tab', { name: 'History' }).click();
      await expect(page.getByText('Versions of the position')).toBeVisible();
    },
  },
  {
    name: 'departments',
    path: () => '/staff/organisation/departments',
    prepare: async (page) => {
      await expect(shown(page, 'Engineering & Design')).toBeVisible();
    },
  },
  {
    name: 'department-new',
    path: () => '/staff/organisation/departments',
    prepare: async (page) => {
      await page.getByRole('button', { name: 'New department' }).click();
      await expect(page.getByRole('dialog').getByLabel('Name')).toBeVisible();
    },
  },
  {
    name: 'departments-import',
    path: () => '/staff/organisation/departments/import',
    prepare: async (page) => {
      await expect(page.getByRole('heading', { name: 'Upload the filled workbook' })).toBeVisible();
    },
  },
  {
    name: 'changes',
    path: () => '/staff/organisation/changes',
    prepare: async (page) => {
      await expect(page.getByRole('heading', { name: 'Nothing is waiting' })).toBeVisible();
    },
  },
  {
    name: 'grades',
    path: () => '/staff/settings/grades',
    prepare: async (page) => {
      await expect(shown(page, 'C-Suite')).toBeVisible();
    },
  },
  {
    name: 'grade-edit',
    path: () => '/staff/settings/grades',
    prepare: async (page) => {
      await shown(page, 'L3').click();
      await expect(
        page.getByRole('dialog').getByRole('heading', { name: 'Edit grade' }),
      ).toBeVisible();
    },
  },
  {
    name: 'designations',
    path: () => '/staff/settings/designations',
    prepare: async (page) => {
      await expect(shown(page, 'Chief Executive Officer')).toBeVisible();
    },
  },
  {
    name: 'cost-centres',
    path: () => '/staff/settings/cost-centres',
    prepare: async (page) => {
      await expect(shown(page, 'CC-200')).toBeVisible();
    },
  },
];

test.describe.configure({ mode: 'parallel' });

for (const theme of ['light', 'dark'] as const) {
  for (const screen of screens) {
    test(`${screen.name} (${theme})`, async ({ page }, info) => {
      test.setTimeout(120_000);
      const four = await positionIdByCode('POS-0004');
      await setTheme(page, theme);
      await page.goto(screen.path({ four }));
      await screen.prepare(page);
      await settle(page);
      await expectNoAxeViolations(page, `${screen.name} ${theme} ${info.project.name}`);
      if (screen.picker) await expectPickedDate(page);
      await expectScreen(page, `${screen.name}-${theme}.png`, {
        mask: screen.mask?.(page) ?? [],
      });
      // No sideways scrolling at any width.
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
    });
  }
}
