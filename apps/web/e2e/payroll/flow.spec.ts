import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import {
  GROUP_NAME,
  IDS_FILE,
  APPROVER_STATE,
  PAYER_STATE,
  PEOPLE,
  PREPARER_STATE,
  VERIFIER_STATE,
} from './env';
import { refreshInBackground } from '../shared/refresh';
import { expectNoRawKeys, open, session } from './helpers';
import { closePayrollDb, computeQueued } from './support';

/*
 * The story, told on screen by four people (a preparer, a verifier, an approver and a person who records
 * payments), each in a browser session of their own: October 2026 is opened, its gaps are fixed (a
 * one-off earning approved by someone else), computed in the worker's job, read (the people, the change
 * from September, a calculation sheet with tax), sent for checking, verified after the flagged changes are
 * marked as looked at, approved, locked by holding a button and paid; the attendance period is then
 * refused a reopening. The September supplementary run is then taken as far as the verifier, where the
 * keyboard test continues. The server's clock is fixed on 28 October 2026.
 */
test.describe.configure({ mode: 'serial' });
test.afterAll(async () => {
  await closePayrollDb();
});

interface Ids {
  runs: { aug: string; sep: string; supp: string };
  periods: { oct: string };
  persons: Record<string, string>;
}
const ids = (): Ids => JSON.parse(readFileSync(IDS_FILE, 'utf8'));

let octRunId = '';

async function approveFirst(page: Page) {
  const bar = page.getByRole('button', { name: 'Approve', exact: true }).first();
  await expect(bar).toBeVisible();
  await bar.click();
}

test('the preparer opens October, fixes the gaps and calculates', async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const prep = await session(browser, baseURL!, PREPARER_STATE);
  const appr = await session(browser, baseURL!, APPROVER_STATE);
  const page = prep.page;
  await open(page, '/staff/payroll');
  await page.getByTestId('open-run').click();
  await page.getByRole('combobox', { name: 'Pay group' }).click();
  await page.getByRole('option', { name: GROUP_NAME }).click();
  await page.getByTestId('open-run-confirm').click();
  await expect(page).toHaveURL(/\/staff\/payroll\/runs\/[0-9a-f-]{36}/);
  octRunId = page.url().split('/runs/')[1]!.split(/[?#]/)[0]!;
  await expect(page.getByTestId('stage').first()).toHaveAttribute('data-state', 'current');
  await expect(page.getByTestId('check').filter({ hasText: 'Not calculated yet' })).toBeVisible();

  // A one-off earning, asked for by the preparer and approved by somebody else.
  await page.getByRole('tab', { name: 'Adjustments and holds' }).click();
  await page.getByTestId('add-adjustment').click();
  await page.getByRole('dialog').getByLabel('Amount').fill('2500');
  await page.getByRole('dialog').getByLabel('Reason').fill('Attendance award for September.');
  await page.getByTestId('adjustment-send').click();
  await expect(page.getByTestId('adjustment')).toHaveCount(1);
  await expect(page.getByTestId('adjustment')).toContainText('Waiting for approval');
  await expect(page.getByTestId('maker-cannot-approve')).toBeVisible();
  await page.getByRole('tab', { name: 'Overview' }).click();
  await expect(
    page.getByTestId('check').filter({ hasText: 'waiting for approval' }).first(),
  ).toBeVisible();

  await open(appr.page, `/staff/payroll/runs/${octRunId}?tab=adjustments`);
  await approveFirst(appr.page);
  await expect(appr.page.getByTestId('adjustment')).toContainText('Approved');

  // Calculate: the job runs in the worker; the screen shows the progress and then the figures.
  await open(page, `/staff/payroll/runs/${octRunId}`);
  await expect(page.getByTestId('check').filter({ hasText: 'waiting for approval' })).toHaveCount(
    0,
  );
  await page.getByTestId('compute').click();
  await expect(page.getByTestId('computing')).toBeVisible();
  await computeQueued();
  await expect(page.getByTestId('totals')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('stale-reasons')).toHaveCount(0);
  await expectNoRawKeys(page, 'run overview');
  await prep.context.close();
  await appr.context.close();
});

test('the people, the change from September and a calculation sheet explain the pay', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(180_000);
  const prep = await session(browser, baseURL!, PREPARER_STATE);
  const page = prep.page;
  await open(page, `/staff/payroll/runs/${octRunId}?tab=people`);
  const rows = page.locator('[data-testid=person-row]:visible');
  await expect(rows).toHaveCount(7);
  await expect(rows.filter({ hasText: PEOPLE.asha })).not.toContainText('Loss of pay');
  await expect(rows.filter({ hasText: PEOPLE.chetan })).not.toContainText('Joined');

  await open(page, `/staff/payroll/runs/${octRunId}?tab=variance`);
  await expect(page.getByTestId('variance')).toContainText('Compared with the September 2026 run');
  await expect(page.getByTestId('variance-row')).toHaveCount(7);
  // Asha was paid for a month with a day lost to absence in August and none since: no loss of pay now.
  const asha = page.getByTestId('variance-row').filter({ hasText: PEOPLE.asha });
  await expect(asha).toBeVisible();

  // The director's sheet: pay, tax and how it was worked out.
  await open(page, `/staff/payroll/runs/${octRunId}/people/${ids().persons.director}`);
  await expect(page.getByTestId('net-pay')).toBeVisible();
  const basic = page
    .getByTestId('line')
    .filter({ hasText: /^Basic/ })
    .first();
  await basic.getByTestId('line-toggle').click();
  await expect(basic.getByTestId('line-detail')).toContainText('Paid for 31 of 31 days');
  await page.getByRole('tab', { name: 'Income tax' }).click();
  await expect(page.getByTestId('tax-sheet')).toContainText('Deducted this month');
  await expect(page.getByTestId('regime-compare')).toContainText('Tax for the year');
  await expectNoRawKeys(page, 'calculation sheet');
  await prep.context.close();
});

