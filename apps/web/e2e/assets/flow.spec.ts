import { randomBytes } from 'node:crypto';
import type { Browser, Page } from '@playwright/test';
import { assetRecoveriesFor } from '@solarhr/module-assets';
import { expect, hydrated, test } from '../auth/fixtures';
import {
  AST_APPROVER_STATE,
  AST_HOLDER_STATE,
  AST_HR_STATE,
  AST_PEOPLE,
  AST_SCREENS_STATE,
  AST_TAG,
} from './env';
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

  // If only the person concerned could approve it, the screen says so and offers the way out. The
  // demo has other approvers, so the engine's answer is altered on its way to the screen (that the
  // engine gives this answer is a database test).
  const warning = hr.getByTestId('no-other-approver');
  await expect(warning).toHaveCount(0);
  const detail = (url: URL) => url.pathname.includes('approvals.request.get');
  await hr.route(detail, async (route) => {
    const response = await route.fetch();
    const body = await response.text();
    await route.fulfill({
      response,
      body: body.replace('"noOtherApprover":false', '"noOtherApprover":true'),
    });
  });
  await hr.reload();
  await expect(warning).toContainText('No one else can approve this');
  await expect(warning.getByRole('button', { name: 'Take it back' })).toBeVisible();
  await hr.unroute(detail);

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

test('a change overtaken by HR is not applied; sent back and sent again, it is', async ({
  browser,
  baseURL,
}) => {
  const env = readEnv();
  // Someone in HR corrects the address while Sia's own request is still waiting.
  await query(
    `update person_addresses set line1 = '5 Corrected Demo Road'
      where person_id = $1 and kind = 'current' and effective_to is null`,
    [env.persons.screens],
  );
  const approver = await open(browser, baseURL!, AST_APPROVER_STATE);
  await approver.goto(`/staff/people/changes/${env.screens.changeId}`);
  await expect(approver.getByText('The record changed after this was asked')).toBeVisible();
  await expect(approver.getByTestId('on-record-now')).toContainText('5 Corrected Demo Road');
  await approver.getByTestId('approve').click();
  await expect(
    approver.getByText('The record changed after this was asked. Send it back or reject it.'),
  ).toBeVisible();
  await approver.getByRole('button', { name: 'Send back' }).click();
  await approver.getByRole('dialog').getByRole('textbox').fill('Please check the street again');
  await approver.getByRole('dialog').getByRole('button', { name: 'Send back' }).click();
  await expect(approver.getByText('Sent back').first()).toBeVisible();

  const mine = await open(browser, baseURL!, AST_SCREENS_STATE, PHONE);
  await mine.goto('/staff/me/changes');
  await expect(mine.getByTestId('my-change')).toContainText('HR: Please check the street again');
  await mine.getByRole('button', { name: 'Send again' }).click();
  await expect(mine.getByTestId('my-change')).toContainText('Waiting for HR');
  await mine.context().close();

  await approver.goto(`/staff/people/changes/${env.screens.changeId}`);
  await expect(approver.getByTestId('before-after')).toContainText('5 Corrected Demo Road');
  await expect(approver.getByText('The record changed after this was asked')).toHaveCount(0);
  await approver.getByTestId('approve').click();
  await expect(approver.getByText('Approved').first()).toBeVisible();
  await approver.context().close();
});

test('writing off a held laptop decides what is recovered from its holder', async ({
  browser,
  baseURL,
}) => {
  const env = readEnv();
  const hr = await open(browser, baseURL!, AST_HR_STATE);
  await hr.goto(`/staff/assets/${env.screens.assetId}`);
  await hr.getByRole('button', { name: 'Write off as lost' }).click();
  const dialog = hr.getByRole('dialog');
  // Laptop ₹60,000, 12 months old: 60,000 − 54,000 × 12/36 = ₹42,000; not returned takes all of it.
  await expect(dialog.getByRole('textbox', { name: 'To recover from the holder' })).toHaveValue(
    '42,000',
  );
  await dialog
    .getByRole('textbox', { name: 'Reason', exact: true })
    .fill('Lost on the way to site');
  await dialog.getByRole('button', { name: 'Write off as lost' }).click();
  await expect(hr.getByText('Waiting for approval: Lost')).toBeVisible();
  await hr.context().close();

  const [writeOff] = await query<{ id: string }>(
    `select id from asset_write_offs where asset_id = $1 and status = 'pending'`,
    [env.screens.assetId],
  );
  const approver = await open(browser, baseURL!, AST_APPROVER_STATE);
  await approver.goto(`/staff/assets/write-offs/${writeOff!.id}`);
  await expect(approver.getByTestId('write-off-recovery')).toHaveText(
    'To recover from the holder: ₹42,000',
  );
  await approver.getByTestId('approve').click();
  // The page shows the asset's new status once the decision has been applied.
  await expect(approver.getByTestId('approve')).toHaveCount(0);
  await expect(approver.getByTestId('write-off-recovery')).toHaveCount(0);
  const lines = await query<{ final_paise: string }>(
    `select l.final_paise::text from asset_clearance_lines l
       join asset_clearances c on c.id = l.clearance_id
      where c.person_id = $1 and c.status = 'approved'`,
    [env.persons.screens],
  );
  expect(lines.map((l) => l.final_paise)).toEqual(['4200000']);
  await approver.context().close();
});
