import { expect, test } from '@playwright/test';
import { APPROVER_STATE, ASHA_STATE, HR_STATE, PAYER_STATE, PEOPLE, STORY } from './env';
import { open, session } from './helpers';
import { actorOf, approve, closeLoansDb, readIds, sql } from './support';

/*
 * The story of the brief, told on screen with different people. Asha asks for a loan on her phone; a second
 * person (an HR administrator who is neither Asha nor anyone who raised it) approves it through the approval
 * engine; a third person, from payroll, records the payout; the loan's Record then shows the whole schedule,
 * adding up to the principal. HR asks to pause the running loan and a second HR administrator approves.
 * Neither the asker nor the payroll person who is also the approver could take the next step.
 */
test.afterAll(async () => {
  await closeLoansDb();
});

const PHONE = { width: 360, height: 780 };

test('Asha asks, a second person approves, a third pays out, and the schedule adds up', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(300_000);
  const ids = readIds();
  const asha = await session(browser, baseURL!, ASHA_STATE, PHONE);
  let loanId = '';

  await test.step('Asha asks for ₹12,000 over 4 instalments on her phone', async () => {
    await open(asha.page, '/staff/me/loans');
    await expect(asha.page.locator('[data-testid="loan-row"]:visible')).toHaveCount(1);
    await asha.page.getByTestId('ask-loan').first().click();
    await asha.page.getByTestId('ask-principal').fill('12000');
    await asha.page.getByTestId('ask-principal').blur();
    await asha.page.getByTestId('ask-count').fill('4');
    await asha.page.getByTestId('ask-purpose').fill('Bicycle for the commute to the site');
    await expect(asha.page.getByTestId('preview-row')).toHaveCount(4);
    await expect(asha.page.getByTestId('preview-sum')).toContainText('add up to ₹12,000');
    await asha.page.getByTestId('ask-submit').click();
    await expect(
      asha.page.getByText(/Request LN-[0-9A-F]{8} sent for approval/).first(),
    ).toBeVisible();
    await expect(asha.page.locator('[data-testid="loan-row"]:visible')).toHaveCount(2);
    const rows = await asha.page
      .locator('[data-testid="loan-row"]:visible')
      .evaluateAll((els) => els.map((e) => e.getAttribute('data-id')));
    loanId = rows.find((id) => id !== ids.loans.waiting) ?? '';
    expect(loanId).not.toBe('');
  });

  await test.step('nobody can pay out a loan that is not approved', async () => {
    const payer = await session(browser, baseURL!, PAYER_STATE);
    await open(payer.page, `/staff/loans/${loanId}`);
    await expect(payer.page.getByText('Waiting for approval').first()).toBeVisible();
    await expect(payer.page.getByTestId('record-payout')).toHaveCount(0);
    await payer.context.close();
  });

  await test.step('a second person approves; the payer records the payout', async () => {
    const approver = await actorOf(ids.logins.approver);
    await approve(approver, loanId);
    const payer = await session(browser, baseURL!, PAYER_STATE);
    await open(payer.page, `/staff/loans/${loanId}`);
    await expect(payer.page.getByText('Approved: to be paid out').first()).toBeVisible();
    await payer.page.getByTestId('record-payout').click();
    await payer.page.getByTestId('payout-reference').fill(STORY.payoutReference);
    await payer.page.getByTestId('payout-submit').click();
    await expect(payer.page.getByText('Payout recorded.').first()).toBeVisible();
    await expect(
      payer.page.locator('[data-testid="loan-status"][data-status="disbursed"]'),
    ).toContainText('Paid out');
    await payer.context.close();
  });

  await test.step('the Record shows four instalments that add up to ₹12,000.00', async () => {
    await open(asha.page, `/staff/me/loans/${loanId}`);
    await expect(asha.page.getByTestId('schedule-row')).toHaveCount(4);
    await expect(asha.page.getByTestId('schedule-total')).toHaveText('₹12,000.00');
    await expect(asha.page.getByTestId('outstanding').first()).toHaveText('₹12,000.00');
    const rows = await sql<{ amount: string }>(
      `select amount_paise::text as amount from loan_instalments where loan_id = $1 order by no`,
      [loanId],
    );
    expect(rows.reduce((sum, r) => sum + BigInt(r.amount), 0n)).toBe(1_200_000n);
    await asha.context.close();
  });

  await test.step('HR asks to pause the running loan; a second HR administrator approves', async () => {
    const hr = await session(browser, baseURL!, HR_STATE);
    await open(hr.page, `/staff/loans/${ids.loans.running}`);
    await hr.page.getByTestId('request-change').click();
    await hr.page.getByTestId('change-reason').fill('Employee asked for a month off repayments');
    await hr.page.getByTestId('change-submit').click();
    await expect(hr.page.getByText('The change was sent for approval.').first()).toBeVisible();
    await hr.page.getByRole('tab', { name: /Changes/ }).click();
    await expect(hr.page.getByTestId('change-row')).toContainText('Pause for 1 month');
    await expect(hr.page.getByTestId('change-row')).toContainText('Waiting for approval');
    const [change] = await sql<{ id: string }>(
      `select id from loan_changes where loan_id = $1 and status = 'pending'`,
      [ids.loans.running],
    );
    const approver = await actorOf(ids.logins.approver);
    await approve(approver, change!.id, 'loans.change');
    await hr.page.reload();
    await hr.page.getByRole('tab', { name: /Changes/ }).click();
    await expect(hr.page.getByTestId('change-row')).toContainText('Approved');
    await hr.context.close();
  });

  await test.step(`the approver ${PEOPLE.approver.split(' ')[0]} holds no right to pay out`, async () => {
    const approver = await session(browser, baseURL!, APPROVER_STATE);
    await open(approver.page, `/staff/loans/${ids.loans.running}`);
    await expect(approver.page.getByTestId('record-payout')).toHaveCount(0);
    await approver.context.close();
  });
});
