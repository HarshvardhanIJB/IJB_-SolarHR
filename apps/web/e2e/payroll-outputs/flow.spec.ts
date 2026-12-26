import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { businessDate } from '@solarhr/core';
import { financialYear } from '@solarhr/module-statutory/client';
import {
  ASHA_STATE,
  BALA_STATE,
  IDS_FILE,
  MAKER_STATE,
  PEOPLE,
  RELEASER_STATE,
  VIEWER_STATE,
} from './env';
import { pickDateAnywhere } from '../shared/pick-date';
import { open, session } from './helpers';
import { closeOutputsDb, correctBankAccount, referencesOf, runWorkerOnce, slipId } from './support';

/*
 * The story of the brief, told on screen with different people: the payroll maker makes the August bank
 * file and cannot release it; a second person releases it and anyone with the right downloads it; the
 * bank's answer is read from a file (paid for five, returned for one with the bank's reason), the
 * returned person's bank details are corrected and a new file holds only that person; once everyone is
 * paid the run is recorded as paid from the same page. The journal is blocked until every line is
 * mapped, then balances and is downloaded for Excel and Tally. The cost report matches the register. An
 * employee opens and downloads their own payslip and cannot reach a colleague's. The supplementary run
 * pays the released person, whose slip is made by the worker once it is paid.
 */
test.afterAll(async () => {
  await closeOutputsDb();
});

interface Ids {
  runs: { aug: string; sep: string; supp: string };
  persons: Record<'director' | 'head' | 'lead' | 'asha' | 'bala' | 'chetan' | 'dev', string>;
}
const ids = (): Ids => JSON.parse(readFileSync(IDS_FILE, 'utf8'));
const bank = (runId: string) => `/staff/payroll/runs/${runId}/bank`;

async function downloaded(page: Page, trigger: () => Promise<void>): Promise<string> {
  const [download] = await Promise.all([page.waitForEvent('download'), trigger()]);
  const path = await download.path();
  return readFileSync(path, 'utf8');
}

