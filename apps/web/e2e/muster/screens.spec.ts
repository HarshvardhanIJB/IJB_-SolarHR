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
import { expectNoRawKeys } from '../statutory/helpers';
import type { Ids } from './db';
import { HR_STATE, IDS_FILE } from './env';

/*
 * The day-code screen, the late-arrival review, the muster and its layout screen at the project's
 * width (1440 and 360 px), light and dark: the words and controls are there, WCAG 2.2 AA has no
 * violations, no raw translation key shows, the page does not scroll sideways and nothing is logged
 * as an error. These checks only read.
 */

const ids = (): Ids => JSON.parse(readFileSync(IDS_FILE, 'utf8')) as Ids;

const screens: { name: string; path: string; ready: (page: Page) => Promise<void> }[] = [
  {
    name: 'day codes',
    path: '/staff/attendance/codes',
    ready: async (page) => {
      await expect(page.getByTestId('code-row-present')).toBeVisible();
      await expect(page.getByLabel('Code for Present')).toHaveValue('P');
      await expect(page.getByTestId('code-row-leave:CL')).toBeVisible();
      await expect(page.getByTestId('save-codes')).toBeEnabled();
    },
  },
  {
    name: 'late arrivals',
    path: '/staff/attendance/late',
    ready: async (page) => {
      await page.getByRole('button', { name: 'Previous month' }).click();
      const person = page.getByTestId('late-person').filter({ hasText: ids().personName });
      await expect(person.getByTestId('late-arrival')).toHaveCount(5);
      await expect(person.getByTestId('late-deduction')).toHaveCount(1);
      await expect(person.getByTestId('confirm-deduction')).toBeVisible();
    },
  },
  {
    name: 'muster',
    path: '/staff/compliance/muster',
    ready: async (page) => {
      await expect(page.getByRole('link', { name: 'Change the layout' })).toBeVisible();
    },
  },
  {
    name: 'muster layout',
    path: '/staff/compliance/muster/design',
    ready: async (page) => {
      await expect(page.getByTestId('muster-column').first()).toBeVisible();
      await expect(page.getByTestId('preview-layout')).toBeEnabled();
    },
  },
];

test.use({ storageState: HR_STATE });

for (const theme of ['light', 'dark'] as const) {
  for (const screen of screens) {
    test(`${screen.name} (${theme}) reads, fits and passes axe`, async ({ page }, info) => {
      test.setTimeout(150_000);
      const errors = collectErrors(page);
      await setTheme(page, theme);
      await page.goto(screen.path);
      await screen.ready(page);
      await settle(page);
      await page.addStyleTag({ content: 'nextjs-portal { display: none !important; }' });
      const name = `${screen.name} ${theme} ${info.project.name}`;
      await expectNoAxeViolations(page, name);
      await expectNoRawKeys(page, name);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
      expect(errors, name).toEqual([]);
    });
  }
}
