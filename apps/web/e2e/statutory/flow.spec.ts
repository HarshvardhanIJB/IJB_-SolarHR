import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { CONFIRMER_STATE, IDS_FILE, MAKER_STATE, PEOPLE } from './env';
import { open, session } from './helpers';
import { addMissingUan, closeStatDb, runWorkerOnce } from './support';

/*
 * The main flow of the package, end to end: a payroll maker gathers the PF members of August, sees the
 * person with no UAN named and the file blocked, has the UAN put on file, stores the return, makes and
 * downloads the ECR file, records that it was filed (and cannot confirm it); an HR administrator confirms
 * it; the maker records the payment with a different amount and has to say why; HR confirms; the
 * calendar shows it paid. Then the registers (Excel at once, PDF drawn by the worker) and the settings.
 */
test.afterAll(async () => {
  await closeStatDb();
});

interface Ids {
  entityName: string;
  persons: { bala: string };
  obligations: { pf: string };
}
const ids = (): Ids => JSON.parse(readFileSync(IDS_FILE, 'utf8'));
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function pickEntity(page: Page) {
  await page.getByRole('combobox', { name: 'Legal entity' }).click();
  await page.getByRole('option', { name: new RegExp(escape(ids().entityName)) }).click();
}

test('a PF return goes from members to a confirmed payment', async ({ browser, baseURL }) => {
  test.setTimeout(300_000);
  const maker = await session(browser, baseURL!, MAKER_STATE);
  const confirmer = await session(browser, baseURL!, CONFIRMER_STATE);
  const page = maker.page;

  // The calendar lists it, due on 15 September and late on 28 October.
  await open(page, '/staff/compliance');
  await pickEntity(page);
  await page.getByRole('combobox', { name: 'Due in' }).click();
  await page.getByRole('option', { name: 'September 2026' }).click();
  const row = page
    .getByTestId('obligation-row')
    .filter({ hasText: 'Provident fund return and payment' });
  await expect(row).toContainText('Overdue');
  await expect(row).toContainText('Due 15 Sept 2026');
  await row.getByTestId('open-obligation').click();
  await expect(page).toHaveURL(new RegExp(`/staff/compliance/filings/${ids().obligations.pf}`));

  // Members: the run's seven people, one with no UAN.
  await page.getByTestId('gather').click();
  await expect(page.getByTestId('member-count')).toHaveText('7');
  await expect(page.getByTestId('members-table')).toContainText(PEOPLE.asha);
  await page.getByTestId('members-next').click();
  await expect(page.getByTestId('problem')).toHaveCount(1);
  await expect(page.getByTestId('problems')).toContainText(`${PEOPLE.bala} has no UAN on file`);
  await expect(page.getByTestId('prepare')).toBeDisabled();

  // The UAN is put on file; gathering again shows nothing in the way.
  await addMissingUan(ids().persons.bala);
  await page.getByRole('button', { name: 'Back' }).click();
  await page.getByTestId('gather').click();
  await expect(page.getByTestId('member-count')).toHaveText('7');
  await page.getByTestId('members-next').click();
  await expect(page.getByTestId('no-problems')).toBeVisible();
  for (const checkRow of await page.getByTestId('check-row').all())
    await expect(checkRow).toHaveAttribute('data-ok', 'true');
  await page.getByTestId('prepare').click();
  await expect(page.getByTestId('step-file')).toBeVisible();

  // The file is made from the layout in force (not yet confirmed by a consultant) and downloaded.
  await expect(page.getByTestId('step-file')).toContainText('Not yet confirmed by your consultant');
  await page.getByTestId('make-file').click();
  await expect(page.getByTestId('file-row')).toHaveCount(1);
  await expect(page.getByTestId('file-row')).toContainText('Layout not confirmed');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('download-file').click(),
  ]);
  expect(download.suggestedFilename()).toBe('pf-ecr-2026-08.txt');
  const text = readFileSync((await download.path())!, 'utf8');
  const lines = text.split('\r\n').filter(Boolean);
  expect(lines).toHaveLength(7);
  for (const line of lines) expect(line.split('#~#')).toHaveLength(11);

  // Recording "filed": pending, and the recorder is not offered the confirmation.
  await page.getByTestId('file-next').click();
  await page.getByTestId('record-filed').click();
  await page.getByTestId('record-reference').fill('ACK-ECR-E2E-1');
  await page.getByTestId('record-save').click();
  await expect(page.getByTestId('challan-row')).toHaveCount(1);
  await expect(page.getByTestId('challan-row')).toHaveAttribute('data-status', 'pending');
  await expect(page.getByTestId('challan-row')).toContainText(
    'You recorded this, so someone else has to confirm it.',
  );
  await expect(page.getByTestId('confirm-challan')).toHaveCount(0);

  // A second person confirms it.
  await open(confirmer.page, `/staff/compliance/filings/${ids().obligations.pf}`);
  await confirmer.page.getByTestId('file-next').click();
  await expect(confirmer.page.getByTestId('challan-row')).toHaveAttribute('data-status', 'pending');
  await expect(confirmer.page.getByTestId('record-filed')).toHaveCount(0);
  await confirmer.page.getByTestId('confirm-challan').click();
  await expect(confirmer.page.getByTestId('challan-row')).toHaveAttribute(
    'data-status',
    'confirmed',
  );
  await expect(confirmer.page.getByRole('main')).toContainText('Filed');

  // The payment differs from the amount due: the recorder has to say why.
  await page.reload();
  await page.getByTestId('record-paid').click();
  await page.getByTestId('record-reference').fill('CRN-E2E-9001');
  const amount = page.getByTestId('record-amount');
  const due = await amount.inputValue();
  expect(due).not.toBe('');
  // The field selects its text a frame after it gains focus: wait for that before replacing it.
  await amount.click();
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve(null))));
  await amount.fill('1000');
  await expect(amount).toHaveValue('1000');
  await expect(page.getByTestId('record-save')).toBeDisabled();
  await expect(page.getByTestId('record-reason')).toBeVisible();
  await page
    .getByTestId('record-reason')
    .fill('Short by the rest of the month, paid with the next challan.');
  await page.getByTestId('record-save').click();
  await expect(page.getByTestId('challan-row').first()).toContainText('Paid ₹1,000.00 against');
  await expect(page.getByTestId('challan-row').first()).toHaveAttribute('data-status', 'pending');
  await open(confirmer.page, `/staff/compliance/filings/${ids().obligations.pf}`);
  await confirmer.page.getByTestId('confirm-challan').click();
  await expect(confirmer.page.getByTestId('challan-row').first()).toHaveAttribute(
    'data-status',
    'confirmed',
  );

  // The calendar shows it paid.
  await open(page, '/staff/compliance');
  await pickEntity(page);
  await page.getByRole('combobox', { name: 'Due in' }).click();
  await page.getByRole('option', { name: 'September 2026' }).click();
  await expect(
    page.getByTestId('obligation-row').filter({ hasText: 'Provident fund return and payment' }),
  ).toContainText('Paid');
  await maker.context.close();
  await confirmer.context.close();
});

