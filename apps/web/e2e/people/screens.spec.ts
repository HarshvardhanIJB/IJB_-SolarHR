import type { Locator } from '@playwright/test';
import {
  collectErrors,
  expect,
  expectNoAxeViolations,
  setTheme,
  settle,
  test,
  type Page,
} from '../auth/fixtures';
import { closePeopleDb, personIdBySeat } from './db';
import { EMPLOYEE_STATE, MANAGER_STATE } from './env';
import { expectPickedDate, expectScreen } from '../shared/screen';

/*
 * Every employee-records screen in light and dark, at the project's width (1440 and 360): WCAG 2.2
 * AA with no violations (including hover, selected and open states of this package's own
 * components) and a visual baseline. The data is the invented demo seed, restored by the setup
 * project before each run; these checks only read it.
 */

test.afterAll(async () => {
  await closePeopleDb();
});

interface Screen {
  name: string;
  /** The picture shows a date picker with a chosen day. */
  picker?: boolean;
  /** Seat of the person whose record the screen shows, if any. */
  seat?: string;
  path: (id: string) => string;
  prepare: (page: Page) => Promise<void>;
  mask?: (page: Page) => Locator[];
}

/** The visible match: tables and phone cards both render the text, only one is shown. */
const shown = (page: Page, text: string) =>
  page.getByText(text, { exact: true }).locator('visible=true').first();

