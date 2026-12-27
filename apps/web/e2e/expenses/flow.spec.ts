import { randomBytes } from 'node:crypto';
import { stampPng } from '@solarhr/module-expenses';
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import {
  ASHA_STATE,
  FINANCE_STATE,
  HR_STATE,
  LEAD_STATE,
  PAYER_STATE,
  VERIFIER_STATE,
} from './env';
import { open, session } from './helpers';
import {
  billPng,
  closeExpensesDb,
  makeQueuedVouchers,
  readIds,
  runAugustPayroll,
  sql,
} from './support';

/*
 * The story of the brief, told on screen with different people. Asha files a claim with three bills on
 * a phone, one over her grade's limit; the verifier reduces that line; her manager and then finance
 * approve; neither she, nor the verifier, nor the approver can take the next person's step on it. The
 * claim is paid with salary (it reaches the August payroll run as its own lines); another is paid
 * separately. Her manager raises an emergency claim for a colleague: it takes the fast track, is paid
 * before its bill files are in and stays flagged until they are checked. The voucher prints; the Tally
 * file and the dashboard agree with what was paid, to the paisa.
 */
test.afterAll(async () => {
  await closeExpensesDb();
});

const PHONE = { width: 360, height: 780 };
const rupees = (paise: bigint): string => {
  const digits = (paise / 100n).toString();
  const grouped =
    digits.length <= 3
      ? digits
      : `${digits.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${digits.slice(-3)}`;
  return `₹${grouped}.${(paise % 100n).toString().padStart(2, '0')}`;
};

const state: {
  claim: string;
  serial: string;
  emergency: string;
  emergencySerial: string;
  run: string;
} = {
  claim: '',
  serial: '',
  emergency: '',
  emergencySerial: '',
  run: '',
};

async function addBillOnScreen(
  page: Page,
  input: { category: string; vendor: string; what: string; amount: string; file?: boolean },
) {
  const form = page.getByTestId('bill-form');
  if (!(await form.isVisible())) await page.getByTestId('add-bill').click();
  await expect(form).toBeVisible();
  if (input.file !== false) {
    await form
      .locator('input[type=file]')
      .first()
      .setInputFiles({
        name: 'bill.png',
        mimeType: 'image/png',
        // Bytes of its own each time: the same picture twice is a bill claimed twice.
        buffer: stampPng(billPng(3), randomBytes(8).toString('hex')),
      });
    await expect(page.getByTestId('bill-file-name')).toHaveText('bill.png');
  }
  await form.getByRole('combobox', { name: 'Category' }).click();
  await page.getByRole('option', { name: input.category, exact: true }).click();
  await form.getByLabel('Shop or vendor').fill(input.vendor);
  await form.getByLabel('What it was for').fill(input.what);
  await form.getByLabel('Amount on the bill').fill(input.amount);
  return form;
}