test('another person verifies after marking the flagged changes as looked at, a third approves', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const prep = await session(browser, baseURL!, PREPARER_STATE);
  const ver = await session(browser, baseURL!, VERIFIER_STATE);
  const appr = await session(browser, baseURL!, APPROVER_STATE);
  await open(prep.page, `/staff/payroll/runs/${octRunId}`);
  await expect(prep.page.getByTestId('send')).toBeEnabled();
  await prep.page.getByTestId('send').click();
  await prep.page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Send for checking' })
    .click();
  await expect(prep.page.getByTestId('run-status')).toHaveText('With the verifier');
  await expect(
    prep.page.getByText('You sent this run for checking, so someone else verifies it.'),
  ).toBeVisible();

  await open(ver.page, `/staff/payroll/runs/${octRunId}`);
  await expect(ver.page.getByTestId('verify')).toBeVisible();
  // Flagged people must be looked at first.
  await ver.page.getByRole('tab', { name: 'Variance' }).click();
  await expect(ver.page.getByTestId('variance-row')).toHaveCount(7);
  // When someone is flagged the run cannot go on until they are marked as looked at.
  const markAll = ver.page.getByTestId('mark-all');
  if ((await markAll.count()) > 0) {
    await markAll.click();
    await ver.page
      .getByRole('alertdialog')
      .getByRole('button', { name: 'Mark all as looked at' })
      .click();
    await expect(markAll).toHaveCount(0);
  }
  await ver.page.getByRole('tab', { name: 'Overview' }).click();
  await ver.page.getByTestId('verify').click();
  await ver.page.getByRole('alertdialog').getByRole('button', { name: 'Pass to approval' }).click();
  await expect(ver.page.getByTestId('run-status')).toHaveText('With the approver');
  await expect(
    ver.page.getByText('You verified this run, so someone else approves it.'),
  ).toBeVisible();

  await open(appr.page, `/staff/payroll/runs/${octRunId}`);
  await appr.page.getByTestId('approve').click();
  await appr.page.getByRole('alertdialog').getByRole('button', { name: 'Approve' }).click();
  await expect(appr.page.getByTestId('run-status')).toHaveText('Approved');
  await expect(
    appr.page.getByText('You approved this run, so someone else locks it.'),
  ).toBeVisible();
  await prep.context.close();
  await ver.context.close();
  await appr.context.close();
});