const tab = async (page: Page, name: string) => {
  await page.getByRole('tab', { name, exact: true }).click();
  await expect(page.getByRole('tab', { name, exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
};

const record = (heading: string) => async (page: Page) => {
  await expect(page.getByRole('heading', { name: heading, exact: true }).first()).toBeVisible();
};

const screens: Screen[] = [
  {
    name: 'directory',
    path: () => '/staff/people',
    prepare: async (page) => {
      await expect(shown(page, 'Sameer Demo-Patil')).toBeVisible();
    },
  },
  {
    name: 'directory-cards',
    path: () => '/staff/people',
    prepare: async (page) => {
      await page.getByRole('radio', { name: 'Cards' }).click();
      await expect(page.getByRole('button', { name: /Sameer Demo-Patil/ })).toBeVisible();
    },
  },
  {
    name: 'directory-incomplete',
    path: () => '/staff/people',
    prepare: async (page) => {
      await page.getByRole('tab', { name: 'Incomplete records' }).click();
      await expect(shown(page, 'Tarun Demo-Joshi')).toBeVisible();
      await expect(page.getByText('Ananya Demo-Sen')).toHaveCount(0);
      await expect(page.getByText('Kavita Demo-Rao')).toHaveCount(0);
    },
  },
  {
    name: 'directory-inspector',
    path: () => '/staff/people',
    prepare: async (page) => {
      await shown(page, 'Sameer Demo-Patil').click();
      await page.mouse.move(0, 0);
      await expect(page.getByRole('link', { name: 'Open record' })).toBeVisible();
    },
  },
  {
    name: 'record-profile',
    seat: 'POS-0005',
    path: (id) => `/staff/people/${id}`,
    prepare: record('Sameer Demo-Patil'),
  },
  {
    name: 'record-edit-personal',
    picker: true,
    seat: 'POS-0005',
    path: (id) => `/staff/people/${id}`,
    prepare: async (page) => {
      await page.getByRole('button', { name: /Edit.*Personal and contact/ }).click();
      await expect(page.getByRole('dialog').getByLabel('Preferred name')).toBeVisible();
    },
  },
  {
    name: 'record-edit-personal-select-open',
    picker: true,
    seat: 'POS-0005',
    path: (id) => `/staff/people/${id}`,
    prepare: async (page) => {
      await page.getByRole('button', { name: /Edit.*Personal and contact/ }).click();
      await page.getByRole('dialog').getByRole('combobox', { name: 'Gender' }).click();
      await expect(page.getByRole('option', { name: 'Female' })).toBeVisible();
    },
  },
  {
    name: 'record-edit-nominees',
    picker: true,
    seat: 'POS-0002',
    path: (id) => `/staff/people/${id}`,
    prepare: async (page) => {
      await page.getByRole('button', { name: /Edit.*Provident fund/ }).click();
      await expect(page.getByRole('dialog').getByText('The shares add up to 100 %.')).toBeVisible();
    },
  },
  {
    name: 'record-job',
    seat: 'POS-0004',
    path: (id) => `/staff/people/${id}`,
    prepare: async (page) => {
      await tab(page, 'Job');
      await expect(page.getByText('Career timeline')).toBeVisible();
      await expect(page.getByText(/Joined as Head of Engineering/)).toBeVisible();
    },
  },
  {
    name: 'record-identifiers',
    seat: 'POS-0009',
    path: (id) => `/staff/people/${id}`,
    prepare: async (page) => {
      await tab(page, 'Identifiers');
      await expect(page.getByTestId('masked-pan')).toBeVisible();
    },
  },
  {
    name: 'record-reveal',
    seat: 'POS-0009',
    path: (id) => `/staff/people/${id}`,
    prepare: async (page) => {
      await tab(page, 'Identifiers');
      await page.getByRole('button', { name: /Reveal.*PAN/ }).click();
      await expect(page.getByRole('dialog').getByLabel('Reason')).toBeVisible();
    },
  },
  {
    name: 'record-bank-change',
    picker: true,
    seat: 'POS-0009',
    path: (id) => `/staff/people/${id}`,
    prepare: async (page) => {
      await tab(page, 'Identifiers');
      await page.getByRole('button', { name: 'Change' }).last().click();
      await expect(page.getByRole('dialog').getByLabel('IFSC')).toBeVisible();
    },
    mask: (page) => [page.getByRole('dialog').getByLabel('Effective from')],
  },
  {
    name: 'record-documents',
    seat: 'POS-0005',
    path: (id) => `/staff/people/${id}`,
    prepare: async (page) => {
      await tab(page, 'Documents');
      await expect(page.getByText('No documents yet')).toBeVisible();
    },
  },
  {
    name: 'record-upload',
    seat: 'POS-0005',
    path: (id) => `/staff/people/${id}`,
    prepare: async (page) => {
      await tab(page, 'Documents');
      await page.getByRole('button', { name: 'Upload document' }).first().click();
      await expect(
        page.getByRole('dialog').getByText('Drop a file here or choose one'),
      ).toBeVisible();
    },
  },
  {
    name: 'record-activity',
    seat: 'POS-0012', // nothing in the browser tests touches her: audit rows are append-only and accumulate,
    path: (id) => `/staff/people/${id}`,
    prepare: async (page) => {
      await tab(page, 'Activity');
      await expect(
        page.getByText('Every change, reveal and approval step on this record.'),
      ).toBeVisible();
    },
  },
  {
    name: 'import-hub',
    path: () => '/staff/people/import',
    prepare: async (page) => {
      await expect(page.getByRole('heading', { name: 'Employee master data' })).toBeVisible();
    },
  },
  {
    name: 'import-employees',
    path: () => '/staff/people/import/employees',
    prepare: async (page) => {
      await expect(page.getByRole('heading', { name: 'Upload the filled workbook' })).toBeVisible();
    },
  },
  {
    name: 'import-statutory',
    path: () => '/staff/people/import/statutory',
    prepare: async (page) => {
      await expect(page.getByRole('heading', { name: 'Upload the filled workbook' })).toBeVisible();
    },
  },
];

test.describe.configure({ mode: 'parallel' });

for (const theme of ['light', 'dark'] as const) {
  for (const screen of screens) {
    test(`${screen.name} (${theme})`, async ({ page }, info) => {
      test.setTimeout(120_000);
      const id = screen.seat ? await personIdBySeat(screen.seat) : '';
      await setTheme(page, theme);
      await page.goto(screen.path(id));
      await screen.prepare(page);
      await settle(page);
      await expectNoAxeViolations(page, `${screen.name} ${theme} ${info.project.name}`);
      if (screen.picker) await expectPickedDate(page);
      await expectScreen(page, `${screen.name}-${theme}.png`, {
        mask: screen.mask?.(page) ?? [],
      });
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
    });
  }
}

/** Hover and selected states of this package's own components, in both themes. */
for (const theme of ['light', 'dark'] as const) {
  test(`states: row hover, selected row and open overlays (${theme})`, async ({ page }, info) => {
    test.setTimeout(120_000);
    await setTheme(page, theme);
    await page.goto('/staff/people');
    const row = shown(page, 'Sameer Demo-Patil');
    await expect(row).toBeVisible();
    await row.hover();
    await settle(page);
    await expectNoAxeViolations(page, `row hover ${theme} ${info.project.name}`);
    await row.click();
    await expect(page.getByRole('link', { name: 'Open record' })).toBeVisible();
    await settle(page);
    await expectNoAxeViolations(page, `row selected ${theme} ${info.project.name}`);
    await page.getByRole('link', { name: 'Open record' }).hover();
    await expectNoAxeViolations(page, `inspector action hover ${theme} ${info.project.name}`);
  });
}

test.describe('manager and employee views', () => {
  test.describe('a manager sees the reduced record', () => {
    test.use({ storageState: MANAGER_STATE });
    for (const theme of ['light', 'dark'] as const) {
      test(`reduced record (${theme})`, async ({ page }, info) => {
        test.setTimeout(120_000);
        const id = await personIdBySeat('POS-0005');
        await setTheme(page, theme);
        await page.goto(`/staff/people/${id}`);
        await expect(page.getByText('Reduced view').first()).toBeVisible();
        await expect(page.getByRole('tab', { name: 'Identifiers' })).toHaveCount(0);
        await expect(page.getByRole('tab', { name: 'Documents' })).toHaveCount(0);
        await settle(page);
        await expectNoAxeViolations(page, `reduced ${theme} ${info.project.name}`);
        await expectScreen(page, `reduced-record-${theme}.png`);
      });
    }
  });

  test.describe('an employee reads their own record', () => {
    test.use({ storageState: EMPLOYEE_STATE });
    for (const theme of ['light', 'dark'] as const) {
      test(`own record (${theme})`, async ({ page }, info) => {
        test.setTimeout(120_000);
        await setTheme(page, theme);
        await page.goto('/staff/me');
        await expect(
          page.getByRole('heading', { name: 'Sameer Demo-Patil', exact: true }).first(),
        ).toBeVisible();
        // Read-only: no edit buttons.
        await expect(page.getByRole('button', { name: /^Edit/ })).toHaveCount(0);
        await settle(page);
        await expectNoAxeViolations(page, `own ${theme} ${info.project.name}`);
        await expectScreen(page, `own-record-${theme}.png`);
      });
    }
  });
});

test('the main screens log no console errors', async ({ page }) => {
  test.setTimeout(180_000);
  const errors = collectErrors(page);
  for (const [seat, tabName] of [
    ['', ''],
    ['POS-0005', 'Profile'],
    ['POS-0009', 'Identifiers'],
    ['POS-0004', 'Job'],
  ] as const) {
    await page.goto(seat ? `/staff/people/${await personIdBySeat(seat)}` : '/staff/people');
    if (tabName && tabName !== 'Profile') await tab(page, tabName);
    await settle(page);
  }
  expect(errors).toEqual([]);
});
