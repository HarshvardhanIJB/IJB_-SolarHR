import { expect, expectNoAxeViolations, setTheme, test } from '../auth/fixtures';
import { openChart, ready } from './helpers';

/*
 * WCAG 2.2 AA (axe) on the chart, its outline and the headcount page, both themes, at 1440 and
 * 360 px (the project decides the width). Dates are fixed so the screens are the same every day.
 */

const AS_OF = '2025-01-01';

for (const theme of ['light', 'dark'] as const) {
  test(`axe AA: chart (${theme})`, async ({ page }) => {
    await setTheme(page, theme);
    await openChart(page, { view: 'chart', asOf: AS_OF });
    await expectNoAxeViolations(page, `chart ${theme}`);
  });

  test(`axe AA: chart zoomed out (${theme})`, async ({ page }) => {
    await setTheme(page, theme);
    await openChart(page, { view: 'chart', asOf: AS_OF });
    for (let i = 0; i < 4; i++)
      await page.getByRole('button', { name: 'Zoom out', exact: true }).click();
    await expect(page.getByRole('treeitem')).toHaveCount(0);
    await expectNoAxeViolations(page, `chart zoomed out ${theme}`);
  });

  test(`axe AA: outline (${theme})`, async ({ page }) => {
    await setTheme(page, theme);
    await openChart(page, { view: 'outline', asOf: AS_OF });
    await expectNoAxeViolations(page, `outline ${theme}`);
  });

  test(`axe AA: headcount (${theme})`, async ({ page }) => {
    await setTheme(page, theme);
    await page.goto(`/staff/organisation/headcount?asOf=${AS_OF}`);
    await page.getByTestId('headcount-plan').waitFor();
    await ready(page);
    await expectNoAxeViolations(page, `headcount ${theme}`);
  });

  test(`axe AA: headcount positions list (${theme})`, async ({ page }) => {
    await setTheme(page, theme);
    await page.goto(`/staff/organisation/headcount/seats?show=open&asOf=${AS_OF}`);
    await page.getByRole('heading', { name: 'Open positions' }).waitFor();
    await ready(page);
    // The sweep must not pass on a list that has no rows yet.
    await expect(page.locator('[data-row-enter]').filter({ visible: true }).first()).toBeVisible();
    await expectNoAxeViolations(page, `headcount list ${theme}`);
  });

  test(`axe AA: requisition draft and reporting-line sheets (${theme})`, async ({ page }) => {
    await setTheme(page, theme);
    await openChart(page, { view: 'outline', asOf: AS_OF });
    await page.getByRole('button', { name: /^Hire/ }).first().click();
    const draft = page.getByRole('dialog', { name: 'Requisition draft' });
    await draft.getByTestId('requisition-draft').waitFor();
    // The Close button's tooltip opens with focus; move focus into the content so it is gone.
    await draft.getByRole('region', { name: 'Requisition draft details' }).focus();
    await expect(page.getByRole('tooltip')).toHaveCount(0);
    await ready(page);
    await expectNoAxeViolations(page, `requisition draft ${theme}`);
    await page.getByRole('button', { name: 'Close', exact: true }).first().click();
    await expect(draft).toBeHidden();
    await page.getByRole('button', { name: 'Actions for this position' }).nth(1).click();
    await page.getByRole('menuitem', { name: 'Change reporting line' }).click();
    const sheet = page.getByRole('dialog', { name: 'Change reporting line' });
    await expect(sheet).toBeVisible();
    await sheet.getByRole('combobox', { name: 'New manager' }).focus();
    await expect(page.getByRole('tooltip')).toHaveCount(0);
    await ready(page);
    await expectNoAxeViolations(page, `reporting line sheet ${theme}`);
  });
}