test('the maker makes the August file, a second person releases it, the bank answers, one is re-issued and the run is paid', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(420_000);
  const maker = await session(browser, baseURL!, MAKER_STATE);
  const releaser = await session(browser, baseURL!, RELEASER_STATE);
  const run = ids().runs.aug;

  // The maker makes the file for the six people payable (the held person is not in it).
  await open(maker.page, bank(run));
  // The dialog's layouts and accounts that could not be loaded are said so, with a retry, instead
  // of reading "no company bank account is set up"; the retry fills them.
  const makeRequests = ['**/api/trpc/*payrollOutputs.layouts.list*', '**/api/trpc/*bank.accounts*'];
  for (const url of makeRequests) await maker.page.route(url, (route) => route.abort());
  await maker.page.getByTestId('make-file').click();
  const makeDialog = maker.page.getByRole('dialog');
  await expect(makeDialog.getByText('This could not be loaded').first()).toBeVisible();
  for (const url of makeRequests) await maker.page.unroute(url);
  // One banner for the layouts and one for the accounts, each with its own retry.
  const retries = makeDialog.getByRole('button', { name: 'Try again' });
  await expect(retries).toHaveCount(2);
  await retries.first().click();
  await expect(retries).toHaveCount(1);
  await retries.first().click();
  await expect(makeDialog.getByText('This could not be loaded')).toHaveCount(0);
  await expect(makeDialog.getByTestId('make-file-confirm')).toBeEnabled();
  await maker.page.getByTestId('make-file-confirm').click();
  const card = maker.page.getByTestId('bank-file');
  await expect(card).toHaveCount(1);
  await expect(card).toHaveAttribute('data-status', 'generated');
  await expect(maker.page.getByTestId('file-count')).toHaveText('6');
  await expect(maker.page.getByTestId('file-hash')).toHaveText(/^[0-9a-f]{4}( [0-9a-f]{4}){3}$/);
  await expect(maker.page.getByTestId('download-file')).toHaveCount(0);

  // The maker cannot release their own file.
  await maker.page.getByTestId('release-file').click();
  await maker.page.getByRole('alertdialog').getByRole('button', { name: 'Release' }).click();
  await expect(
    maker.page.getByText('You made this request, so someone else has to approve it.'),
  ).toBeVisible();
  await expect(card).toHaveAttribute('data-status', 'generated');

  // A second person releases it, then it can be downloaded.
  await open(releaser.page, bank(run));
  await releaser.page.getByTestId('release-file').click();
  await releaser.page.getByRole('alertdialog').getByRole('button', { name: 'Release' }).click();
  await expect(releaser.page.getByTestId('bank-file')).toHaveAttribute('data-status', 'released');
  const file = await downloaded(releaser.page, () =>
    releaser.page.getByTestId('download-file').click(),
  );
  const lines = file.trim().split(/\r?\n/);
  expect(lines[0]).toBe(
    'Payment reference,Beneficiary name,Account number,IFSC,Amount,Narration,Value date',
  );
  expect(lines).toHaveLength(1 + 6 + 1);
  expect(lines.at(-1)).toMatch(/^TOTAL,6,/);
  expect(file).not.toContain(PEOPLE.dev);

  // The bank's answer: five paid, one returned with the bank's reason.
  const refs = (await referencesOf(run)).sort((a, b) => a.reference.localeCompare(b.reference));
  const answer =
    'Ref,Status,Reason,Date,Bank ref\r\n' +
    refs
      .map((r, i) =>
        r.personId === ids().persons.bala
          ? `${r.reference},RETURNED,Account closed,28/10/2026,`
          : `${r.reference},SUCCESS,,27/10/2026,UTR${i}`,
      )
      .join('\r\n') +
    '\r\n';
  const answerFile = join(tmpdir(), `solarhr-payout-answer-${process.pid}.csv`);
  writeFileSync(answerFile, answer);
  await open(releaser.page, bank(run));
  await releaser.page.getByTestId('import-response').click();
  await releaser.page.getByTestId('import-file').setInputFiles(answerFile);
  await releaser.page.getByTestId('import-preview').click();
  await expect(releaser.page.getByTestId('import-preview-result')).toContainText(
    '6 payments would be updated',
  );
  await releaser.page.getByTestId('import-commit').click();
  await expect(releaser.page.getByRole('dialog')).toHaveCount(0);
  await expect(releaser.page.getByTestId('settle-paid')).toHaveText('5');
  await expect(releaser.page.getByTestId('settle-returned')).toHaveText('1');
  const returned = releaser.page.locator('[data-testid=payment-row][data-status=returned]');
  await expect(returned).toContainText('Account closed');

  // The returned person's bank details are corrected; a new file holds only that person.
  const bala = ids().persons.bala;
  await correctBankAccount(bala, PEOPLE.bala);
  await open(maker.page, bank(run));
  await maker.page.getByLabel(`Choose ${PEOPLE.bala} for a new file`).check();
  await maker.page.getByTestId('reissue').click();
  await maker.page.getByTestId('make-file-confirm').click();
  await expect(maker.page.getByTestId('bank-file')).toHaveCount(2);
  const again = maker.page.locator('[data-testid=bank-file][data-kind=reissue]');
  await expect(again.getByTestId('file-count')).toHaveText('1');
  await open(releaser.page, bank(run));
  await releaser.page
    .locator('[data-testid=bank-file][data-kind=reissue]')
    .getByTestId('release-file')
    .click();
  await releaser.page.getByRole('alertdialog').getByRole('button', { name: 'Release' }).click();
  await expect(releaser.page.locator('[data-testid=bank-file][data-kind=reissue]')).toHaveAttribute(
    'data-status',
    'released',
  );
  const second = await downloaded(releaser.page, () =>
    releaser.page
      .locator('[data-testid=bank-file][data-kind=reissue]')
      .getByTestId('download-file')
      .click(),
  );
  expect(second.trim().split(/\r?\n/)).toHaveLength(1 + 1 + 1);
  expect(second).toContain('500077766655');
  expect(second).toContain(PEOPLE.bala);

  // The new payment is paid: with everyone accounted for the run is recorded as paid from here.
  const latest = releaser.page.locator(
    '[data-testid=payment-row][data-latest=true][data-status=sent]',
  );
  await expect(latest).toHaveCount(1);
  await latest.getByRole('button', { name: `Record the payment of ${PEOPLE.bala}` }).click();
  await pickDateAnywhere(
    releaser.page,
    releaser.page.getByRole('dialog').locator('button:has([data-date-value])'),
    '2026-10-28',
  );
  await releaser.page.getByTestId('record-confirm').click();
  await expect(releaser.page.getByTestId('settle-paid')).toHaveText('6');
  await expect(releaser.page.getByTestId('run-recorded-paid')).toBeVisible();
  await maker.context.close();
  await releaser.context.close();
});