test('the preparer locks by holding a button, someone else records the payment, the period cannot be reopened', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const prep = await session(browser, baseURL!, PREPARER_STATE);
  const payer = await session(browser, baseURL!, PAYER_STATE);
  const appr = await session(browser, baseURL!, APPROVER_STATE);
  const page = prep.page;
  await open(page, `/staff/payroll/runs/${octRunId}`);
  const lock = page.getByTestId('lock');
  await lock.scrollIntoViewIfNeeded();
  const box = (await lock.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  // A short press does nothing.
  await page.mouse.down();
  await page.waitForTimeout(300);
  await page.mouse.up();
  await expect(page.getByTestId('run-status')).toHaveText('Approved');
  // Holding it does.
  await page.mouse.down();
  await expect(page.getByTestId('run-status')).toHaveText('Locked', { timeout: 15_000 });
  await page.mouse.up();
  await expect(page.getByText('This run is locked: its figures cannot change.')).toBeVisible();
  await expect(
    page.getByText('You locked this run, so someone else records the payment.'),
  ).toBeVisible();

  await open(payer.page, `/staff/payroll/runs/${octRunId}`);
  // Today's date cannot be read: the dialog says so with a retry, fills in no date, and the payment
  // cannot be confirmed; the retry brings the date and the button becomes available.
  const clockRequest = '**/api/trpc/*payrollRun.clock*';
  await payer.page.route(clockRequest, (route) => route.abort());
  await payer.page.getByTestId('pay').click();
  const payDialog = payer.page.getByRole('dialog');
  await expect(payDialog.getByText('This could not be loaded')).toBeVisible();
  await expect(payDialog.getByTestId('pay-date')).toHaveCount(0);
  await payDialog.getByLabel('Bank reference').fill('UTR-FLOW-0001');
  await expect(payer.page.getByTestId('pay-confirm')).toBeDisabled();
  await payer.page.unroute(clockRequest);
  await payDialog.getByRole('button', { name: 'Try again' }).click();
  await expect(payDialog.getByText('This could not be loaded')).toHaveCount(0);
  await expect(payDialog.getByTestId('pay-date').locator('[data-date-value]')).toHaveAttribute(
    'data-date-value',
    /^\d{4}-\d{2}-\d{2}$/,
  );
  await expect(payer.page.getByTestId('pay-confirm')).toBeEnabled();
  // A refresh that fails later keeps the date on screen and says so above it.
  await payer.page.route(clockRequest, (route) => route.abort());
  await refreshInBackground(payer.page);
  await expect(payDialog.getByText('This could not be loaded')).toBeVisible();
  await expect(payDialog.getByTestId('pay-date').locator('[data-date-value]')).toHaveAttribute(
    'data-date-value',
    /^\d{4}-\d{2}-\d{2}$/,
  );
  await expect(payer.page.getByTestId('pay-confirm')).toBeEnabled();
  await payer.page.unroute(clockRequest);
  await payDialog.getByRole('button', { name: 'Try again' }).click();
  await expect(payDialog.getByText('This could not be loaded')).toHaveCount(0);
  await payer.page.getByTestId('pay-confirm').click();
  await expect(payer.page.getByTestId('paid-panel')).toBeVisible();
  await expect(payer.page.getByTestId('run-status')).toHaveText('Paid');
  await expectNoRawKeys(payer.page, 'paid run');

  // Payroll has used October's payable days: the attendance period is now refused a reopening.
  await open(appr.page, `/staff/attendance/periods/${ids().periods.oct}/close`);
  await expect(appr.page.getByTestId('payroll-runs')).toContainText('October 2026');
  await appr.page.getByTestId('request-reopen').click();
  await appr.page.getByRole('dialog').getByRole('textbox').fill('A correction after payroll.');
  await appr.page.getByRole('dialog').getByRole('button', { name: 'Ask to reopen' }).click();
  await expect(appr.page.getByText('Payroll has already used these payable days')).toBeVisible();
  await prep.context.close();
  await payer.context.close();
  await appr.context.close();
});

test('September’s supplementary run releases the held pay and goes as far as the verifier', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const prep = await session(browser, baseURL!, PREPARER_STATE);
  const appr = await session(browser, baseURL!, APPROVER_STATE);
  const supp = ids().runs.supp;
  await open(appr.page, `/staff/payroll/runs/${supp}?tab=adjustments`);
  await approveFirst(appr.page);
  await expect(appr.page.getByTestId('adjustment')).toContainText('Approved');

  const page = prep.page;
  await open(page, `/staff/payroll/runs/${supp}`);
  await page.getByTestId('compute').click();
  await expect(page.getByTestId('computing')).toBeVisible();
  await computeQueued();
  await expect(page.getByTestId('totals')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('tile-released')).toBeVisible();
  await page.getByRole('tab', { name: 'People' }).click();
  const dev = page.locator('[data-testid=person-row]:visible').filter({ hasText: PEOPLE.dev });
  await expect(dev).toContainText('Releases held pay');
  await page.getByRole('tab', { name: 'Overview' }).click();
  await page.getByTestId('send').click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Send for checking' }).click();
  await expect(page.getByTestId('run-status')).toHaveText('With the verifier');
  await prep.context.close();
  await appr.context.close();
});
