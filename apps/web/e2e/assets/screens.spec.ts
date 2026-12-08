import { expect, setTheme, test } from '../auth/fixtures';
import { AST_APPROVER_STATE, AST_PEOPLE, AST_TAG } from './env';
import { readEnv } from './support';
import { check, sessionOf, THEMES } from './screens.shared';

/*
 * Every asset screen at 1440 px (project `ast`) and 360 px (`ast-phone`), light and dark. Nothing
 * here changes data. The register is filtered to this package's own equipment, so other rows do
 * not move the pictures.
 */

for (const theme of THEMES) {
  test.describe(`asset screens (${theme})`, () => {
    test.beforeEach(async ({ page }) => {
      await setTheme(page, theme);
    });

    test('register, asset, kits and reports', async ({ page }) => {
      const env = readEnv();
      await page.goto('/staff/assets');
      await page
        .getByRole('searchbox', { name: 'Search tag, serial, name or holder' })
        .fill(AST_TAG);
      // A link in the table, plain text inside the tappable card on a phone.
      await page.getByText(`${AST_TAG}-LT-3`, { exact: true }).filter({ visible: true }).waitFor();
      // The filter has been applied once the demo stock is gone.
      await expect(page.getByText('DHE-LT-001', { exact: true })).toHaveCount(0);
      await check(page, 'register', theme);
      await page.goto(`/staff/assets/${env.screens.assetId}`);
      await page.getByRole('heading', { name: 'History' }).waitFor();
      await check(page, 'asset', theme);
      await page.goto('/staff/assets/kits');
      await page.getByText('AST field kit').waitFor();
      await check(page, 'kits', theme);
      await page.goto('/staff/assets/reports');
      await page.getByText(AST_PEOPLE.screens).waitFor();
      await check(page, 'reports', theme);
    });

    test('new handover and exit clearance', async ({ page }) => {
      const env = readEnv();
      await page.goto(`/staff/assets/handovers/new?person=${env.persons.keyboard}`);
      await page.getByTestId('handover-line').first().waitFor();
      await check(page, 'new-handover', theme);
      await page.goto(`/staff/assets/clearance/${env.persons.screens}`);
      await page.getByRole('heading', { name: 'Still held' }).waitFor();
      await check(page, 'clearance-start', theme);
    });

    test('record change review', async ({ browser, baseURL, viewport }) => {
      const env = readEnv();
      const { context, page } = await sessionOf(
        browser,
        baseURL!,
        viewport!,
        theme,
        AST_APPROVER_STATE,
      );
      await page.goto(`/staff/people/changes/${env.screens.changeId}`);
      await page.getByTestId('before-after').waitFor();
      await page.getByTestId('approve').waitFor();
      await check(page, 'change-review', theme);
      await context.close();
    });
  });
}
