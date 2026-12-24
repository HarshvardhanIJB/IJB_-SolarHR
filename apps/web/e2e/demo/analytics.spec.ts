import { expect, hydrated, test, type Page } from '../auth/fixtures';
import { siteCookie } from './env';

// Hiring analytics on the demo (WP-19): every sign-in that has the entry finds real figures from the
// story on the overview and rows behind each of the five measures, never a figure with nothing to
// count. Runs with `--project=demo`.
test.skip(!process.env.E2E_DEMO_BASE, 'Runs with --project=demo');
test.describe.configure({ mode: 'default' });

const signInAs = async (page: Page, key: string) => {
  await page.goto('/staff/sign-in');
  await page.locator(`[data-demo-person="${key}"]`).click();
  await expect(page).toHaveURL(/\/staff$/);
  await hydrated(page);
};

test.beforeEach(async ({ context, baseURL }) => {
  await context.addCookies([siteCookie(baseURL!)]);
});

const MEASURES = [
  ['time-to-fill', 'Time to fill'],
  ['conversion', 'Stage conversion'],
  ['sources', 'Source quality'],
  ['acceptance', 'Offer acceptance'],
  ['cost', 'Cost per hire'],
] as const;

for (const key of ['hradmin', 'admin', 'hrexec', 'manager']) {
  test(`${key} finds figures on every analytics screen`, async ({ page }) => {
    test.setTimeout(150_000);
    await signInAs(page, key);
    await page.goto('/staff/hiring/analytics');
    await hydrated(page);
    const screen = page.getByTestId('hiring-analytics');
    for (const [, name] of MEASURES) {
      await expect(screen.getByRole('link', { name: new RegExp(name) })).toBeVisible();
    }
    await expect(screen).not.toContainText('Not measured');
    await expect(screen).not.toContainText('Median of 0 ');
    await expect(screen).not.toContainText('₹0 on');
    for (const [measure] of MEASURES) {
      await page.goto(`/staff/hiring/analytics/${measure}`);
      await hydrated(page);
      const list = page.getByTestId('figure-list');
      await expect(list, measure).toBeVisible();
      await expect(list, measure).not.toContainText('No rows behind this figure.');
    }
  });
}
