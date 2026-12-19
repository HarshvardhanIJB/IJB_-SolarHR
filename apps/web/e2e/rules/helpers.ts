import ExcelJS from 'exceljs';
import type { Locator, Page } from '@playwright/test';
import { expect } from '../auth/fixtures';

/** Picks a date in the design system's calendar popover: opens it, walks to the month, clicks the day. */
export async function pickDate(page: Page, trigger: Locator, iso: string) {
  await trigger.click();
  const grid = page.getByRole('grid');
  await expect(grid).toBeVisible();
  const label = new Intl.DateTimeFormat('en-IN', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${iso}T00:00:00Z`));
  for (let i = 0; i < 48 && !(await grid.getAttribute('aria-label'))?.includes(label); i++) {
    const [y, m] = iso.split('-').map(Number);
    const shown = new Date(Date.parse(`1 ${(await grid.getAttribute('aria-label')) ?? ''} UTC`));
    const behind = shown.getUTCFullYear() * 12 + shown.getUTCMonth() < y! * 12 + (m! - 1);
    await page.getByRole('button', { name: behind ? 'Next month' : 'Previous month' }).click();
  }
  await page.locator(`button[data-date="${iso}"]`).click();
  // The open picker is modal: the screen behind it cannot be found by role until it has closed.
  await expect(grid).toHaveCount(0);
}

/** An .xlsx with a header row and the rows given (numbers stay numbers, text stays text). */
export async function workbook(headers: string[], rows: (string | number | undefined)[][]) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Table');
  ws.addRow(headers);
  for (const row of rows) ws.addRow(row);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

export const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** The approval's decision call made straight to the API, as a client that skipped the screen would. */
export async function callApi(page: Page, procedure: string, input: unknown) {
  return page.evaluate(
    async ({ procedure, input }) => {
      const response = await fetch(`/api/trpc/${procedure}?batch=1`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ '0': input }),
      });
      return { status: response.status, body: (await response.json()) as unknown };
    },
    { procedure, input },
  );
}

/**
 * Waits until the element and every ancestor are fully opaque. A wizard step fades in when it
 * changes (a 150 ms fade even with reduced motion); an accessibility check run during the fade
 * measures text at partial opacity and reports contrast problems that are not there.
 */
export async function waitUntilOpaque(locator: Locator) {
  const handle = await locator.elementHandle();
  if (!handle) throw new Error('waitUntilOpaque: element not found');
  await locator.page().waitForFunction((el) => {
    for (let n: Element | null = el as Element; n; n = n.parentElement) {
      if (Number.parseFloat(getComputedStyle(n).opacity) < 1) return false;
    }
    return true;
  }, handle);
}
