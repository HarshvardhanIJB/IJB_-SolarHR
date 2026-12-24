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
import { ADMIN_STATE, HR_STATE } from './env';
import { closeGoLiveDb } from './support';

/*
 * The backup screen and the go-live checklist, light and dark, at the project's width (1440 and 360):
 * the words of each asserted, WCAG 2.2 AA with no violations, no raw translation key on screen, no
 * horizontal scroll. The backup screen shows a good backup and a passed restore test (inserted by the
 * setup project) and says what is not set up; the checklist shows the five steps in order and the
 * totals to compare with the earlier records. These checks only read.
 */

test.afterAll(async () => {
  await closeGoLiveDb();
});

interface Screen {
  name: string;
  state: string;
  path: string;
  prepare: (page: Page) => Promise<void>;
}

/** Opens a screen; when it does not come up, says what the page showed (status, address, text, console). */
async function open(page: Page, path: string): Promise<void> {
  const errors = collectErrors(page);
  let status = 0;
  page.on('response', (r) => {
    if (r.url().endsWith(path)) status = r.status();
  });
  try {
    await page.goto(path);
  } catch (error) {
    const text = (await page.evaluate(() => document.body?.innerText ?? '').catch(() => '')).slice(
      0,
      600,
    );
    throw new Error(
      `${path} did not come up: status ${status}, now at ${page.url()}, page says "${text.replace(/\s+/g, ' ')}", console: ${errors.slice(0, 5).join(' | ')}`,
      { cause: error },
    );
  }
}

const screens: Screen[] = [
  {
    name: 'backup',
    state: ADMIN_STATE,
    path: '/staff/settings/backup',
    prepare: async (page) => {
      await expect(
        page.getByRole('heading', { name: 'Backup and restore test' }).first(),
      ).toBeVisible();
      const status = page.getByTestId('backup-status');
      await expect(status).toBeVisible();
      await expect(status.getByText('Last backup', { exact: true })).toBeVisible();
      await expect(status.getByText('Succeeded', { exact: true })).toBeVisible();
      await expect(status.getByText('3 hours ago').first()).toBeVisible();
      await expect(status.getByText('Size 5.0 MB')).toBeVisible();
      await expect(status.getByText('Last restore test', { exact: true })).toBeVisible();
      await expect(status.getByText('Passed', { exact: true })).toBeVisible();
      await expect(status.getByText('Database version matches the manifest')).toBeVisible();
      await expect(
        status.getByText('The audit trail is whole and still refuses edits'),
      ).toBeVisible();
      // A real site with no second bucket (and here no key) says what is not set up.
      await expect(status.getByText('Not set up').first()).toBeVisible();
      await expect(status.getByText(/No second bucket is set/)).toBeVisible();
      await expect(page.getByRole('heading', { name: 'How long backups are kept' })).toBeVisible();
      await expect(page.getByLabel('Daily backups')).toHaveValue('7');
      await expect(page.getByLabel('Weekly backups')).toHaveValue('4');
      await expect(page.getByLabel('Monthly backups')).toHaveValue('12');
      await expect(page.getByLabel('Backup time')).toHaveValue('02:00');
      await expect(page.getByLabel('Restore test time')).toHaveValue('03:00');
    },
  },
  {
    name: 'go-live',
    state: HR_STATE,
    path: '/staff/settings/go-live',
    prepare: async (page) => {
      await expect(page.getByRole('heading', { name: 'Go-live checklist' }).first()).toBeVisible();
      for (const [key, title] of [
        ['organisation', 'Organisation and positions'],
        ['people', 'People'],
        ['identifiers', 'Statutory identifiers'],
        ['leave', 'Leave balances'],
        ['pay', 'Pay'],
        ['logins', 'Logins for imported people'],
      ] as const) {
        await expect(
          page.getByTestId(`step-${key}`).getByRole('heading', { name: new RegExp(title) }),
        ).toBeVisible();
      }
      await expect(
        page.getByTestId('step-organisation').getByText('Open the organisation import'),
      ).toBeVisible();
      await expect(
        page
          .getByTestId('step-people')
          .getByText('Available once the step before it is committed.'),
      ).toBeVisible();
      await expect(page.getByTestId('step-pay').getByText('Not started')).toBeVisible();
      await expect(
        page.getByTestId('step-logins').getByRole('link', { name: 'Open access administration' }),
      ).toBeVisible();
      await expect(
        page.getByTestId('step-logins').getByText(/have a sign-in|has a sign-in/),
      ).toBeVisible();
      const totals = page.getByTestId('totals');
      await expect(
        totals.getByRole('heading', { name: 'Totals to compare with your records' }),
      ).toBeVisible();
      await expect(totals.getByRole('heading', { name: 'Headcount by department' })).toBeVisible();
      await expect(totals.getByText('People whose seat has no reporting line')).toBeVisible();
      await expect(totals.getByRole('heading', { name: 'Leave days by type' })).toBeVisible();
      await expect(totals.getByText('No opening balances have been brought in yet.')).toBeVisible();
      await expect(totals.getByRole('heading', { name: 'Total monthly gross' })).toBeVisible();
    },
  },
];

test.describe.configure({ mode: 'parallel' });

for (const theme of ['light', 'dark'] as const) {
  for (const screen of screens) {
    test.describe(`${screen.name} (${theme})`, () => {
      test.use({ storageState: screen.state });
      test('shows its words, has no accessibility violations, no raw key and no horizontal scroll', async ({
        page,
      }, info) => {
        test.setTimeout(120_000);
        await setTheme(page, theme);
        await open(page, screen.path);
        await screen.prepare(page);
        await settle(page);
        await page.addStyleTag({ content: 'nextjs-portal { display: none !important; }' });
        const name = `${screen.name} ${theme} ${info.project.name}`;
        await expectNoAxeViolations(page, name);
        const text = await page.evaluate(() => document.body.innerText);
        expect(
          text.match(/\b(backup|goLive|errors|home)\.[A-Za-z_]+(\.[A-Za-z_]+)*/g) ?? [],
          `${name}: raw keys`,
        ).toEqual([]);
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth,
        );
        expect(overflow, `${name}: horizontal scroll`).toBeLessThanOrEqual(0);
        // The picture: the screen's own region. The day the totals are as of is made the same length
        // every day, and the pay total (the demo company's pay, a figure that follows the pay set up) is masked.
        await expectScreen(page, `${screen.name}-${theme}.png`, {
          fixedText: [...DATE_TEXT, { pattern: /\b\d{4}-\d{2}-\d{2}\b/, to: '2026-03-28' }],
          mask: [page.getByTestId('pay-total')],
        });
      });
    });
  }
}

test.describe('no console errors', () => {
  test.use({ storageState: ADMIN_STATE });
  test('both screens load without errors', async ({ page }) => {
    test.setTimeout(120_000);
    const errors = collectErrors(page);
    for (const path of ['/staff/settings/backup', '/staff/settings/go-live']) {
      await page.goto(path);
      await settle(page);
    }
    expect(
      errors.filter(
        (e) =>
          !/favicon|Failed to load resource: the server responded with a status of 40[34]/.test(e),
      ),
    ).toEqual([]);
  });
});
