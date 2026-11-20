import type { Page } from '@playwright/test';
import { expect, test } from '../auth/fixtures';
import { openChart } from './helpers';

/** The chart on a 360 px phone: the outline first, the chart one switch away, nothing scrolls sideways. */

const noSideScroll = async (page: Page) => {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
};

test('opens on the outline, switches to the chart and back, with no horizontal page scroll', async ({
  page,
}) => {
  await page.goto('/staff/organisation/chart?asOf=2025-01-01');
  await page.getByTestId('org-outline').waitFor();
  await expect(page.getByRole('radio', { name: 'Outline' })).toBeChecked();
  await expect(page.getByTestId('org-outline').getByRole('treeitem')).toHaveCount(15);
  await noSideScroll(page);

  await page.getByRole('radio', { name: 'Chart' }).click();
  await expect(page.getByTestId('org-chart-canvas')).toBeVisible();
  await expect(page.getByTestId('org-chart-minimap')).toBeHidden();
  await expect(page.getByRole('combobox', { name: 'Find a position or person' })).toBeVisible();
  await expect(page.getByRole('treeitem').first()).toBeVisible();
  await noSideScroll(page);
  // The chart fits the screen width: the zoom controls are reachable without scrolling.
  const zoom = (await page.getByRole('group', { name: 'Zoom' }).boundingBox())!;
  expect(zoom.x + zoom.width).toBeLessThanOrEqual(360);

  await page.getByRole('radio', { name: 'Outline' }).click();
  await expect(page.getByTestId('org-outline')).toBeVisible();
});

test('a vacant seat in the outline opens the requisition draft as a sheet', async ({ page }) => {
  await openChart(page, { view: 'outline', asOf: '2025-01-01' });
  await page.getByRole('button', { name: /^Hire/ }).first().tap();
  const sheet = page.getByRole('dialog', { name: 'Requisition draft' });
  await expect(sheet.getByTestId('requisition-draft')).toContainText('POS-0006');
  const box = (await sheet.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(360);
  await noSideScroll(page);
});

test('the headcount page has no horizontal page scroll', async ({ page }) => {
  await page.goto('/staff/organisation/headcount?asOf=2025-01-01');
  await page.getByTestId('headcount-plan').waitFor();
  await noSideScroll(page);
});
