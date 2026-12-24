import { expectNoAxeViolations, expect, setTheme, settle, test, type Page } from '../auth/fixtures';
import { CHETAN_STATE, ASHA_STATE, FAMILY, HOSPITAL, HR_STATE, POLICY } from './env';
import { expectIndianGrouping, expectNoRawKeys, expectNoSidewaysScroll } from './helpers';
import { closeBenefitsDb, readIds } from './support';

/*
 * Every benefits screen in light and dark at the project's width (1440 and 360): words asserted, WCAG 2.2
 * AA with no violations, no raw key on screen and no horizontal scroll. No pictures are taken. These
 * checks only read.
 */

test.afterAll(async () => {
  await closeBenefitsDb();
});

interface Screen {
  name: string;
  state: string;
  path: () => string;
  prepare: (page: Page) => Promise<void>;
}

// A table also draws its rows as hidden phone cards, so only what is on screen counts.
const shows = async (page: Page, text: string | RegExp) =>
  expect(page.getByText(text).filter({ visible: true }).first()).toBeVisible();

const screens: Screen[] = [
  {
    name: 'my-benefits',
    state: CHETAN_STATE,
    path: () => '/staff/me/benefits',
    prepare: async (page) => {
      await expect(page.getByRole('heading', { name: 'My benefits' }).first()).toBeVisible();
      await expect(page.getByTestId('covered-member')).toHaveCount(2);
      await shows(page, FAMILY.chetan.fullName);
      await expect(page.getByTestId('my-share')).toContainText(
        'You pay ₹500 a month (₹6,000 a year)',
      );
      await shows(page, HOSPITAL);
      await shows(page, 'Claimed ₹18,500');
    },
  },
  {
    name: 'enrol',
    state: ASHA_STATE,
    path: () => `/staff/me/benefits/enrol?policy=${readIds().policyId}`,
    prepare: async (page) => {
      await shows(page, 'Who should be covered?');
      await expect(page.getByTestId('monthly-share')).toHaveText('₹200');
      // The address without a policy opens the same window.
      await page.goto('/staff/me/benefits/enrol');
      await expect(page.getByTestId('monthly-share')).toHaveText('₹200');
    },
  },
  {
    name: 'home',
    state: ASHA_STATE,
    path: () => '/staff',
    prepare: async (page) => {
      const card = page.getByTestId('home-benefits');
      await expect(card).toBeVisible();
      await expect(card).toContainText(`Enrol in ${POLICY.name} by`);
    },
  },
  {
    name: 'policies',
    state: HR_STATE,
    path: () => '/staff/benefits',
    prepare: async (page) => {
      await expect(page.getByRole('heading', { name: 'Insurance policies' }).first()).toBeVisible();
      await shows(page, POLICY.name);
    },
  },
  {
    name: 'policy',
    state: HR_STATE,
    path: () => `/staff/benefits/policies/${readIds().policyId}`,
    prepare: async (page) => {
      await expect(page.getByRole('heading', { name: POLICY.name }).first()).toBeVisible();
      await expect(page.getByTestId('rate')).toHaveCount(2);
      await shows(page, 'employee pays ₹3,600');
    },
  },
  {
    name: 'enrolments',
    state: HR_STATE,
    path: () => '/staff/benefits/enrolments',
    prepare: async (page) => {
      await expect(page.getByTestId('enrolment-row').first()).toBeVisible();
      await shows(page, 'Waiting for approval');
    },
  },
  {
    name: 'enrolment',
    state: HR_STATE,
    path: () => `/staff/benefits/enrolments/${readIds().waitingEnrolmentId}`,
    prepare: async (page) => {
      await expect(page.getByTestId('enrolment-share')).toHaveText('₹2,400 a year');
      await expect(page.getByTestId('line')).toHaveCount(1);
    },
  },
  {
    name: 'members',
    state: HR_STATE,
    path: () => '/staff/benefits/members',
    prepare: async (page) => {
      await expect(page.getByTestId('member-row').first()).toBeVisible();
      await shows(page, FAMILY.chetan.fullName);
      await expect(page.getByTestId('end-cover').first()).toBeVisible();
    },
  },
  {
    name: 'insurer-lists',
    state: HR_STATE,
    path: () => '/staff/benefits/exports',
    prepare: async (page) => {
      await expect(page.getByRole('heading', { name: 'Insurer lists' }).first()).toBeVisible();
      await expect(page.getByTestId('sent-list').first()).toBeVisible();
    },
  },
  {
    name: 'claims',
    state: HR_STATE,
    path: () => '/staff/benefits/claims',
    prepare: async (page) => {
      await expect(page.getByTestId('claim').first()).toBeVisible();
      await shows(page, HOSPITAL);
    },
  },
];

test.describe.configure({ mode: 'parallel' });

for (const theme of ['light', 'dark'] as const) {
  for (const screen of screens) {
    test.describe(`${screen.name} (${theme})`, () => {
      test.use({ storageState: screen.state });
      test('says what it should, with no accessibility violation, raw key or sideways scroll', async ({
        page,
      }, info) => {
        test.setTimeout(120_000);
        await setTheme(page, theme);
        await page.goto(screen.path());
        await screen.prepare(page);
        await settle(page);
        // The dev server's own issue badge is not part of the product.
        await page.addStyleTag({ content: 'nextjs-portal { display: none !important; }' });
        const name = `${screen.name} ${theme} ${info.project.name}`;
        await expectNoAxeViolations(page, name);
        await expectNoRawKeys(page, name);
        await expectIndianGrouping(page, name);
        await expectNoSidewaysScroll(page, name);
      });
    });
  }
}
