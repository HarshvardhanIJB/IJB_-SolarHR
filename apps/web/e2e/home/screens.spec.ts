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
import { EMPLOYEE_STATE, HR_STATE, MANAGER_STATE, PEOPLE } from './env';
import { closeHomeDb } from './support';
import { expectScreen } from '../shared/screen';

/*
 * Every screen of the package in light and dark, at the project's width (1440 and 360): WCAG 2.2 AA
 * with no violations, a visual baseline, no horizontal scroll, and no raw key on the page (no
 * translation key, role key or approval entity type). The data is this package's own invented people
 * and work made by the setup project; the server's attendance and leave clocks are fixed on
 * Friday 6 November 2026, so nothing here depends on the day the tests run. These checks only read.
 */

test.afterAll(async () => {
  await closeHomeDb();
});

interface Screen {
  name: string;
  state: string;
  path: string;
  prepare: (page: Page) => Promise<void>;
  /** Values that other packages' leftovers change (seat counts): masked, only the numbers. */
  mask?: (page: Page) => Locator[];
}

/**
 * The policies card fetches the person's own list after the page: a picture taken before it answers
 * would hold the placeholder, so the list (or "No policies to show.") is waited for.
 */
async function expectPoliciesLoaded(page: Page) {
  const card = page.getByTestId('company-policies-card');
  await expect(
    card.getByTestId('company-policies').or(card.getByText('No policies to show.')),
  ).toBeVisible();
}

/**
 * The company page lists openings and joiners that other packages' tests leave behind in the shared
 * database, so their lists are taken out of the picture (their rows are checked in the database tests);
 * the numbers of seats are masked.
 */
async function hideOthersData(page: Page) {
  await page.addStyleTag({ content: '[data-volatile="list"] { display: none !important; }' });
}

/**
 * The home also lists work other packages' tests leave behind in the shared database (new joiner files
 * for HR, tasks of other joiners): not this package's data, so those rows are taken out of the picture
 * and the total beside the heading, which counts them, is masked. The rows that are this package's
 * (approvals, what was sent back, the employee's own tasks) stay.
 */
async function hideOthersNeeds(page: Page) {
  const others = [
    'onboarding',
    'payroll_stage',
    'filings_due',
    'acknowledgement',
    'joining_task',
    'verification',
    'probation',
    'expense_verify',
    'expense_pay',
    'timesheet_due',
  ];
  const hidden = others.map((kind) => `li:has(> [data-testid="need-${kind}"])`);
  const shown = `li:not(${hidden.join(', ')})`;
  await page.addStyleTag({
    content:
      // The whole list item goes (its divider line is part of the page height), not only the link inside it.
      // The list draws its dividers under every item but the last: when the last one is hidden, the last
      // one left would keep a line. So the dividers are drawn above every shown item that has another
      // shown item before it instead, whatever the order of the rows.
      `${hidden.join(', ')} { display: none !important; }
       section[aria-labelledby="home-needs"] li { border-bottom-width: 0 !important; }
       section[aria-labelledby="home-needs"] ${shown} ~ ${shown} { border-top-width: 1px !important; }`,
  });
}