test('the journal waits for every line to be mapped, then balances and is downloaded for Excel and Tally', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(420_000);
  const maker = await session(browser, baseURL!, MAKER_STATE);
  const run = ids().runs.aug;
  await open(maker.page, `/staff/payroll/runs/${run}/journal`);
  await expect(maker.page.getByTestId('unmapped-list')).toBeVisible();
  await expect(maker.page.getByTestId('journal-excel')).toBeDisabled();
  await maker.page.getByTestId('to-mapping').click();
  await expect(maker.page.getByTestId('needed-list')).toBeVisible();
  // Every line the run needs gets a ledger, one by one; the list shrinks as they are mapped.
  for (let guard = 0; guard < 40; guard += 1) {
    const rows = maker.page.getByTestId('needed-row');
    const count = await rows.count();
    if (count === 0) break;
    const label = (await rows.first().innerText()).split('\n')[0]!;
    await rows.first().getByRole('button').click();
    await maker.page.getByTestId('mapping-ledger').fill(`Ledger for ${label}`.slice(0, 80));
    await maker.page.getByTestId('mapping-save').click();
    await expect(maker.page.getByRole('dialog')).toHaveCount(0);
    await expect(rows).toHaveCount(count - 1);
  }
  await expect(maker.page.getByTestId('needed-row')).toHaveCount(0);
  await expect(maker.page.getByTestId('mapping-row').first()).toBeVisible();
  await open(maker.page, `/staff/payroll/runs/${run}/journal`);
  await expect(maker.page.getByTestId('journal-totals')).toContainText('Balanced');
  const debit = await maker.page.getByTestId('journal-debit').innerText();
  expect(debit).toBe(await maker.page.getByTestId('journal-credit').innerText());
  const xml = await downloaded(maker.page, () => maker.page.getByTestId('journal-tally').click());
  expect(xml).toContain('<VOUCHERTYPENAME>Journal</VOUCHERTYPENAME>');
  const [excel] = await Promise.all([
    maker.page.waitForEvent('download'),
    maker.page.getByTestId('journal-excel').click(),
  ]);
  expect(excel.suggestedFilename()).toMatch(/journal-2026-08\.xlsx$/);
  await maker.context.close();
});

test('the cost report by department matches the register', async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const maker = await session(browser, baseURL!, MAKER_STATE);
  const viewer = await session(browser, baseURL!, VIEWER_STATE);
  await open(maker.page, `/staff/payroll/runs/${ids().runs.aug}/register`);
  const gross = await maker.page.getByTestId('total-gross').innerText();
  const employer = await maker.page.getByTestId('total-employerContributions').innerText();
  await open(viewer.page, '/staff/payroll/reports');
  // The default range is the financial year so far, April of last year from January to March.
  const today = businessDate('Asia/Kolkata');
  const year = financialYear(today);
  await expect(
    viewer.page.getByLabel('From', { exact: true }).locator('[data-month-value]'),
  ).toHaveAttribute('data-month-value', year.from.slice(0, 7));
  await expect(
    viewer.page.getByLabel('To', { exact: true }).locator('[data-month-value]'),
  ).toHaveAttribute('data-month-value', today.slice(0, 7));
  // The story's runs are of 2026-27: the default range holds them while today is in that year.
  if (year.label === '2026-27') await expect(viewer.page.getByTestId('cost-table')).toBeVisible();
  await viewer.page.getByText('One run', { exact: true }).click();
  await viewer.page.getByRole('combobox', { name: 'Run' }).click();
  await viewer.page.getByRole('option', { name: /^WPY monthly payroll · August 2026$/ }).click();
  await expect(viewer.page.getByTestId('cost-total')).toContainText(gross);
  await expect(viewer.page.getByTestId('cost-total')).toContainText(employer);
  // The people with only the payroll right do not get the report at all.
  await open(maker.page, '/staff/payroll/reports');
  await expect(
    maker.page.getByText('Cost reports are for people with the cost right.'),
  ).toBeVisible();
  await maker.context.close();
  await viewer.context.close();
});

