import { expect, setTheme, settle, test } from '../auth/fixtures';
import { openChart } from './helpers';

/*
 * Visual baselines of the chart, its outline and the headcount page: both themes, at 1440 (project
 * `orgchart`) and at 360 (project `orgchart-phone`). The date is fixed so the screens do not change
 * from day to day. Baselines are macOS renders.
 */

const AS_OF = '2025-01-01';

for (const theme of ['light', 'dark'] as const) {
  test(`chart (${theme})`, async ({ page }) => {
    await setTheme(page, theme);
    await openChart(page, { view: 'chart', asOf: AS_OF });
    await expect(page).toHaveScreenshot(`chart-${theme}.png`);
  });

  test(`chart zoomed out (${theme})`, async ({ page }) => {
    await setTheme(page, theme);
    await openChart(page, { view: 'chart', asOf: AS_OF });
    for (let i = 0; i < 4; i++)
      await page.getByRole('button', { name: 'Zoom out', exact: true }).click();
    await expect(page.getByRole('treeitem')).toHaveCount(0);
    await settle(page);
    await expect(page).toHaveScreenshot(`chart-zoomed-out-${theme}.png`);
  });

  test(`outline (${theme})`, async ({ page }) => {
    await setTheme(page, theme);
    await openChart(page, { view: 'outline', asOf: AS_OF });
    await expect(page).toHaveScreenshot(`outline-${theme}.png`);
  });

  test(`headcount (${theme})`, async ({ page }) => {
    await setTheme(page, theme);
    await page.goto(`/staff/organisation/headcount?asOf=${AS_OF}`);
    await page.getByTestId('headcount-plan').waitFor();
    await settle(page);
    await expect(page).toHaveScreenshot(`headcount-${theme}.png`);
  });
}
