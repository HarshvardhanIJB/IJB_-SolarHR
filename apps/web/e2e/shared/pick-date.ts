import { expect, type Locator, type Page } from '@playwright/test';

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/** Months from year 0 for "October 2026" (the calendar grid's own label). */
function monthIndex(label: string): number {
  const [name, year] = label.trim().split(/\s+/);
  return Number(year) * 12 + MONTH_NAMES.indexOf(name ?? '');
}

/**
 * Picks a day in the design system's date picker, however far from the month it opens on: opens
 * it, walks to the month with the keyboard (Shift+PageUp / Shift+PageDown a year, PageUp /
 * PageDown a month: the picker's own shortcuts), then clicks the day.
 */
export async function pickDateAnywhere(page: Page, trigger: Locator, iso: string) {
  await trigger.click();
  const grid = page.getByRole('grid');
  await expect(grid).toBeVisible();
  const [year, month] = iso.split('-').map(Number) as [number, number];
  const target = year * 12 + (month - 1);
  const shown = monthIndex((await grid.getAttribute('aria-label')) ?? '');
  let gap = target - shown;
  while (Math.abs(gap) >= 12) {
    await page.keyboard.press(gap < 0 ? 'Shift+PageUp' : 'Shift+PageDown');
    gap += gap < 0 ? 12 : -12;
  }
  while (gap !== 0) {
    await page.keyboard.press(gap < 0 ? 'PageUp' : 'PageDown');
    gap += gap < 0 ? 1 : -1;
  }
  await expect(grid).toHaveAttribute('aria-label', new RegExp(`${MONTH_NAMES[month - 1]} ${year}`));
  await page.locator(`button[data-date="${iso}"]`).click();
  await expect(grid).toHaveCount(0);
}

/** Picks a month ("2026-10") in the design system's month picker: opens it, steps to the year, clicks the month. */
export async function pickMonth(page: Page, trigger: Locator, month: string) {
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: 'Pick a month' });
  await expect(dialog).toBeVisible();
  const [year] = month.split('-').map(Number) as [number];
  for (let i = 0; i < 60; i++) {
    const shown = Number(await dialog.locator('[aria-live="polite"]').textContent());
    if (shown === year) break;
    await dialog
      .getByRole('button', { name: shown < year ? 'Next year' : 'Previous year' })
      .click();
  }
  await dialog.locator(`button[data-month="${month}"]`).click();
  await expect(dialog).toHaveCount(0);
}