test('the claim is filed on a phone, checked, approved by two people, paid with salary and seen at every step', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(600_000);
  const ids = readIds();
  const asha = await session(browser, baseURL!, ASHA_STATE, PHONE);

  await test.step('Asha files three bills on her phone, one over its limit', async () => {
    await open(asha.page, '/staff/me/claims');
    await asha.page.getByTestId('new-claim').click();
    await asha.page.getByTestId('claim-purpose').fill('Site visit to Demo Site Alpha');
    await asha.page.getByRole('button', { name: 'Continue' }).click();
    await expect(asha.page.getByTestId('wizard-bills')).toBeVisible();

    const first = await addBillOnScreen(asha.page, {
      category: 'Local travel',
      vendor: 'Demo Cabs',
      what: 'Cab to the site',
      amount: '1200',
    });
    await expect(first.getByTestId('limits-hint')).toContainText('Limit for one bill: ₹1,500.00');
    await first.getByRole('button', { name: 'Add this bill' }).click();
    await expect(asha.page.getByTestId('wizard-bill')).toHaveCount(1);

    await asha.page.getByTestId('add-bill').click();
    const second = await addBillOnScreen(asha.page, {
      category: 'Meals',
      vendor: 'Demo Cafe',
      what: 'Team lunch at the site',
      amount: '1450',
    });
    // The limit is in view while she types, and says what happens when she goes over it.
    await expect(second.getByTestId('limits-hint')).toContainText('Limit for one bill: ₹1,000.00');
    await expect(second.getByText('Over the limit of ₹1,000.00 for one bill')).toBeVisible();
    await second.getByRole('button', { name: 'Add this bill' }).click();
    await expect(asha.page.getByTestId('wizard-bill')).toHaveCount(2);
    await expect(
      asha.page.locator('[data-flag="over_bill_limit"][data-action="exception"]'),
    ).toContainText('needs an exception approval');

    await asha.page.getByTestId('add-bill').click();
    const third = await addBillOnScreen(asha.page, {
      category: 'Lodging',
      vendor: 'Demo Lodge',
      what: 'One night near the site',
      amount: '6000',
    });
    await third.getByRole('button', { name: 'Add this bill' }).click();
    await expect(asha.page.getByTestId('wizard-bill')).toHaveCount(3);
    await expect(asha.page.getByTestId('summary-total')).toHaveText('₹8,650.00');

    await asha.page.getByRole('button', { name: 'Review the claim' }).click();
    await expect(asha.page.getByTestId('wizard-review')).toBeVisible();
    await expect(asha.page.getByText('1 line is over its limit')).toBeVisible();
    await expect(asha.page.getByTestId('review-total')).toHaveText('₹8,650.00');
    await asha.page.getByRole('button', { name: 'Submit the claim' }).click();
    await expect(asha.page.getByTestId('claim-status')).toHaveText('With the verifier');
    state.claim = asha.page.url().split('/').pop()!;
    state.serial = (await asha.page.getByRole('heading', { level: 1 }).innerText()).trim();
    expect(state.serial).toMatch(/^WPE-EXP-26-27-\d{5}$/);
  });

  await test.step('the claimant is refused at the desk; the verifier reduces the meal line', async () => {
    await open(asha.page, `/staff/expenses/verify/${state.claim}`);
    await expect(asha.page.getByText('You cannot check this claim')).toBeVisible();
    await expect(asha.page.getByTestId('accept-line')).toBeDisabled();

    const verifier = await session(browser, baseURL!, VERIFIER_STATE);
    await open(verifier.page, '/staff/expenses/verify');
    await verifier.page.getByRole('row', { name: new RegExp(state.serial) }).click();
    await expect(verifier.page.getByTestId('desk')).toBeVisible();
    await expect(verifier.page.getByTestId('desk-file').locator('img')).toBeVisible();
    // Line 1: A accepts (keyboard); line 2: reduce with a reason; line 3: accept with the button.
    await verifier.page.keyboard.press('a');
    await expect(verifier.page.locator('[data-testid="desk-line"][data-line="1"]')).toHaveAttribute(
      'data-status',
      'accepted',
    );
    await expect(verifier.page.getByTestId('desk-amount')).toHaveText('₹1,450.00');
    await verifier.page.getByTestId('reduce-line').click();
    await verifier.page.getByLabel('Amount to accept').fill('1000');
    await expect(verifier.page.getByLabel('Amount to accept')).toHaveValue('1000');
    await verifier.page.getByLabel('Reason').fill('Policy allows ₹1,000 a meal.');
    await verifier.page.getByTestId('confirm-decision').click();
    await expect(verifier.page.locator('[data-testid="desk-line"][data-line="2"]')).toHaveAttribute(
      'data-status',
      'reduced',
    );
    await expect(verifier.page.getByTestId('desk-amount')).toHaveText('₹6,000.00');
    await verifier.page.getByTestId('accept-line').click();
    await expect(verifier.page.locator('[data-testid="desk-line"][data-line="3"]')).toHaveAttribute(
      'data-status',
      'accepted',
    );
    await expect(verifier.page.getByTestId('desk-totals')).toContainText(
      'accepted so far ₹8,200.00',
    );
    await verifier.page.getByTestId('finish-verification').click();
    await expect(verifier.page).toHaveURL(/\/staff\/expenses\/verify$/);

    // The verifier cannot approve the claim they checked: there is no decision for them on it.
    await open(verifier.page, `/staff/expenses/claims/${state.claim}`);
    await expect(verifier.page.getByTestId('claim-status')).toHaveText('With approvers');
    await expect(verifier.page.getByRole('button', { name: 'Approve' })).toHaveCount(0);
    await verifier.context.close();
  });

  await test.step('Asha sees the difference and the steps so far; she has no decision on her own claim', async () => {
    await open(asha.page, `/staff/me/claims/${state.claim}`);
    await expect(asha.page.getByTestId('claim-status')).toHaveText('With approvers');
    await expect(asha.page.getByTestId('line-difference')).toHaveText(
      'Accepted ₹1,000.00 of ₹1,450.00.',
    );
    await expect(asha.page.getByTestId('line-note')).toContainText('Policy allows ₹1,000 a meal.');
    const trail = asha.page.getByTestId('claim-trail');
    await expect(trail).toContainText('Submitted with 3 bills');
    await expect(trail).toContainText('Bill 2 reduced from ₹1,450.00 to ₹1,000.00');
    await expect(trail).toContainText('Checked: ₹8,200.00 accepted of ₹8,650.00');
    await expect(asha.page.getByRole('button', { name: 'Approve' })).toHaveCount(0);
    // Reporting manager, then finance (the amount is over the policy's threshold); the exception went with the reduction.
    await expect(asha.page.getByText('Reporting manager')).toBeVisible();
    await expect(asha.page.getByText('Finance approval')).toBeVisible();
    await expect(asha.page.getByText('HR exception approval')).toHaveCount(0);
  });

  await test.step('her manager approves, then finance', async () => {
    for (const [state_, who] of [
      [LEAD_STATE, 'manager'],
      [FINANCE_STATE, 'finance'],
    ] as const) {
      const s = await session(browser, baseURL!, state_);
      await open(s.page, `/staff/expenses/claims/${state.claim}`);
      await s.page.getByRole('button', { name: 'Approve' }).click();
      await expect(s.page.getByRole('button', { name: 'Approve' }), who).toHaveCount(0);
      await s.context.close();
    }
    await open(asha.page, `/staff/me/claims/${state.claim}`);
    await expect(asha.page.getByTestId('claim-status')).toHaveText('Approved');
  });

  await test.step('finance, who approved it, is refused when they try to pay it', async () => {
    const finance = await session(browser, baseURL!, FINANCE_STATE);
    await open(finance.page, '/staff/expenses/payments');
    const row = finance.page.getByRole('row', { name: new RegExp(state.serial) });
    await row.getByRole('combobox').click();
    await finance.page.getByRole('option', { name: 'With salary' }).click();
    await expect(
      finance.page.getByText('The person who approved a claim does not pay it.'),
    ).toBeVisible();
    await finance.context.close();
  });

  await test.step('the payer marks the originals and sets it to be paid with salary; pays the other claim separately', async () => {
    const payer = await session(browser, baseURL!, PAYER_STATE);
    await open(payer.page, '/staff/expenses/payments');
    const row = payer.page.getByRole('row', { name: new RegExp(state.serial) });
    await expect(row).toContainText('₹8,200.00');
    await expect(row).toContainText('₹1,000.00'); // the taxable part: the meal
    await row.getByTestId('mark-originals').click();
    await payer.page.getByTestId('confirm-originals').click();
    await expect(row.getByText('Received')).toBeVisible();
    await row.getByRole('combobox').click();
    await payer.page.getByRole('option', { name: 'With salary' }).click();
    await expect(row.getByRole('combobox')).toContainText('With salary');

    const other = payer.page.getByRole('row', { name: /Bala Menon/ });
    await other.getByRole('checkbox').check();
    await payer.page.getByTestId('pay-selected').click();
    await payer.page.getByTestId('payment-reference').fill('UTR-DEMO-EXP-0003');
    await payer.page.getByTestId('confirm-payment').click();
    await expect(payer.page.getByText(/1 claim paid: ₹1,400\.00/)).toBeVisible();
    await expect(payer.page.getByRole('row', { name: /Bala Menon/ })).toHaveCount(0);
    await payer.context.close();
  });

  await test.step('the payroll run carries the claim as its own lines and pays it', async () => {
    state.run = await runAugustPayroll(ids);
    const payer = await session(browser, baseURL!, PAYER_STATE);
    await open(payer.page, `/staff/payroll/runs/${state.run}/people/${ids.persons.asha}`);
    const lines = payer.page.getByTestId('line').filter({ hasText: state.serial });
    await expect(lines).toHaveCount(2);
    await expect(lines.filter({ hasText: '(taxable)' })).toContainText('₹1,000');
    await expect(lines.filter({ hasText: '(not taxable)' })).toContainText('₹7,200');
    await payer.context.close();

    await open(asha.page, `/staff/me/claims/${state.claim}`);
    await expect(asha.page.getByTestId('claim-status')).toHaveText('Paid');
    const trail = asha.page.getByTestId('claim-trail');
    await expect(trail).toContainText('Approved for ₹8,200.00');
    await expect(trail).toContainText('Payment chosen: with salary');
    await expect(trail).toContainText('Originals received');
    await expect(trail).toContainText('Paid ₹8,200.00 on 31 Aug 2026');
    await asha.page.getByRole('tab', { name: 'Details' }).click();
    await expect(asha.page.getByTestId('paid')).toHaveText('₹8,200.00');
  });

  await test.step('the voucher is made and downloaded with its serial', async () => {
    await asha.page.getByRole('tab', { name: 'Details' }).click();
    await asha.page.getByRole('button', { name: 'Make the voucher' }).click();
    await expect(asha.page.getByText('Being made…')).toBeVisible();
    await makeQueuedVouchers();
    const [download] = await Promise.all([
      asha.page.waitForEvent('download'),
      asha.page.getByRole('button', { name: 'Download the voucher' }).click({ timeout: 30_000 }),
    ]);
    expect(download.suggestedFilename()).toBe(`${state.serial}.pdf`);
    const bytes = readFileSync(await download.path());
    expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
    expect(bytes.length).toBeGreaterThan(2_000);
  });
  await asha.context.close();
});

