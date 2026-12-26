import { expect, test, type Page } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { closeOrgDb } from '../org/db';
import { signInAs } from '../org/session';
import {
  APPROVER_STATE,
  AX_IDS_FILE,
  FORMER_STATE,
  LOGINS,
  MAKER_STATE,
  PEOPLE,
  VERIFIER_STATE,
} from './env';
import { expectNoRawKeys, open, session } from './helpers';
import {
  calendarYearBonus,
  closeFnfDb,
  computeQueuedRuns,
  createAfterExitStory,
  loginIdByName,
  makeOutputs,
  payAfterExitJanuary,
  removeAfterExitData,
  type AfterExitIds,
} from './support';

/*
 * WP-39, told on screen by four people: an HR administrator approves the 2026 bonus run of a team
 * whose Dev left on 15 December 2026 (before the January 2027 pay month); once January is paid for
 * everyone else, "Not yet paid" shows Dev with the action, not a dead end. The payroll maker follows
 * it: opens a supplementary run for January, adds Dev as a former employee (the page says a
 * recovery he owes is not netted), computes and sends it; a second payroll person verifies, the HR
 * administrator approves, the maker locks and the second person records the payment. The bonus row
 * and the bonus run are then paid; the register, the bank file and the journal carry his net to the
 * paisa; Dev opens his payment advice under his own payslips. Dates are the story's own: the story
 * moves the server's clocks to 28 January 2027 and the package's cleanup puts them back, so nothing
 * here depends on today.
 */

let ids: AfterExitIds;
const bonusPath = () => `/staff/payroll/bonus/${ids.bonusRunId}`;
let runPath = '';
/** Dev's net in paise, read from his calculation; every other screen's figure is compared in paise. */
let devNet = 0n;
/** A rupee figure on screen ("₹1,166", "₹1,166.50", "1,166.00") in paise. */
const paiseOf = (text: string): bigint => {
  const m = /(−|-)?₹?\s*([\d,]+)(?:\.(\d{1,2}))?/.exec(text);
  if (!m) throw new Error(`Not a rupee figure: ${text}`);
  const value = BigInt(m[2]!.replace(/,/g, '')) * 100n + BigInt((m[3] ?? '0').padEnd(2, '0'));
  return m[1] ? -value : value;
};
const paiseIn = async (page: Page, testId: string) =>
  paiseOf(await page.getByTestId(testId).innerText());

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(900_000);
  await removeAfterExitData();
  const [a, b, c] = randomBytes(3);
  const context = await browser.newContext({
    baseURL: baseURL!,
    extraHTTPHeaders: { 'x-forwarded-for': `10.${a}.${b}.${(c! % 250) + 1}` },
  });
  // Dev signs in as a former employee (offboarding's role: own payslips, statement and letters).
  const former = await signInAs(context, baseURL!, LOGINS.former, ['former_employee']);
  await context.storageState({ path: FORMER_STATE });
  await context.close();
  ids = await createAfterExitStory({
    preparer: await loginIdByName(LOGINS.maker),
    verifier: await loginIdByName(LOGINS.verifier),
    approver: await loginIdByName(LOGINS.approver),
    former: former.id,
  });
  writeFileSync(AX_IDS_FILE, JSON.stringify(ids));
});

test.afterAll(async () => {
  // The calendar-year bonus policy is the organisation's: it exists only while this project runs.
  await calendarYearBonus(false);
  await closeFnfDb();
  await closeOrgDb();
});

const unpaid = (page: Page) => page.getByTestId('bonus-unpaid');
const devRow = (page: Page) =>
  unpaid(page).getByTestId('unpaid-row').filter({ hasText: PEOPLE.dev });

