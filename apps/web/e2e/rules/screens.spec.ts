import type { Locator } from '@playwright/test';
import { expect, expectNoAxeViolations, setTheme, settle, test, type Page } from '../auth/fixtures';
import { closeRulesDb, fixtures } from './db';
import { expectPickedDate, expectScreen } from '../shared/screen';

/*
 * Every rules screen in light and dark, at the project's width (1440 and 360): WCAG 2.2 AA with no
 * violations, and a visual baseline. The data is the statutory seed (invented drafts on top),
 * restored by the setup project before each run.
 */

test.afterAll(async () => {
  await closeRulesDb();
});

interface Screen {
  name: string;
  /** The picture shows a date picker with a chosen day. */
  picker?: boolean;
  path: () => string;
  prepare: (page: Page) => Promise<void>;
  /** Parts that change from day to day (today's date) are masked in the baseline. */
  mask?: (page: Page) => Locator[];
}

const MH = 'asOf=2026-11-19&state=MH';

const screens: Screen[] = [
  {
    name: 'packs',
    picker: true,
    path: () => `/staff/settings/rules?${MH}`,
    prepare: async (page) => {
      await expect(
        page.getByText('Professional tax').locator('visible=true').first(),
      ).toBeVisible();
      // WP-39's pack, said in words (a picture may differ by a row and still pass its threshold).
      await expect(
        page.getByText('Payments made after leaving').locator('visible=true').first(),
      ).toBeVisible();
      // WP-42's pack (the travel seed's `ensureTravelPacks`), the row it added to the picture.
      await expect(
        page
          .getByText('Travel entitlements by grade and city class')
          .locator('visible=true')
          .first(),
      ).toBeVisible();
    },
  },
  {
    name: 'pack-values',
    picker: true,
    path: () => `/staff/settings/rules/professional_tax?asOf=2026-06-15&state=MH`,
    prepare: async (page) => {
      await expect(
        page
          .getByRole('heading', { name: 'Slab table: general'.replace('Slab table: ', '') })
          .first(),
      ).toBeVisible();
      await expect(page.getByText('Maharashtra').first()).toBeVisible();
    },
  },
  {
    name: 'pack-formula-test',
    picker: true,
    path: () => `/staff/settings/rules/professional_tax?asOf=2026-06-15&state=MH`,
    prepare: async (page) => {
      await page.getByRole('button', { name: 'Try it' }).first().click();
      const panel = page.getByRole('dialog');
      await panel.getByLabel('basis_amount (rupees)').fill('30000');
      await panel.getByLabel('is_woman (yes or no)').click();
      await page.getByRole('option', { name: 'No', exact: true }).click();
      await panel.getByLabel('exempt (yes or no)').click();
      await page.getByRole('option', { name: 'No', exact: true }).click();
      await panel.getByRole('button', { name: 'Run' }).click();
      await expect(panel.getByTestId('formula-result')).toHaveText('₹200.00');
    },
  },
  {
    name: 'pack-versions',
    path: () => `/staff/settings/rules/professional_tax?asOf=2026-06-15&state=MH`,
    prepare: async (page) => {
      await page.getByRole('tab', { name: /Versions/ }).click();
      await expect(page.getByRole('table', { name: 'Versions' })).toBeVisible();
    },
  },
  {
    name: 'pack-changes',
    path: () => `/staff/settings/rules/professional_tax?asOf=2026-06-15&state=MH`,
    prepare: async (page) => {
      await page.getByRole('tab', { name: 'Log' }).click();
      await expect(page.getByText('First version in this place').first()).toBeVisible();
      // The entry's date is the day the seed was loaded: pin it so the baseline does not move.
      await page.evaluate(() => {
        for (const el of document.querySelectorAll('ol[aria-label="Change log"] p')) {
          el.innerHTML = el.innerHTML.replace(/\d{1,2} \w{3} \d{4}/g, '1 Jan 2026');
        }
      });
    },
    mask: (page) => [page.getByRole('region').locator('p .num').first()],
  },
  {
    name: 'pack-regime',
    picker: true,
    path: () => `/staff/settings/rules/wages_definition?asOf=2026-06-15&state=MH`,
    prepare: async (page) => {
      await page.getByRole('tab', { name: 'Regime' }).click();
      await expect(page.getByText('New Code').first()).toBeVisible();
    },
  },
  {
    name: 'version-seeded',
    path: () => `/staff/settings/rules/versions/${fixtures().seeded['lwf.IN-MH.2025-04-01']}`,
    prepare: async (page) => {
      await expect(
        page.getByRole('heading', { name: /Labour welfare fund/i }).first(),
      ).toBeVisible();
      await page.getByRole('tab', { name: 'Values' }).click();
      await expect(page.getByText('Not verified').first()).toBeVisible();
    },
  },
  {
    name: 'version-review',
    path: () => `/staff/settings/rules/versions/${fixtures().draft}`,
    prepare: async (page) => {
      await expect(page.getByText('What approving this does')).toBeVisible();
      await expect(page.getByTestId('before-employee_rate')).toBeVisible();
    },
  },
  {
    name: 'version-approval',
    path: () => `/staff/settings/rules/versions/${fixtures().pending}`,
    prepare: async (page) => {
      await expect(page.getByTestId('before-minimum_rate')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Approve', exact: true })).toBeVisible();
      // Every earlier run left another approver with the HR role in this database: pin the list.
      await page.evaluate(() => {
        for (const el of document.querySelectorAll('[role=tabpanel] *')) {
          if (el.children.length === 0 && /Demo-(Reviewer|Admin)/.test(el.textContent ?? ''))
            el.textContent = 'Kavita Demo-Rao, Ravi Demo-Reviewer';
        }
      });
    },
  },
  {
    name: 'version-edit',
    picker: true,
    path: () => `/staff/settings/rules/versions/${fixtures().draft}/edit`,
    prepare: async (page) => {
      await expect(page.getByRole('heading', { name: 'What will change' })).toBeVisible();
      await expect(
        page
          .getByLabel('Employee contribution rate')
          .or(page.getByRole('heading', { name: /rate/i }).first()),
      ).toBeVisible();
    },
  },
  {
    name: 'changes',
    path: () => '/staff/settings/rules/changes',
    prepare: async (page) => {
      await expect(
        page.getByText('Waiting for approval').locator('visible=true').first(),
      ).toBeVisible();
    },
    mask: (page) => [page.locator('td:last-child .num'), page.locator('[data-testid]').first()],
  },
  {
    name: 'signoff',
    path: () => `/staff/settings/rules/versions/${fixtures().seeded['esi.IN.2026-05-08']}/signoff`,
    prepare: async (page) => {
      await expect(
        page
          .getByRole('heading', { name: 'What to confirm' })
          .or(page.getByText('What to confirm'))
          .first(),
      ).toBeVisible();
    },
  },
  {
    name: 'upload',
    path: () => `/staff/settings/rules/professional_tax/upload?${MH}`,
    prepare: async (page) => {
      await expect(page.getByRole('heading', { name: 'Which table, and from when' })).toBeVisible();
    },
  },
  {
    name: 'import-file',
    path: () => '/staff/settings/rules/import',
    prepare: async (page) => {
      await expect(page.getByText('Drop a pack file here')).toBeVisible();
    },
  },
];

test.describe.configure({ mode: 'parallel' });

for (const theme of ['light', 'dark'] as const) {
  for (const screen of screens) {
    test(`${screen.name} (${theme})`, async ({ page }, info) => {
      test.setTimeout(120_000);
      await setTheme(page, theme);
      await page.goto(screen.path());
      await screen.prepare(page);
      await settle(page);
      // Hover colours of the design system's primary button and soft badges are not part of this check.
      await page.mouse.move(0, 0);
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
