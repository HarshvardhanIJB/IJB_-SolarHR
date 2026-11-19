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