test('registers are made as Excel at once and as PDF by the worker', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const maker = await session(browser, baseURL!, MAKER_STATE);
  const page = maker.page;
  await open(page, '/staff/compliance/registers');
  await pickEntity(page);
  await page.getByRole('combobox', { name: 'Month' }).click();
  await page.getByRole('option', { name: 'August 2026' }).click();
  await page.getByTestId('request-wage-xlsx').click();
  await expect(page.getByTestId('register-file')).toHaveCount(1);
  const [excel] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('download-register').first().click(),
  ]);
  expect(excel.suggestedFilename()).toBe('wage-register-2026-08.xlsx');
  await page.getByTestId('request-attendance-xlsx').click();
  await expect(page.getByTestId('register-file')).toHaveCount(2);
  await page.getByTestId('request-deductions-pdf').click();
  await expect(page.getByTestId('register-file').filter({ hasText: 'Being drawn' })).toHaveCount(1);
  await runWorkerOnce();
  await expect(page.getByTestId('register-file').filter({ hasText: 'Being drawn' })).toHaveCount(
    0,
    {
      timeout: 30_000,
    },
  );
  const [pdf] = await Promise.all([
    page.waitForEvent('download'),
    page
      .getByTestId('register-file')
      .filter({ hasText: 'PDF' })
      .getByTestId('download-register')
      .click(),
  ]);
  expect(pdf.suggestedFilename()).toBe('deductions-register-2026-08.pdf');
  expect(
    readFileSync((await pdf.path())!)
      .subarray(0, 4)
      .toString(),
  ).toBe('%PDF');
  await maker.context.close();
});

test('HR sets an owner and the reminder days; a payroll person cannot', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const confirmer = await session(browser, baseURL!, CONFIRMER_STATE);
  const maker = await session(browser, baseURL!, MAKER_STATE);
  const page = confirmer.page;
  await open(page, '/staff/compliance/settings');
  await expect(page.getByTestId('layouts')).toContainText('Not confirmed');
  // Owners: the PF obligations of this entity belong to the payroll role.
  const owners = page.getByTestId('section-owners');
  await owners.getByRole('combobox', { name: 'Legal entity' }).click();
  await page.getByRole('option', { name: new RegExp(escape(ids().entityName)) }).click();
  await owners.getByRole('combobox', { name: 'Applies to' }).click();
  await page.getByRole('option', { name: 'Provident fund return and payment' }).click();
  await owners.getByRole('combobox', { name: 'Role' }).click();
  await page.getByRole('option', { name: 'Payroll', exact: true }).click();
  await owners.getByTestId('owner-save').click();
  await expect(
    page.getByTestId('owner-row').filter({ hasText: 'Provident fund return and payment' }),
  ).toHaveCount(1);
  // Reminders: new lead days, saved and read back.
  await page.getByTestId('lead-days').fill('10, 5, 2');
  await page.getByTestId('reminders-save').click();
  await expect(page.getByText('Settings saved.')).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('lead-days')).toHaveValue('10, 5, 2');
  await page.getByTestId('lead-days').fill('7, 3, 1');
  await page.getByTestId('reminders-save').click();
  await expect(page.getByText('Settings saved.')).toBeVisible();
  // The owner shows on the calendar.
  await open(maker.page, '/staff/compliance');
  await pickEntity(maker.page);
  await maker.page.getByRole('combobox', { name: 'Due in' }).click();
  await maker.page.getByRole('option', { name: 'October 2026' }).click();
  await expect(
    maker.page
      .getByTestId('obligation-row')
      .filter({ hasText: 'Provident fund return and payment' }),
  ).toContainText('Owner: Payroll role');
  // A payroll person sees the settings but has no way to change them.
  await open(maker.page, '/staff/compliance/settings');
  await expect(maker.page.getByTestId('owner-save')).toHaveCount(0);
  await expect(maker.page.getByTestId('reminders-save')).toHaveCount(0);
  await maker.context.close();
  await confirmer.context.close();
});