test('a manager raises an emergency claim for a colleague: fast track, paid before its bills are in, flagged until they are checked', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(420_000);
  const lead = await session(browser, baseURL!, LEAD_STATE);

  await test.step('the manager raises it on behalf', async () => {
    await open(lead.page, '/staff/me/claims');
    await lead.page.getByRole('link', { name: 'Emergency claim' }).click();
    await expect(lead.page.getByText('Fast track')).toBeVisible();
    await lead.page.getByRole('combobox', { name: 'For whom' }).click();
    await lead.page.getByRole('option', { name: /Chetan Iyer/ }).click();
    await lead.page.getByTestId('claim-purpose').fill('Accident at Demo Site Beta');
    await lead.page
      .getByLabel('What happened')
      .fill('Chetan hurt his hand on site and was taken to the nearest clinic.');
    await lead.page.getByRole('button', { name: 'Continue' }).click();
    const form = await addBillOnScreen(lead.page, {
      category: 'Medical (accident or emergency)',
      vendor: 'Demo Clinic',
      what: 'First aid and X-ray',
      amount: '4500',
      file: false,
    });
    await form.getByRole('button', { name: 'Add this bill' }).click();
    await expect(lead.page.getByTestId('wizard-bill')).toHaveCount(1);
    await expect(lead.page.locator('[data-flag="file_missing"]')).toContainText(
      'Bill file still to come',
    );
    await lead.page.getByRole('button', { name: 'Review the claim' }).click();
    await lead.page.getByRole('button', { name: 'Submit the claim' }).click();
    await expect(lead.page.getByTestId('claim-status')).toHaveText('With HR (fast track)');
    state.emergency = lead.page.url().split('/').pop()!;
    state.emergencySerial = (await lead.page.getByRole('heading', { level: 1 }).innerText()).trim();
  });

  await test.step('HR approves it in one step and the payer pays it with no bill file in', async () => {
    const hr = await session(browser, baseURL!, HR_STATE);
    await open(hr.page, `/staff/expenses/claims/${state.emergency}`);
    await expect(hr.page.getByText('Emergency approval (HR)')).toBeVisible();
    await hr.page.getByRole('button', { name: 'Approve' }).click();
    await expect(hr.page.getByTestId('claim-status')).toHaveText('Approved', { timeout: 20_000 });
    await hr.context.close();

    const payer = await session(browser, baseURL!, PAYER_STATE);
    await open(payer.page, '/staff/expenses/payments');
    const row = payer.page.getByRole('row', { name: new RegExp(state.emergencySerial) });
    await row.getByRole('checkbox').check();
    await payer.page.getByTestId('pay-selected').click();
    await payer.page.getByRole('combobox', { name: 'Paid by' }).click();
    await payer.page.getByRole('option', { name: 'UPI' }).click();
    await payer.page.getByTestId('payment-reference').fill('UPI-DEMO-EMG-0004');
    await payer.page.getByTestId('confirm-payment').click();
    await expect(payer.page.getByText(/1 claim paid: ₹4,500\.00/)).toBeVisible();
    await payer.context.close();
  });

  await test.step('it stays flagged; the files are added later and the verifier clears the flag', async () => {
    await open(lead.page, `/staff/me/claims/${state.emergency}`);
    await expect(lead.page.getByTestId('claim-status')).toHaveText('Paid');
    await expect(lead.page.getByText('Bills still to come').first()).toBeVisible();
    await lead.page
      .getByTestId('attach-file')
      .setInputFiles({ name: 'clinic.png', mimeType: 'image/png', buffer: billPng(8) });
    await expect(lead.page.getByRole('button', { name: 'View the bill' })).toBeVisible();

    const verifier = await session(browser, baseURL!, VERIFIER_STATE);
    await open(verifier.page, `/staff/expenses/verify/${state.emergency}`);
    await expect(verifier.page.getByText('Emergency claim').first()).toBeVisible();
    await verifier.page.getByTestId('accept-line').click();
    await verifier.page.getByTestId('finish-verification').click();
    await expect(verifier.page).toHaveURL(/\/staff\/expenses\/verify$/);
    await verifier.context.close();

    await open(lead.page, `/staff/me/claims/${state.emergency}`);
    await expect(lead.page.getByText('Bills still to come')).toHaveCount(0);
    await expect(lead.page.getByTestId('claim-trail')).toContainText(
      'Bills checked: ₹4,500.00 accepted',
    );
  });
  await lead.context.close();
});