test('HR approves the bonus run; Dev, who left before the pay month, is offered a supplementary run', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(300_000);
  ids ??= JSON.parse(readFileSync(AX_IDS_FILE, 'utf8')) as AfterExitIds;
  const hr = await session(browser, baseURL!, APPROVER_STATE);
  await open(hr.page, bonusPath());
  await hr.page.getByTestId('bonus-approve').click();
  await expect(unpaid(hr.page)).toBeVisible();
  // January is not locked yet: Dev waits for it (said in words), never "cannot be paid".
  await expect(devRow(hr.page)).toHaveAttribute('data-cannot', 'after_exit_month_open');
  await expect(devRow(hr.page)).toContainText('Left before January 2027');

  // January is paid for everyone still employed; only Dev is left.
  await payAfterExitJanuary();
  await hr.page.reload();
  await expect(unpaid(hr.page).getByTestId('unpaid-row')).toHaveCount(1);
  // HR does not prepare payroll: the way forward in words, with no run, group or link.
  await expect(devRow(hr.page)).toHaveAttribute('data-cannot', 'after_exit_for_payroll');
  await expect(devRow(hr.page)).toContainText('Someone who prepares payroll adds them to it');
  await expect(devRow(hr.page).getByTestId('unpaid-start-run')).toHaveCount(0);
  await expectNoRawKeys(hr.page, 'bonus run, not yet paid (HR)');
  await hr.context.close();

  // The payroll maker sees the action and its link.
  const maker = await session(browser, baseURL!, MAKER_STATE);
  await open(maker.page, bonusPath());
  await expect(devRow(maker.page)).toHaveAttribute('data-action', 'after_exit_start_run');
  await expect(devRow(maker.page)).toContainText('payroll pays it after exit');
  await expect(devRow(maker.page).getByTestId('unpaid-start-run')).toHaveText(
    'Start the supplementary run',
  );
  await expectNoRawKeys(maker.page, 'bonus run, not yet paid (payroll)');
  await maker.context.close();
});

test('payroll opens the supplementary run from that link, adds Dev as a former employee and computes', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(300_000);
  const maker = await session(browser, baseURL!, MAKER_STATE);
  const page = maker.page;
  await open(page, bonusPath());
  const href = await devRow(page).getByTestId('unpaid-start-run').getAttribute('href');
  expect(href).toMatch(
    /^\/staff\/payroll\?new=supplementary&group=[0-9a-f-]{36}&month=2027-01&add=/,
  );
  await devRow(page).getByTestId('unpaid-start-run').click();
  await page.waitForURL(/\/staff\/payroll\?new=supplementary/);
  await page.locator('html[data-hydrated]').waitFor({ state: 'attached' });
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('Pay month').locator('[data-month-value]')).toHaveAttribute(
    'data-month-value',
    '2027-01',
  );
  await dialog.getByLabel('Name of the run').fill('Bonus after leaving');
  await page.getByTestId('open-run-confirm').click();
  await page.waitForURL(/\/staff\/payroll\/runs\/[0-9a-f-]{36}\?tab=people&add=/);
  runPath = new URL(page.url()).pathname;

  const panel = page.getByTestId('former-panel');
  await expect(panel).toContainText('Pay a former employee');
  await expect(panel).toContainText('is not taken from this payment');
  const option = panel.getByTestId('former-option').filter({ hasText: PEOPLE.dev });
  await expect(option).toContainText('Left 15 Dec 2026');
  await expect(option.getByRole('checkbox')).toBeChecked();
  await panel.getByTestId('former-add').click();
  const row = page.locator('[data-testid=person-row]:visible').filter({ hasText: PEOPLE.dev });
  await expect(row).toContainText('Paid after leaving');
  await expect(panel.getByTestId('former-none')).toBeVisible();

  await open(page, runPath);
  await page.getByTestId('compute').click();
  await expect(page.getByTestId('computing')).toBeVisible();
  await computeQueuedRuns();
  await expect(page.getByTestId('totals')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('check').filter({ hasText: 'Paid after they left' })).toBeVisible();

  // His calculation: no days, no salary; says when he left.
  await open(page, `${runPath}?tab=people`);
  await row.getByTestId('open-sheet').click();
  await expect(page.getByTestId('after-exit')).toContainText('Left on 15 Dec 2026');
  await expect(page.getByTestId('net-pay')).toBeVisible();
  // The figure counts up on screen; its final value is the copy read to screen readers.
  devNet = paiseOf((await page.getByTestId('net-pay').locator('.sr-only').textContent()) ?? '');
  expect(devNet).toBeGreaterThan(0n);
  await expectNoRawKeys(page, 'after-exit sheet');
  await maker.context.close();
});

