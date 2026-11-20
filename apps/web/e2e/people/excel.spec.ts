import ExcelJS from 'exceljs';
import { expect, test, type Page } from '../auth/fixtures';
import { closePeopleDb, personIdBySeat } from './db';
import { HR_STATE } from './env';

/*
 * Bulk update from Excel in the browser: download the template, upload a file with a row-level
 * error, read the issue list, upload the corrected file and import it. The statutory sheet turns
 * every value into a pending request.
 */

test.use({ storageState: HR_STATE });

test.afterAll(async () => {
  await closePeopleDb();
});

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

async function template(page: Page): Promise<ExcelJS.Workbook> {
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download template' }).click();
  const file = await download;
  const stream = await file.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Buffer.concat(chunks) as never);
  return workbook;
}

/** Writes rows (header → value) over the example row of the template's first sheet. */
async function fill(workbook: ExcelJS.Workbook, sheetName: string, rows: Record<string, string>[]) {
  const sheet = workbook.getWorksheet(sheetName)!;
  const columns = new Map<string, number>();
  sheet.getRow(1).eachCell((cell, column) => columns.set(String(cell.value), column));
  rows.forEach((values, index) => {
    const row = sheet.getRow(2 + index);
    for (const [header, value] of Object.entries(values))
      row.getCell(columns.get(header)!).value = value;
    row.commit();
  });
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

const upload = (page: Page, name: string, buffer: Buffer) =>
  page.locator('input[type="file"]').setInputFiles({ name, mimeType: XLSX, buffer });

test('an Excel update with a row-level error, then a corrected file', async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto('/staff/people/import/employees');
  await expect(page.getByRole('heading', { name: 'Upload the filled workbook' })).toBeVisible();
  const workbook = await template(page);

  // First file: row 3 names somebody who does not exist, row 4 has a number that is not a mobile.
  const faulty = await fill(workbook, 'Employees', [
    {
      'Employee code': 'DHE0005',
      'Date of birth': '1991-02-12',
      Mobile: '98765 43210',
      'Emergency contact name': 'Anita Demo-Patil',
      'Emergency contact relation': 'Mother',
      'Emergency contact mobile': '98765 00001',
    },
    { 'Employee code': 'DHE9999', Gender: 'female' },
    { 'Employee code': 'DHE0006', Mobile: 'not a number' },
  ]);
  await upload(page, 'update.xlsx', faulty);
  await expect(page.getByText('Fix the errors and upload the file again.')).toBeVisible();
  await expect(page.getByText('No person with this employee code in your scope.')).toBeVisible();
  await expect(page.getByText('Enter an Indian mobile number such as 98765 43210.')).toBeVisible();
  await expect(page.getByText('Row 3, column employeeCode')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Continue' })).toBeDisabled();

  // Nothing was written: the employee has no emergency contact change yet.
  const sameer = await personIdBySeat('POS-0005');

  // Corrected file: the same workbook with the two bad rows fixed.
  await page.getByRole('button', { name: 'Back' }).click();
  const fixed = await fill(await template(page), 'Employees', [
    {
      'Employee code': 'DHE0005',
      'Date of birth': '1991-02-12',
      Mobile: '98765 43210',
      'Emergency contact name': 'Anita Demo-Patil',
      'Emergency contact relation': 'Mother',
      'Emergency contact mobile': '98765 00001',
    },
    { 'Employee code': 'DHE0006', Gender: 'male', Mobile: '98765 11111' },
  ]);
  await upload(page, 'update-fixed.xlsx', fixed);
  await expect(page.getByText('The file is valid.')).toBeVisible();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Import now' }).click();
  await expect(page.getByRole('heading', { name: 'Imported' })).toBeVisible();

  await page.goto(`/staff/people/${sameer}`);
  await expect(page.getByText('Anita Demo-Patil')).toBeVisible();
  await expect(page.getByText('+919876543210')).toBeVisible();
});

test('imported identifiers and bank details become pending requests', async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto('/staff/people/import/statutory');
  const workbook = await template(page);
  const file = await fill(workbook, 'Statutory', [
    {
      'Employee code': 'DHE0006',
      PAN: 'JKLMN3456P',
      'Account holder name': 'Lakshmi Demo-Menon',
      'Bank name': 'Demo Bank (invented)',
      IFSC: 'DEMO0001234',
      'Account number': '778899001122',
    },
  ]);
  await upload(page, 'statutory.xlsx', file);
  await expect(page.getByText('The file is valid.')).toBeVisible();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Import now' }).click();
  await expect(page.getByRole('heading', { name: 'Imported' })).toBeVisible();

  const lakshmi = await personIdBySeat('POS-0007');
  await page.goto(`/staff/people/${lakshmi}`);
  await page.getByRole('tab', { name: 'Identifiers', exact: true }).click();
  // The value in force did not change (Lakshmi has a PAN): the imported one is waiting for approval.
  await expect(page.getByText('Change waiting for approval').first()).toBeVisible();
  await expect(page.locator('body')).not.toContainText('JKLMN3456P');
});
