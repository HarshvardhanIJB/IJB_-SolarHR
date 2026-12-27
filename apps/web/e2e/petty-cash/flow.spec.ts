import { randomBytes } from 'node:crypto';
import { stampPng } from '@solarhr/module-expenses';
import type { BrowserContext, Page } from '@playwright/test';
import { expect, hydrated, test } from '../auth/fixtures';
import { ACCOUNTS_STATE, CUSTODIAN_STATE } from './env';
import { closePettyDb, fillFloat, openFloat, readIds } from './support';

/*
 * A site office's day told once at the project's width (1440 and 360 px): the custodian confirms the
 * opening cash, writes a voucher with a photo of the bill (by keyboard), asks to replenish it, accounts
 * approves, the custodian receives it and closes the day five hundred rupees short, and accounts reviews
 * the difference. Each width has a float of its own.
 */

test.describe.configure({ mode: 'serial' });

/** A 1x1 PNG: the bill the camera "took". Each run adds its own bytes, or it would be a duplicate. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpXWgAAAABJRU5ErkJggg==',
  'base64',
);

let floatId = '';
let code = '';

async function as(context: BrowserContext, path: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(path);
  await hydrated(page);
  return page;
}

test.beforeAll(async () => {
  const info = test.info();
  code = `EP${info.project.name.endsWith('phone') ? 'P' : 'D'}${info.retry}${Date.now()
    .toString(36)
    .slice(-4)
    .toUpperCase()}`;
  floatId = (await openFloat(readIds(), code)).floatId;
  await closePettyDb();
});

test('the custodian receives the cash and posts a voucher with a bill', async ({
  browser,
}, info) => {
  test.setTimeout(240_000);
  const context = await browser.newContext({
    storageState: CUSTODIAN_STATE,
    viewport: info.project.use.viewport ?? null,
  });
  const page = await as(context, `/staff/petty-cash/${floatId}`);
  await expect(page.getByTestId('balance')).toHaveText('₹0.00');
  // The home screen says what waits, asked for apart from the rest of the page.
  const home = await as(context, '/staff');
  await expect(home.getByTestId('petty-need-receive')).toContainText(/to confirm as received/);
  await home.close();
  await page.getByRole('tab', { name: /Waiting/ }).click();
  await page.getByRole('button', { name: 'Confirm cash received' }).click();
  await expect(page.getByTestId('balance')).toHaveText('₹10,000.00');

  await page.getByRole('link', { name: 'New voucher' }).click();
  await hydrated(page);
  await page.getByRole('textbox', { name: 'Amount' }).fill('1250');
  await page.getByRole('textbox', { name: 'Paid to' }).fill('Demo Hardware');
  await page.getByRole('textbox', { name: 'Purpose' }).fill('Cable ties for the rooftop array');
  await page.getByRole('combobox', { name: 'Expense category' }).click();
  await page.getByRole('option').first().click();
  await page.getByTestId('attach-bill').setInputFiles({
    name: 'bill.png',
    mimeType: 'image/png',
    buffer: stampPng(PNG, randomBytes(16).toString('hex')),
  });
  await expect(page.getByTestId('bill-attached')).toBeVisible();
  // Posting by keyboard.
  await page.getByRole('button', { name: 'Post voucher' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText(`Posted as ${code}/`).first()).toBeVisible();
  await expect(page.getByTestId('balance')).toHaveText('₹8,750.00');
  const row = page.getByTestId('voucher-row').filter({ hasText: 'Demo Hardware' });
  await expect(row.getByTestId('voucher-amount')).toHaveText('−₹1,250.00');

  await page.getByRole('button', { name: 'Ask to replenish' }).click();
  await expect(page.getByText('Sent for approval').first()).toBeVisible();
  await context.close();
});

test('accounts approves the replenishment and the custodian receives it', async ({
  browser,
}, info) => {
  test.setTimeout(240_000);
  const viewport = info.project.use.viewport ?? null;
  const custodian = await browser.newContext({ storageState: CUSTODIAN_STATE, viewport });
  const own = await as(custodian, `/staff/petty-cash/${floatId}`);
  await own.getByRole('tab', { name: /Waiting/ }).click();
  await own.getByTestId('waiting-replenishment').getByRole('link', { name: 'View' }).click();
  await expect(own).toHaveURL(/\/replenishments\//);
  const url = own.url();

  const accounts = await browser.newContext({ storageState: ACCOUNTS_STATE, viewport });
  const page = await as(accounts, url);
  await expect(page.getByTestId('amount')).toHaveText('₹1,250.00');
  await expect(page.getByTestId('replenishment-line')).toContainText('Demo Hardware');
  await page.getByTestId('approval').getByRole('button', { name: 'Approve' }).click();
  await expect(page.locator('main#main').getByText('Approved').first()).toBeVisible();
  await accounts.close();

  await own.reload();
  await hydrated(own);
  await own.getByRole('button', { name: 'Confirm cash received' }).click();
  await expect(own.getByText(`Cash received, voucher ${code}/`).first()).toBeVisible();
  await own.goto(`/staff/petty-cash/${floatId}`);
  await hydrated(own);
  await expect(own.getByTestId('balance')).toHaveText('₹10,000.00');
  await custodian.close();
});

test('a day closed short keeps the difference and goes to accounts', async ({ browser }, info) => {
  test.setTimeout(240_000);
  const viewport = info.project.use.viewport ?? null;
  const custodian = await browser.newContext({ storageState: CUSTODIAN_STATE, viewport });
  const own = await as(custodian, `/staff/petty-cash/${floatId}/close`);
  await expect(own.getByTestId('book')).toHaveText('₹10,000.00');
  await own.getByLabel('₹500 notes and coins').fill('19');
  await expect(own.getByTestId('counted')).toHaveText('₹9,500.00');
  await expect(own.getByTestId('difference')).toHaveText('−₹500.00');
  await expect(own.getByRole('button', { name: 'Close the day' })).toBeDisabled();
  await own.getByLabel('Why does the count differ?').fill('One five hundred rupee note is missing');
  await own.getByRole('button', { name: 'Close the day' }).click();
  await expect(
    own.getByText('Day closed. The difference goes to accounts for review.').first(),
  ).toBeVisible();
  await expect(own).toHaveURL(/\/days\//);
  await expect(own.getByTestId('difference')).toHaveText('−₹500.00');
  await expect(own.getByTestId('reason')).toContainText('note is missing');
  await expect(own.locator('main#main').getByText('Waiting for review')).toBeVisible();
  // The custodian is offered no way to approve it.
  await expect(own.getByRole('button', { name: 'Approve' })).toHaveCount(0);
  const url = own.url();

  const accounts = await browser.newContext({ storageState: ACCOUNTS_STATE, viewport });
  const page = await as(accounts, url);
  await page.getByTestId('approval').getByRole('button', { name: 'Approve' }).click();
  await expect(page.locator('main#main').getByText('Accepted').first()).toBeVisible();
  await expect(page.getByTestId('difference')).toHaveText('−₹500.00');
  await accounts.close();

  await own.goto(`/staff/petty-cash/${floatId}`);
  await hydrated(own);
  // The book is not moved to the count, and nothing more is posted today.
  await expect(own.getByTestId('balance')).toHaveText('₹10,000.00');
  await expect(
    own.getByText('Today is closed. New vouchers can be posted tomorrow.'),
  ).toBeVisible();
  await custodian.close();
});

test('discarding a voucher draft asks first: Cancel keeps it, Discard drops it', async ({
  browser,
}, info) => {
  test.setTimeout(240_000);
  // A float of its own: the one above is closed for the day.
  const own = `EC${info.project.name.endsWith('phone') ? 'P' : 'D'}${info.retry}${Date.now()
    .toString(36)
    .slice(-4)
    .toUpperCase()}`;
  const made = await openFloat(readIds(), own);
  await fillFloat(readIds(), made);
  await closePettyDb();

  const context = await browser.newContext({
    storageState: CUSTODIAN_STATE,
    viewport: info.project.use.viewport ?? null,
  });
  const page = await as(context, `/staff/petty-cash/${made.floatId}/new`);
  await page.getByRole('textbox', { name: 'Amount' }).fill('100');
  await page.getByRole('textbox', { name: 'Paid to' }).fill('Demo Draft Shop');
  await page.getByRole('textbox', { name: 'Purpose' }).fill('A draft to be discarded');
  await page.getByRole('combobox', { name: 'Expense category' }).click();
  await page.getByRole('option').first().click();
  await page.getByRole('button', { name: 'Save draft' }).click();

  await expect(page.getByTestId('balance')).toHaveText('₹9,150.00');
  await page.getByRole('tab', { name: /Waiting/ }).click();
  const draft = page.getByTestId('waiting-draft').filter({ hasText: 'Demo Draft Shop' });
  await draft.getByRole('link', { name: 'Continue' }).click();

  const discard = page.getByRole('button', { name: 'Discard' });
  const dialog = page.getByRole('alertdialog', { name: 'Discard this draft?' });
  await discard.click();
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'Paid to' })).toHaveValue('Demo Draft Shop');
  await expect(discard).toBeFocused();

  await discard.click();
  await dialog.getByRole('button', { name: 'Discard' }).click();
  await expect(page).toHaveURL(new RegExp(`/staff/petty-cash/${made.floatId}$`));
  await expect(page.getByTestId('balance')).toHaveText('₹9,150.00');
  await page.getByRole('tab', { name: /Waiting/ }).click();
  await expect(draft).toHaveCount(0);
  await context.close();
});