const screens: Screen[] = [
  {
    name: 'home-employee',
    state: EMPLOYEE_STATE,
    path: '/staff',
    prepare: async (page) => {
      await expect(page.getByTestId('home-punch-state')).toBeVisible();
      await expect(page.getByTestId('home-leave-balances')).toBeVisible();
      await expect(page.getByTestId('home-requests')).toContainText('Leave');
      await expect(page.getByTestId('need-joining_task').first()).toBeVisible();
    },
  },
  {
    name: 'home-manager',
    state: MANAGER_STATE,
    path: '/staff',
    prepare: async (page) => {
      await expect(page.getByTestId('need-approvals').first()).toBeVisible();
      await hideOthersNeeds(page);
    },
    mask: (page) => [page.getByTestId('needs-total')],
  },
  {
    name: 'home-hr',
    state: HR_STATE,
    path: '/staff',
    prepare: async (page) => {
      await expect(page.getByTestId('need-approvals').first()).toBeVisible();
      await hideOthersNeeds(page);
    },
    mask: (page) => [
      page.locator('[data-volatile="number"] .text-title-1'),
      page.getByTestId('needs-total'),
    ],
  },
  {
    name: 'team',
    state: MANAGER_STATE,
    path: '/staff/team',
    prepare: async (page) => {
      await expect(page.getByText(PEOPLE.asha).first()).toBeVisible();
      await expect(page.getByTestId('team-calendar')).toBeVisible();
      await expect(page.getByTestId('team-waiting')).toBeVisible();
      // The verification card names the open period and where the team stands, at every width: the
      // picture is not the only guard that it is the full card and not the short "no open period" one.
      const card = page.getByTestId('team-verification');
      await expect(card).toBeVisible();
      await expect(card).toContainText(/\d+ of \d+ people confirmed/);
      await expect(card).toContainText(/Cut-off \w+, \d{1,2} \w+ \d{4}/);
      // The period is the line under the card's title ("26 Oct to 25 Nov").
      await expect(
        page
          .getByRole('heading', { name: 'Attendance verification' })
          .locator('xpath=following-sibling::p'),
      ).toHaveText(/^\d{1,2} [A-Za-z]{3,4} to \d{1,2} [A-Za-z]{3,4}$/);
      await expect(page.getByText('There is no open period to verify.')).toHaveCount(0);
    },
  },
  {
    name: 'company',
    state: HR_STATE,
    path: '/staff/company',
    prepare: async (page) => {
      await expect(page.getByTestId('company-joiners')).toBeVisible();
      await expect(page.getByText('Approved seats')).toBeVisible();
      // The directory card offers "Open" (the whole directory) to someone who may open it; the picture
      // cannot tell the button is there, so it is asserted in words.
      await expect(page.getByTestId('company-directory-search')).toBeVisible();
      await expect(page.locator('main a[href="/staff/people"]')).toHaveCount(1);
      // HR's login has no person record here, so the page has no policies card to wait for.
      await expect(page.getByTestId('company-policies-card')).toHaveCount(0);
      await hideOthersData(page);
    },
    mask: (page) => [page.locator('[data-volatile="number"] .text-title-1')],
  },
  {
    name: 'company-employee',
    state: EMPLOYEE_STATE,
    path: '/staff/company',
    prepare: async (page) => {
      await expect(page.getByRole('heading', { name: 'Holidays at your place' })).toBeVisible();
      // An employee may search colleagues (their own scope) but not open the directory: the card has
      // its search field and no link to /staff/people. The picture cannot tell the difference.
      await expect(page.getByTestId('company-directory-search')).toBeVisible();
      await expect(page.locator('main a[href="/staff/people"]')).toHaveCount(0);
      await expectPoliciesLoaded(page);
      await hideOthersData(page);
    },
  },
  {
    name: 'inbox',
    state: HR_STATE,
    path: '/staff/approvals',
    prepare: async (page) => {
      await expect(page.getByTestId('inbox-row').first()).toBeVisible();
    },
  },
  {
    name: 'inbox-detail',
    state: MANAGER_STATE,
    path: '/staff/approvals',
    prepare: async (page) => {
      await page.getByTestId('inbox-open-leave.request').click();
      await expect(page.getByTestId('request-detail')).toBeVisible();
      // The sheet puts focus on its close button, whose tooltip would sit over the content.
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    },
  },
  {
    name: 'inbox-mine',
    state: EMPLOYEE_STATE,
    path: '/staff/approvals?tab=mine',
    prepare: async (page) => {
      await expect(page.getByTestId('mine-list')).toBeVisible();
    },
  },
  {
    name: 'inbox-delegations',
    state: HR_STATE,
    path: '/staff/approvals?tab=delegations',
    prepare: async (page) => {
      await expect(page.getByTestId('delegation-new')).toBeVisible();
    },
  },
];

test.describe.configure({ mode: 'parallel' });

for (const theme of ['light', 'dark'] as const) {
  for (const screen of screens) {
    test.describe(`${screen.name} (${theme})`, () => {
      test.use({ storageState: screen.state });
      test('looks right, has no accessibility violations and shows no raw key', async ({
        page,
      }, info) => {
        test.setTimeout(120_000);
        await setTheme(page, theme);
        await page.goto(screen.path);
        await screen.prepare(page);
        await settle(page);
        await expectNoAxeViolations(page, `${screen.name} ${theme} ${info.project.name}`);
        const text = await page.locator('main').innerText();
        expect(text).not.toMatch(
          /\b(?:offers|leave|attendance|payroll|org|people|recruitment|period_close|compensation|joining|rules|templates)\.[a-z_]+\b/,
        );
        expect(text).not.toMatch(/\b(?:hr_admin|hiring_manager|hr_executive|it_support)\b/);
        expect(text).not.toMatch(/\bhome\.[a-zA-Z]+\.[a-zA-Z]+/);
        await expectScreen(page, `${screen.name}-${theme}.png`, {
          ...(screen.mask ? { mask: screen.mask(page) } : {}),
        });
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
  test('the employee’s home logs no errors', async ({ page }) => {
    test.setTimeout(120_000);
    const errors = collectErrors(page);
    await page.goto('/staff');
    await expect(page.getByTestId('home-punch-state')).toBeVisible();
    await settle(page);
    expect(errors).toEqual([]);
  });
});
