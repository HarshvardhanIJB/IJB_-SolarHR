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
 * it, walks to the month (the arrows for a few months, the keyboard for years), then clicks the day.
 */
export async function pickDateAnywhere(page: Page, trigger: Locator, iso: string) {
  await trigger.click();
  const grid = page.getByRole('grid');
  await expect(grid).toBeVisible();
  const [year, month] = iso.split('-').map(Number) as [number, number];
  const target = year * 12 + (month - 1);
  const shown = monthIndex((await grid.getAttribute('aria-label')) ?? '');
  let gap = target - shown;
  if (Math.abs(gap) <= 24) {
    // A few months: the picker's own arrows.
    for (; gap !== 0; gap += gap < 0 ? 1 : -1)
      await page.getByRole('button', { name: gap < 0 ? 'Previous month' : 'Next month' }).click();
  } else {
    // Years away (a date of birth): the keyboard, from the day that has focus. Shift+PageUp /
    // Shift+PageDown a year, PageUp / PageDown a month.
    await grid.locator('button[tabindex="0"]').focus();
    while (Math.abs(gap) >= 12) {
      await page.keyboard.press(gap < 0 ? 'Shift+PageUp' : 'Shift+PageDown');
      gap += gap < 0 ? 12 : -12;
    }
    for (; gap !== 0; gap += gap < 0 ? 1 : -1)
      await page.keyboard.press(gap < 0 ? 'PageUp' : 'PageDown');
  }
  await expect(grid).toHaveAttribute('aria-label', new RegExp(`${MONTH_NAMES[month - 1]} ${year}`));
  await page.locator(`button[data-date="${iso}"]`).click();
  await expect(grid).toHaveCount(0);
}

/**
 * The same with the keyboard only, in a picker that is open with the focus on a day: years, months,
 * then days, and Enter. The focused day says where it starts.
 */
export async function typeDate(page: Page, iso: string) {
  const focused = async () => (await page.locator(':focus').getAttribute('data-date'))!;
  await expect(page.locator(':focus')).toHaveAttribute('data-date', /^\d{4}-\d{2}-\d{2}$/);
  const monthsOf = (day: string) => Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7));
  let gap = monthsOf(iso) - monthsOf(await focused());
  for (; Math.abs(gap) >= 12; gap += gap < 0 ? 12 : -12)
    await page.keyboard.press(gap < 0 ? 'Shift+PageUp' : 'Shift+PageDown');
  for (; gap !== 0; gap += gap < 0 ? 1 : -1)
    await page.keyboard.press(gap < 0 ? 'PageUp' : 'PageDown');
  let days = Number(iso.slice(8)) - Number((await focused()).slice(8));
  for (; days !== 0; days += days < 0 ? 1 : -1)
    await page.keyboard.press(days < 0 ? 'ArrowLeft' : 'ArrowRight');
  await expect(page.locator(':focus')).toHaveAttribute('data-date', iso);
  await page.keyboard.press('Enter');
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
