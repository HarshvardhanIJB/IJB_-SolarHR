import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { APPROVER_STATE, CHETAN_STATE, IDS_FILE, MAKER_STATE, PEOPLE, VERIFIER_STATE } from './env';
import { open, session } from './helpers';
import { closeFnfDb } from './support';

/*
 * The main story in the browser: the payroll maker starts Asha's settlement from the form (she leaves
 * today), computes it again and sends it for checking; the maker cannot check what they prepared (the
 * page says why); a second payroll person checks it; an HR administrator approves it; the page then
 * says the payroll run of the leaving month pays it. Chetan, whose settlement was paid in September,
 * downloads his statement from his payslips.
 */
test.afterAll(async () => {
  await closeFnfDb();
});

const stage = (page: Page) => page.getByTestId('stage-bar');

test('a settlement is started, checked and approved by three people', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(300_000);
  const maker = await session(browser, baseURL!, MAKER_STATE);
  const page = maker.page;
  await open(page, '/staff/payroll/settlements');
  await page.getByTestId('start-settlement').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('combobox', { name: 'Person' }).click();
  await page.keyboard.type('Asha Pillai');
  await page
    .getByRole('option', { name: new RegExp(PEOPLE.asha) })
    .first()
    .click();
  await dialog.getByTestId('notice-required').fill('30');
  await dialog.getByTestId('notice-served').fill('30');
  await dialog.getByTestId('start-confirm').click();
  await page.waitForURL(/\/staff\/payroll\/settlements\/[0-9a-f-]{36}$/);
  const url = page.url();
  await expect(stage(page)).toHaveAttribute('data-status', 'draft');
  // Figures open with a reason, logged on the server.
  await expect(page.getByTestId('totals')).toHaveCount(0);
  await page.getByTestId('reveal-figures-reason').fill('Preparing the settlement');
  await page.getByTestId('reveal-figures-show').click();
  await expect(page.getByTestId('totals')).toBeVisible();
  await page.getByTestId('recompute').click();
  await expect(page.getByTestId('stale')).toHaveCount(0);
  await page.getByTestId('send').click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Send settlement' }).click();
  await expect(stage(page)).toHaveAttribute('data-status', 'verifying');
  // The maker holds the right to check but prepared this one: the page says a second person checks it.
  await expect(page.getByTestId('verify')).toHaveCount(0);
  await expect(page.getByTestId('refusal')).toContainText('second person checks it');

  const verifier = await session(browser, baseURL!, VERIFIER_STATE);
  await open(verifier.page, url.replace(baseURL!, ''));
  await expect(verifier.page.getByTestId('next-action')).toHaveAttribute('data-action', 'verify');
  await verifier.page.getByTestId('verify').click();
  await verifier.page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Verify settlement' })
    .click();
  await expect(stage(verifier.page)).toHaveAttribute('data-status', 'verified');
  await expect(verifier.page.getByTestId('approve')).toHaveCount(0);

  const approver = await session(browser, baseURL!, APPROVER_STATE);
  await open(approver.page, url.replace(baseURL!, ''));
  await expect(approver.page.getByTestId('next-action')).toHaveAttribute('data-action', 'approve');
  await approver.page.getByTestId('approve').click();
  await approver.page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Approve settlement' })
    .click();
  await expect(stage(approver.page)).toHaveAttribute('data-status', 'approved');
  await expect(approver.page.getByTestId('next-action')).toHaveAttribute('data-action', 'pay');

  await page.reload();
  await expect(page.getByTestId('trail')).toContainText('Approved');
  await Promise.all([maker.context.close(), verifier.context.close(), approver.context.close()]);
});

test('the leaver downloads his statement from his payslips', async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  const chetan = await session(browser, baseURL!, CHETAN_STATE);
  await open(chetan.page, '/staff/me/payslips');
  await expect(chetan.page.getByTestId('my-statement')).toHaveCount(1);
  const [download] = await Promise.all([
    chetan.page.waitForEvent('download'),
    chetan.page.getByTestId('my-statement-download').click(),
  ]);
  expect(download.suggestedFilename()).toBe('final-settlement-2026-09-18.pdf');
  await chetan.context.close();
});

test('an approved bonus run says who pays each person not yet paid', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(180_000);
  const { bonusRunId } = JSON.parse(readFileSync(IDS_FILE, 'utf8')) as { bonusRunId: string };
  const path = `/staff/payroll/bonus/${bonusRunId}`;
  // The payroll maker sends the run; an HR administrator approves it.
  const maker = await session(browser, baseURL!, MAKER_STATE);
  await open(maker.page, path);
  await expect(maker.page.getByTestId('bonus-unpaid')).toHaveCount(0);
  // Asha's settlement, approved above, paid her share of the year: the run is computed again first.
  await expect(maker.page.getByTestId('bonus-stale')).toBeVisible();
  await maker.page.getByTestId('bonus-compute').click();
  await expect(maker.page.getByTestId('bonus-stale')).toHaveCount(0);
  await maker.page.getByTestId('bonus-send').click();
  await expect(maker.page.getByTestId('bonus-send')).toHaveCount(0);
  const approver = await session(browser, baseURL!, APPROVER_STATE);
  await open(approver.page, path);
  await approver.page.getByTestId('bonus-approve').click();
  await expect(approver.page.getByTestId('bonus-unpaid')).toBeVisible();

  const section = approver.page.getByTestId('bonus-unpaid');
  await expect(section).toContainText('Not yet paid');
  const row = (name: string) => section.getByTestId('unpaid-row').filter({ hasText: name });
  // Bala's settlement is still a draft: it pays his bonus once it is computed again.
  await expect(row(PEOPLE.bala)).toHaveAttribute('data-action', 'compute_settlement');
  await expect(row(PEOPLE.bala)).toContainText('compute the settlement again');
  await expect(row(PEOPLE.bala).getByRole('link', { name: 'Open the settlement' })).toBeVisible();
  // Dev's settlement is being checked: it must be sent back or reopened first.
  await expect(row(PEOPLE.dev)).toHaveAttribute('data-action', 'reopen_settlement');
  await expect(row(PEOPLE.dev)).toContainText('send it back (or reopen it if approved)');
  // People staying are paid with the bonus pay month's payroll.
  await expect(row(PEOPLE.director)).toHaveAttribute('data-action', 'pay_month_run');
  await expect(row(PEOPLE.director)).toContainText('Paid with the April 2027 payroll');
  // Chetan's bonus was paid in his settlement: he is not listed.
  await expect(row(PEOPLE.chetan)).toHaveCount(0);
  // Nobody has claimed anything yet: no row names a claimant.
  await expect(section.locator('[data-testid="unpaid-row"]:not([data-claim="none"])')).toHaveCount(
    0,
  );
  await Promise.all([maker.context.close(), approver.context.close()]);
});