test('an employee opens and downloads their own payslip on a phone and cannot reach a colleague’s', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const asha = await session(browser, baseURL!, ASHA_STATE, { width: 360, height: 780 });
  await open(asha.page, '/staff/me/payslips');
  const slips = asha.page.getByTestId('my-payslip');
  await expect(slips).toHaveCount(2);
  await slips.filter({ hasText: 'August 2026' }).getByRole('link').first().click();
  await expect(asha.page.getByTestId('payslip-sheet')).toBeVisible();
  await expect(asha.page.getByTestId('slip-words')).toContainText('Rupees');
  const [pdf] = await Promise.all([
    asha.page.waitForEvent('download'),
    asha.page.getByTestId('slip-download').click(),
  ]);
  expect(pdf.suggestedFilename()).toMatch(/\.pdf$/);
  // A colleague's slip: by address, it is not found.
  const colleague = await slipId(ids().runs.aug, ids().persons.bala);
  await open(asha.page, `/staff/me/payslips/${colleague}`);
  await expect(asha.page.getByText('This could not be found.')).toBeVisible();
  await expect(asha.page.getByTestId('payslip-sheet')).toHaveCount(0);
  await asha.context.close();
  // And Bala sees his own two months, the second with late loss of pay.
  const bala = await session(browser, baseURL!, BALA_STATE, { width: 360, height: 780 });
  await open(bala.page, '/staff/me/payslips');
  await bala.page
    .getByTestId('my-payslip')
    .filter({ hasText: 'September 2026' })
    .getByRole('link')
    .first()
    .click();
  await expect(bala.page.getByTestId('slip-earnings')).toContainText('Late loss of pay');
  await bala.context.close();
});

test('the supplementary run pays the released person and the worker makes their slip once it is paid', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(420_000);
  const maker = await session(browser, baseURL!, MAKER_STATE);
  const releaser = await session(browser, baseURL!, RELEASER_STATE);
  const supp = ids().runs.supp;
  await open(maker.page, `/staff/payroll/runs/${supp}/payslips`);
  // Bala's award has a slip at once; the released person's waits for payment.
  await expect(maker.page.getByTestId('run-payslip')).toHaveCount(1);
  await expect(maker.page.getByTestId('run-payslips')).toContainText('Supplementary');
  await open(maker.page, bank(supp));
  await expect(maker.page.getByTestId('settle-payable')).toHaveText('2');
  await maker.page.getByTestId('make-file').click();
  await maker.page.getByTestId('make-file-confirm').click();
  await expect(maker.page.getByTestId('file-count')).toHaveText('2');
  await open(releaser.page, bank(supp));
  await releaser.page.getByTestId('release-file').click();
  await releaser.page.getByRole('alertdialog').getByRole('button', { name: 'Release' }).click();
  await expect(releaser.page.getByTestId('bank-file')).toHaveAttribute('data-status', 'released');
  for (let i = 0; i < 2; i += 1) {
    const sent = releaser.page.locator('[data-testid=payment-row][data-status=sent]');
    await sent.first().getByRole('button').click();
    await pickDateAnywhere(
      releaser.page,
      releaser.page.getByRole('dialog').locator('button:has([data-date-value])'),
      '2026-10-28',
    );
    await releaser.page.getByTestId('record-confirm').click();
    await expect(releaser.page.getByRole('dialog')).toHaveCount(0);
    await expect(releaser.page.getByTestId('settle-paid')).toHaveText(String(i + 1));
  }
  await expect(releaser.page.getByTestId('run-recorded-paid')).toBeVisible();
  await runWorkerOnce();
  await open(maker.page, `/staff/payroll/runs/${supp}/payslips`);
  await expect(maker.page.getByTestId('run-payslip')).toHaveCount(2);
  await expect(maker.page.getByTestId('run-payslips')).toContainText(PEOPLE.dev);
  await maker.context.close();
  await releaser.context.close();
});
