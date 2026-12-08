import { randomBytes } from 'node:crypto';
import type { Browser, Page } from '@playwright/test';
import { assetRecoveriesFor } from '@solarhr/module-assets';
import { expect, hydrated, test } from '../auth/fixtures';
import { AST_APPROVER_STATE, AST_HOLDER_STATE, AST_HR_STATE, AST_PEOPLE, AST_TAG } from './env';
import { actorById, as, closeAstDb, makeLetters, query, readEnv } from './support';

/*
 * The story: a standard kit is issued and signed for on a phone; the person asks to change their
 * address and HR approves; they are promoted, sign the letter and the timeline shows it; at exit one
 * item comes back damaged and one not at all, the recovery is approved and is there for the final
 * settlement.
 */

test.describe.configure({ mode: 'serial' });
test.setTimeout(240_000);
test.afterAll(closeAstDb);

const PHONE = { width: 360, height: 780 };
const DESKTOP = { width: 1440, height: 900 };

async function open(
  browser: Browser,
  baseURL: string,
  storageState: string,
  viewport = DESKTOP,
): Promise<Page> {
  const [a, b, c] = randomBytes(3);
  const context = await browser.newContext({
    baseURL,
    storageState,
    viewport,
    hasTouch: viewport.width < 500,
    locale: 'en-GB',
    reducedMotion: 'reduce',
    extraHTTPHeaders: { 'x-forwarded-for': `10.${a}.${b}.${(c! % 250) + 1}` },
  });
  const page = await context.newPage();
  const goto = page.goto.bind(page);
  page.goto = async (url, options) => {
    const response = await goto(url, options);
    await hydrated(page);
    return response;
  };
  return page;
}

async function choose(page: Page, label: string, option: string) {
  await page.getByRole('combobox', { name: label }).first().click();
  await page.getByRole('option', { name: option }).click();
}

async function sign(page: Page, testId: string, name: string) {
  const box = page.getByTestId(testId);
  await box.getByTestId('typed-name').fill(name);
  await box.getByTestId('sign-agree').click();
  await box.getByTestId('sign-submit').click();
}

test('a standard kit is issued and signed for on a phone', async ({ browser, baseURL }) => {
  const env = readEnv();
  const hr = await open(browser, baseURL!, AST_HR_STATE);
  await hr.goto(`/staff/assets/handovers/new?person=${env.persons.story}`);
  await expect(hr.getByTestId('handover-line')).toHaveCount(3);
  await hr.getByTestId('issue').click();
  await expect(hr.getByText('Issued and sent for signature')).toBeVisible();
  await hr.context().close();

  const phone = await open(browser, baseURL!, AST_HOLDER_STATE, PHONE);
  await phone.goto('/staff');
  await phone.getByTestId('need-asset_acknowledgement').click();
  await expect(phone.getByTestId('to-sign')).toBeVisible();
  await sign(phone, 'sign-handover', AST_PEOPLE.story);
  await expect(phone.getByTestId('to-sign')).toHaveCount(0);
  await expect(phone.getByTestId('held-item')).toHaveCount(3);
  await phone.context().close();
});

test('the person asks to change their address and HR approves', async ({ browser, baseURL }) => {
  const env = readEnv();
  const phone = await open(browser, baseURL!, AST_HOLDER_STATE, PHONE);
  await phone.goto('/staff/me');
  await phone.getByRole('link', { name: 'Ask for a change' }).click();
  await phone.getByTestId('new-change').click();
  await phone.getByTestId('change-line1').fill('21 Story Demo Road');
  await phone.getByTestId('change-pincode').fill('411052');
  await phone.getByTestId('send-change').click();
  await expect(phone.getByTestId('my-change')).toContainText('Waiting for HR');
  await phone.context().close();

  const approver = await open(browser, baseURL!, AST_APPROVER_STATE);
  await approver.goto('/staff/people/changes');
  await approver
    .getByTestId('change-request')
    .filter({ hasText: AST_PEOPLE.story })
    .getByRole('link', { name: 'Review' })
    .click();
  await expect(approver.getByTestId('before-after')).toContainText('7 Old Demo Lane');
  await expect(approver.getByTestId('before-after')).toContainText('21 Story Demo Road');
  await approver.getByTestId('approve').click();
  await expect(approver.getByText('Approved').first()).toBeVisible();
  await approver.context().close();

  const rows = await query<{ line1: string; effective_to: string | null }>(
    `select line1, effective_to from person_addresses where person_id = $1 order by effective_from`,
    [env.persons.story],
  );
  expect(rows.map((r) => r.line1)).toEqual(['7 Old Demo Lane', '21 Story Demo Road']);
  expect(rows[0]!.effective_to).not.toBeNull();
});

