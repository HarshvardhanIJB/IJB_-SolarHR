import { expect, expectNoAxeViolations, setTheme, settle, test, type Page } from '../auth/fixtures';
import { expectIndianGrouping, fitViewportToPage } from '../payroll-outputs/helpers';
import { expectScreen } from '../shared/screen';
import { ASHA_STATE, LEAD_STATE, PAYER_STATE } from './env';
import { expectNoRawKeys } from './helpers';
import { readScreenTrips } from './support';

/*
 * Every travel screen in light and dark, at the project's width (1440 and 360): WCAG 2.2 AA with no
 * violations, no raw translation or code on screen, no horizontal scroll and a visual baseline. The data
 * is this package's own invented team with one trip at every stage, made by the setup project; the
 * server's clock is fixed on Monday 28 September 2026, so nothing here depends on the day the tests run.
 * The trail's times are the real minutes the setup ran, so only those time lines are masked. These
 * checks only read.
 */

interface Screen {
  name: string;
  state: string;
  path: () => string;
  prepare: (page: Page) => Promise<void>;
}

const trips = () => readScreenTrips();
const record = (state: string, name: string, path: () => string, ready: string): Screen => ({
  name,
  state,
  path,
  prepare: async (page) => {
    await expect(page.getByTestId(ready).first()).toBeVisible();
  },
});
const onTab = (screen: Screen, tab: string, ready: string): Screen => ({
  ...screen,
  prepare: async (page) => {
    await page.getByRole('tab', { name: tab }).click();
    await expect(page.getByTestId(ready).first()).toBeVisible();
  },
});

const screens: Screen[] = [
  {
    name: 'my-trips',
    state: ASHA_STATE,
    path: () => '/staff/me/trips',
    prepare: async (page) => {
      await expect(page.locator('[data-testid="trip-row"]:visible').first()).toBeVisible();
    },
  },
  {
    name: 'my-trips-empty',
    state: LEAD_STATE,
    path: () => '/staff/me/trips',
    prepare: async (page) => {
      await expect(page.getByText('No trips yet')).toBeVisible();
    },
  },
  record(ASHA_STATE, 'wizard-trip', () => '/staff/me/trips/new', 'wizard-trip'),
  {
    name: 'wizard-route',
    state: ASHA_STATE,
    path: () => `/staff/me/trips/${trips().draft}/edit`,
    prepare: async (page) => {
      await expect(page.getByTestId('leg-card')).toHaveCount(2);
      await expect(page.getByTestId('summary-flags')).toBeVisible();
    },
  },
  {
    name: 'wizard-review',
    state: ASHA_STATE,
    path: () => `/staff/me/trips/${trips().draft}/edit`,
    prepare: async (page) => {
      await expect(page.getByTestId('summary-flags')).toBeVisible();
      await page.getByTestId('to-review').click();
      await expect(page.getByTestId('exception-reason')).toBeVisible();
      await expect(page.getByTestId('review-leg')).toHaveCount(2);
    },
  },
  record(ASHA_STATE, 'trip', () => `/staff/me/trips/${trips().submitted}`, 'record-leg'),
  record(LEAD_STATE, 'decision', () => `/staff/travel/${trips().exception}`, 'approve-trip'),
  onTab(
    record(PAYER_STATE, 'advance-pay', () => `/staff/travel/${trips().toPay}`, 'record-leg'),
    'Advance',
    'advance-form',
  ),
  onTab(
    record(ASHA_STATE, 'travelled', () => `/staff/me/trips/${trips().advanced}`, 'record-leg'),
    'Advance',
    'travelled-card',
  ),
  record(ASHA_STATE, 'actuals', () => `/staff/me/trips/${trips().entering}`, 'settle-line'),
  {
    name: 'bill-form',
    state: ASHA_STATE,
    path: () => `/staff/me/trips/${trips().entering}`,
    prepare: async (page) => {
      await page.getByTestId('add-actual').click();
      await expect(page.getByTestId('actual-form')).toBeVisible();
      await expect(page.getByTestId('limits-hint')).not.toBeEmpty();
    },
  },
  record(LEAD_STATE, 'actuals-approval', () => `/staff/travel/${trips().waiting}`, 'approve-trip'),
  record(PAYER_STATE, 'refund-due', () => `/staff/travel/${trips().refund}`, 'pay-card'),
  onTab(
    record(
      PAYER_STATE,
      'finance-for-traveller',
      () => `/staff/travel/${trips().stale}`,
      'record-leg',
    ),
    'Advance',
    'behalf-card',
  ),
  record(PAYER_STATE, 'confirm', () => `/staff/travel/${trips().toConfirm}`, 'confirm-card'),
  record(PAYER_STATE, 'pay-balance', () => `/staff/travel/${trips().toPayBalance}`, 'pay-card'),
  record(PAYER_STATE, 'recover', () => `/staff/travel/${trips().toRecover}`, 'recovery-card'),
  record(ASHA_STATE, 'settled', () => `/staff/me/trips/${trips().settled}`, 'payments-card'),
  {
    name: 'team-trips',
    state: LEAD_STATE,
    path: () => '/staff/travel',
    prepare: async (page) => {
      await expect(page.locator('[data-testid="trip-row"]:visible').first()).toBeVisible();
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
        const phone = info.project.name.endsWith('phone');
        test.setTimeout(120_000);
        await setTheme(page, theme);
        await page.goto(screen.path());
        await screen.prepare(page);
        await settle(page);
        // The dev server's own issue badge is not part of the product; a server warning must not leak into a baseline.
        await page.addStyleTag({ content: 'nextjs-portal { display: none !important; }' });
        const name = `${screen.name} ${theme} ${info.project.name}`;
        await expectNoAxeViolations(page, name);
        await expectNoRawKeys(page, name);
        await expectIndianGrouping(page, name);
        if (phone) await fitViewportToPage(page);
        await expectScreen(page, `${screen.name}-${theme}.png`, {
          mask: [page.locator('[data-testid="trip-trail"] time')],
        });
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth,
        );
        expect(overflow, `${name}: horizontal scroll`).toBeLessThanOrEqual(0);
      });
    });
  }
}