test('three other people verify, approve and record the payment; the maker locks', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(300_000);
  const maker = await session(browser, baseURL!, MAKER_STATE);
  const ver = await session(browser, baseURL!, VERIFIER_STATE);
  const hr = await session(browser, baseURL!, APPROVER_STATE);
  await open(maker.page, runPath);
  await maker.page.getByTestId('send').click();
  await maker.page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Send for checking' })
    .click();
  await expect(maker.page.getByTestId('run-status')).toHaveText('With the verifier');

  await open(ver.page, runPath);
  await expect(ver.page.getByTestId('verify')).toBeVisible();
  // Flagged people are looked at first (on the variance tab), as in the payroll flow.
  const variance = ver.page.getByRole('tab', { name: 'Variance' });
  if ((await variance.count()) > 0) {
    await variance.click();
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
  }
  await ver.page.getByTestId('verify').click();
  await ver.page.getByRole('alertdialog').getByRole('button', { name: 'Pass to approval' }).click();
  await expect(ver.page.getByTestId('run-status')).toHaveText('With the approver');

  await open(hr.page, runPath);
  await hr.page.getByTestId('approve').click();
  await hr.page.getByRole('alertdialog').getByRole('button', { name: 'Approve' }).click();
  await expect(hr.page.getByTestId('run-status')).toHaveText('Approved');

  await open(maker.page, runPath);
  const lock = maker.page.getByTestId('lock');
  await lock.scrollIntoViewIfNeeded();
  const box = (await lock.boundingBox())!;
  await maker.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await maker.page.mouse.down();
  await expect(maker.page.getByTestId('run-status')).toHaveText('Locked', { timeout: 15_000 });
  await maker.page.mouse.up();
  await makeOutputs();

  // The bank file pays Dev his net, to the paisa.
  await open(maker.page, `${runPath}/bank`);
  await maker.page.getByTestId('make-file').click();
  await maker.page.getByTestId('make-file-confirm').click();
  await expect(maker.page.getByTestId('file-count')).toHaveText('1');
  expect(await paiseIn(maker.page, 'file-total')).toBe(devNet);

  await open(ver.page, runPath);
  await ver.page.getByTestId('pay').click();
  const pay = ver.page.getByRole('dialog');
  await pay.getByLabel('Bank reference').fill('UTR-AFTER-EXIT-1');
  await expect(ver.page.getByTestId('pay-confirm')).toBeEnabled();
  await ver.page.getByTestId('pay-confirm').click();
  await expect(ver.page.getByTestId('run-status')).toHaveText('Paid');
  await Promise.all([maker.context.close(), ver.context.close(), hr.context.close()]);
});

test('the bonus run is paid; the register and journal agree; Dev opens his payment advice', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(300_000);
  const hr = await session(browser, baseURL!, APPROVER_STATE);
  await open(hr.page, bonusPath());
  await expect(unpaid(hr.page)).toHaveCount(0);
  // The register names the supplementary run that paid him.
  await expect(
    hr.page
      .getByTestId('register-row')
      .filter({ hasText: PEOPLE.dev })
      .getByTestId('register-paid-in'),
  ).toHaveText('Paid in a supplementary run for January 2027');
  await expect(hr.page.getByText('Paid', { exact: true }).first()).toBeVisible();
  await hr.context.close();

  const maker = await session(browser, baseURL!, MAKER_STATE);
  await open(maker.page, `${runPath}/register`);
  await expect(maker.page.getByTestId('register-table')).toContainText(PEOPLE.dev);
  await expect(maker.page.getByTestId('total-net')).toBeVisible();
  expect(await paiseIn(maker.page, 'total-net')).toBe(devNet);
  await open(maker.page, `${runPath}/journal`);
  await expect(maker.page.getByTestId('journal-totals')).toBeVisible();
  const debit = await maker.page.getByTestId('journal-debit').innerText();
  expect(debit).toBe(await maker.page.getByTestId('journal-credit').innerText());
  await expect(maker.page.getByTestId('journal-table')).toContainText(
    new Intl.NumberFormat('en-IN').format(devNet / 100n),
  );
  await maker.context.close();

  const dev = await session(browser, baseURL!, FORMER_STATE);
  await open(dev.page, '/staff/me/payslips');
  await dev.page
    .getByRole('link', { name: /January 2027/ })
    .first()
    .click();
  const sheet = dev.page.getByTestId('payslip-sheet');
  await expect(sheet).toContainText('Payment advice');
  await expect(sheet).toContainText('15 Dec 2026');
  await expect(dev.page.getByTestId('slip-net')).toBeVisible();
  expect(await paiseIn(dev.page, 'slip-net')).toBe(devNet);
  await expect(dev.page.getByTestId('slip-after-exit')).toContainText('You left on 15 Dec 2026');
  await expectNoRawKeys(dev.page, 'payment advice');
  await dev.context.close();
});
