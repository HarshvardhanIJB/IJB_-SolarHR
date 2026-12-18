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

/**
 * Picks a day in the design system's date picker, however far from the month it opens on: opens it,
 * jumps to the year and the month from the heading's lists, then clicks the day.
 */
export async function pickDateAnywhere(page: Page, trigger: Locator, iso: string) {
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: 'Pick a date' });
  const grid = dialog.getByRole('grid');
  await expect(grid).toBeVisible();
  const [year, month] = iso.split('-').map(Number) as [number, number];
  const shown = async () => ((await grid.getAttribute('aria-label')) ?? '').split(' ');
  const [, shownYear] = await shown();
  if (Number(shownYear) !== year) {
    await dialog.getByRole('button', { name: `${shownYear}, choose year` }).click();
    await dialog.locator(`button[data-year="${year}"]`).click();
  }
  const [shownMonth] = await shown();
  if (shownMonth !== MONTH_NAMES[month - 1]) {
    await dialog.getByRole('button', { name: `${shownMonth}, choose month` }).click();
    await dialog.locator(`button[data-month="${iso.slice(0, 7)}"]`).click();
  }
  await dialog.locator(`button[data-date="${iso}"]`).click();
  await expect(dialog).toHaveCount(0);
}

/** Picks a month ("2026-10") in the month picker: opens it, jumps to the year, clicks the month. */
export async function pickMonth(page: Page, trigger: Locator, month: string) {
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: 'Pick a month' });
  await expect(dialog).toBeVisible();
  const year = month.slice(0, 4);
  const heading = dialog.getByRole('button', { name: /, choose year$/ });
  if (((await heading.textContent()) ?? '').trim() !== year) {
    await heading.click();
    await dialog.locator(`button[data-year="${year}"]`).click();
  }
  await dialog.locator(`button[data-month="${month}"]`).click();
  await expect(dialog).toHaveCount(0);
}