test('a promotion with its letter shows on the career timeline', async ({ browser, baseURL }) => {
  const env = readEnv();
  const hr = await open(browser, baseURL!, AST_HR_STATE);
  await hr.goto(`/staff/people/moves/new?person=${env.persons.story}`);
  await expect(hr.getByTestId('move-person')).toContainText(AST_PEOPLE.story);
  await hr.getByTestId('new-title').fill('Senior Quality Engineer');
  await choose(hr, 'Grade', 'L5');
  await hr.getByTestId('move-reason').fill('Took over the inspection plan');
  await hr.getByTestId('send-move').click();
  await expect(hr.getByTestId('before-after')).toContainText('Senior Quality Engineer');
  const url = hr.url();
  // The proposer is offered no decision on their own move.
  await expect(hr.getByTestId('approve')).toHaveCount(0);

  const approver = await open(browser, baseURL!, AST_APPROVER_STATE);
  await approver.goto(url);
  await approver.getByTestId('approve').click();
  await expect(approver.getByText('In effect')).toBeVisible();

  expect(await makeLetters()).toMatchObject({ failed: 0 });
  const phone = await open(browser, baseURL!, AST_HOLDER_STATE, PHONE);
  await phone.goto('/staff/me/moves');
  await expect(phone.getByTestId('my-move')).toContainText('Letter ready to sign');
  await sign(phone, 'sign-letter', AST_PEOPLE.story);
  await expect(phone.getByTestId('my-move')).toContainText('Letter acknowledged');
  await phone.context().close();

  await approver.goto(`/staff/people/${env.persons.story}?tab=job`);
  await expect(approver.getByText('Promoted: Senior Quality Engineer · L5')).toBeVisible();
  await approver.context().close();
  await hr.context().close();
});

test('at exit the recovery is approved and ready for the settlement', async ({
  browser,
  baseURL,
}) => {
  const env = readEnv();
  const hr = await open(browser, baseURL!, AST_HR_STATE);
  await hr.goto(`/staff/assets/clearance/${env.persons.story}`);
  await hr.getByTestId('start-clearance').click();
  const lines = hr.getByTestId('clearance-line');
  await expect(lines).toHaveCount(3);
  const mark = async (text: string, outcome: string) => {
    const line = lines.filter({ hasText: text });
    await line.getByRole('combobox', { name: 'What happened' }).click();
    await hr.getByRole('option', { name: outcome, exact: true }).click();
    await line.getByTestId('save-line').click();
    // The line's own badge changes once the server has the figure.
    await expect(line.getByText('Not marked')).toHaveCount(0);
  };
  await mark('Laptop', 'Returned damaged');
  await mark('Mobile phone', 'Not returned');
  await mark('Safety helmet', 'Returned');
  await hr.getByTestId('submit-clearance').click();
  await expect(hr.getByText('Sent for approval')).toBeVisible();
  await expect(hr.getByTestId('approve')).toHaveCount(0);

  const approver = await open(browser, baseURL!, AST_APPROVER_STATE);
  await approver.goto(`/staff/assets/clearance/${env.persons.story}`);
  await approver.getByTestId('approve').click();
  await expect(
    approver.getByText('The final settlement picks up the amounts below.'),
  ).toBeVisible();

  const [user] = await query<{ user_id: string }>(`select user_id from people where id = $1`, [
    env.persons.hr,
  ]);
  const recoveries = await as(await actorById(user!.user_id), (s) =>
    assetRecoveriesFor(s, { personId: env.persons.story }),
  );
  expect(recoveries.map((r) => r.outcome).sort()).toEqual(['not_returned', 'returned_damaged']);
  // Both bought 12 months ago (demo policy).
  // Laptop ₹60,000, straight line over 36 months down to 10% (₹6,000):
  //   60,000 − (60,000 − 6,000) × 12/36 = 42,000; returned damaged takes 50% = ₹21,000.
  // Phone ₹20,000, declining balance 40% a year: 20,000 × 60% = 12,000; not returned takes 100%.
  // Helmet returned: nothing. Total ₹33,000.
  expect(Object.fromEntries(recoveries.map((r) => [r.outcome, r.amountPaise]))).toEqual({
    returned_damaged: 2_100_000n,
    not_returned: 1_200_000n,
  });
  await expect(approver.getByTestId('clearance-total')).toHaveText('₹33,000');
  const shown = approver.getByTestId('clearance-line');
  const laptop = shown.filter({ hasText: 'Laptop' });
  for (const fact of ['Returned damaged', '₹21,000', '₹60,000 · 12 months old · 50% of ₹42,000'])
    await expect(laptop).toContainText(fact);
  const mobile = shown.filter({ hasText: 'Mobile phone' });
  for (const fact of ['Not returned', '₹12,000', '₹20,000 · 12 months old · 100% of ₹12,000'])
    await expect(mobile).toContainText(fact);
  await expect(shown.filter({ hasText: 'Safety helmet' })).toContainText('₹0');
  const status = await query<{ status: string }>(
    `select a.status from assets a join asset_holdings h on h.asset_id = a.id
      where h.person_id = $1 and a.tag like $2 order by a.tag`,
    [env.persons.story, `${AST_TAG}%`],
  );
  expect(status.map((r) => r.status).sort()).toEqual(['lost', 'under_repair']);
  await approver.context().close();
  await hr.context().close();
});
