import { expect, test, type Page } from '@playwright/test';
import { APPROVER_STATE, CHETAN_STATE, MAKER_STATE, PEOPLE, VERIFIER_STATE } from './env';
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
  await expect(stage(page)).toHaveAttribute('data-status', 'verifying');
  // The maker holds the right to check but prepared this one: the page says a second person checks it.
  await expect(page.getByTestId('verify')).toHaveCount(0);
  await expect(page.getByTestId('refusal')).toContainText('second person checks it');

  const verifier = await session(browser, baseURL!, VERIFIER_STATE);
  await open(verifier.page, url.replace(baseURL!, ''));
  await expect(verifier.page.getByTestId('next-action')).toHaveAttribute('data-action', 'verify');
  await verifier.page.getByTestId('verify').click();
  await expect(stage(verifier.page)).toHaveAttribute('data-status', 'verified');
  await expect(verifier.page.getByTestId('approve')).toHaveCount(0);

  const approver = await session(browser, baseURL!, APPROVER_STATE);
  await open(approver.page, url.replace(baseURL!, ''));
  await expect(approver.page.getByTestId('next-action')).toHaveAttribute('data-action', 'approve');
  await approver.page.getByTestId('approve').click();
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