test('the Tally file and the dashboard agree with the paid claims to the paisa', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const ids = readIds();
  const [entity] = await sql<{ legal_name: string; trade_name: string | null }>(
    `select legal_name, trade_name from legal_entities where id = $1`,
    [ids.entityId],
  );
  const total = async (from: string, to: string, route?: string) =>
    BigInt(
      (
        await sql<{ s: string }>(
          `select coalesce(sum(paid_paise), 0)::text as s from expense_claims where legal_entity_id = $1 and status = 'paid' and paid_on between $2 and $3 ${route ? `and route = '${route}'` : ''}`,
          [ids.entityId, from, to],
        )
      )[0]!.s,
    );
  const count = async (from: string, to: string) =>
    Number(
      (
        await sql<{ n: string }>(
          `select count(*)::text as n from expense_claims where legal_entity_id = $1 and status = 'paid' and paid_on between $2 and $3`,
          [ids.entityId, from, to],
        )
      )[0]!.n,
    );

  await test.step('Tally: one voucher per paid claim, debits that add up to what was paid', async () => {
    const payer = await session(browser, baseURL!, PAYER_STATE);
    await open(payer.page, '/staff/expenses/payments');
    await payer.page.getByRole('tab', { name: 'Tally export' }).click();
    await payer.page.getByRole('combobox', { name: 'Legal entity' }).click();
    await payer.page
      .getByRole('option', { name: entity!.trade_name || entity!.legal_name })
      .click();
    const [download] = await Promise.all([
      payer.page.waitForEvent('download'),
      payer.page.getByTestId('tally-export').click(),
    ]);
    const xml = readFileSync(await download.path(), 'utf8');
    // The default period is the month so far (1 to 28 September 2026).
    const paid = await total('2026-09-01', '2026-09-28');
    const vouchers = xml.match(/<VOUCHER /g) ?? [];
    expect(vouchers).toHaveLength(await count('2026-09-01', '2026-09-28'));
    const credits = [
      ...xml.matchAll(/<ISDEEMEDPOSITIVE>No<\/ISDEEMEDPOSITIVE>\s*<AMOUNT>([\d.]+)<\/AMOUNT>/g),
    ].map((m) => m[1]!);
    const cents = credits.reduce((acc, v) => {
      const [r, p = '0'] = v.split('.');
      return acc + BigInt(r!) * 100n + BigInt(p.padEnd(2, '0'));
    }, 0n);
    const debits = [
      ...xml.matchAll(
        /<LEDGERNAME>[^<]*<\/LEDGERNAME>\s*<ISDEEMEDPOSITIVE>Yes<\/ISDEEMEDPOSITIVE>\s*<AMOUNT>-([\d.]+)<\/AMOUNT>/g,
      ),
    ].map((m) => m[1]!);
    const debitCents = debits.reduce((acc, v) => {
      const [r, p = '0'] = v.split('.');
      return acc + BigInt(r!) * 100n + BigInt(p.padEnd(2, '0'));
    }, 0n);
    expect(cents).toBe(paid);
    expect(debitCents).toBe(paid);
    await expect(payer.page.getByTestId('tally-done')).toContainText(rupees(paid));
    await payer.context.close();
  });

  await test.step('the dashboard shows the same totals, with salary and separate payments apart', async () => {
    const finance = await session(browser, baseURL!, FINANCE_STATE);
    await open(finance.page, '/staff/expenses');
    await expect(finance.page.getByTestId('dashboard')).toBeVisible();
    const from = '2026-04-01';
    const to = '2026-09-28';
    await expect(finance.page.getByTestId('tile-paid-total')).toContainText(
      rupees(await total(from, to)),
    );
    await expect(finance.page.getByTestId('tile-salary')).toContainText(
      rupees(await total(from, to, 'salary')),
    );
    await expect(finance.page.getByTestId('tile-separate')).toContainText(
      rupees(await total(from, to, 'separate')),
    );
    const taxable = BigInt(
      (
        await sql<{ s: string }>(
          `select coalesce(sum(taxable_paise), 0)::text as s from expense_claims where legal_entity_id = $1 and status = 'paid'`,
          [ids.entityId],
        )
      )[0]!.s,
    );
    await expect(finance.page.getByTestId('tile-taxable')).toContainText(rupees(taxable));
    // The category table adds up to the total.
    const cells = await finance.page
      .getByTestId('category-table')
      .locator('tbody td:last-child')
      .allInnerTexts();
    const sum = cells.reduce((acc, text) => {
      const [r, p] = text.replace(/[₹,]/g, '').split('.');
      return acc + BigInt(r!) * 100n + BigInt(p!);
    }, 0n);
    expect(sum).toBe(await total(from, to));
    await finance.context.close();
  });
});

test('removing a bill from a claim asks first: Cancel keeps it, Remove takes it away', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const asha = await session(browser, baseURL!, ASHA_STATE);
  const page = asha.page;
  // A draft claim of its own; it stays a draft, empty, until the cleanup removes it.
  await open(page, '/staff/me/claims');
  await page.getByTestId('new-claim').click();
  await page.getByTestId('claim-purpose').fill('Remove a bill, then keep the draft');
  await page.getByRole('button', { name: 'Continue' }).click();
  const form = await addBillOnScreen(page, {
    category: 'Local travel',
    vendor: 'Demo Cabs',
    what: 'Cab to be removed',
    amount: '100',
  });
  await form.getByRole('button', { name: 'Add this bill' }).click();
  const bill = page.getByTestId('wizard-bill');
  await expect(bill).toHaveCount(1);

  const remove = bill.getByRole('button', { name: 'Remove' });
  const dialog = page.getByRole('alertdialog', { name: 'Remove this bill?' });
  await remove.click();
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(bill).toHaveCount(1);
  await expect(remove).toBeFocused();

  await remove.click();
  await dialog.getByRole('button', { name: 'Remove' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(bill).toHaveCount(0);
  await asha.context.close();
});
