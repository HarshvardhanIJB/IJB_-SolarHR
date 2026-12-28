import { expect, test, type Locator, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { stampPng } from '@solarhr/module-expenses';
import { pickDate } from '../rules/helpers';
import { billPng } from '../expenses/support';
import { open, session } from '../payroll-outputs/helpers';
import { ASHA_STATE, BALA_STATE, FINANCE_STATE, LEAD_STATE, PAYER_STATE } from './env';
import {
  actualBill,
  approveActuals,
  approvedTripWithAdvance,
  at,
  closeTravelDb,
  confirm,
  handInActuals,
  jaipurTrip,
  moveClock,
  readIds,
  removeTripsOf,
  rupees,
  travelled,
} from './support';
import { expectNoRawKeys } from './helpers';
import { NOW } from './env';

/*
 * The story of the brief, told on screen with different people, once on a desktop (Asha) and once on a
 * phone (Bala). The traveller asks for a trip within what her grade allows and an advance, and sees the
 * entitlement beside each choice; her manager approves; finance (not the traveller, not the approver)
 * records the advance; she travels and settles with actuals above the advance and the balance is paid
 * to her in parts; a second trip is settled with actuals below the advance and the balance is repaid.
 * Nobody takes the next person's step, and every figure is asserted in words.
 */
test.afterAll(async () => {
  await closeTravelDb();
});

const PHONE = { width: 360, height: 780 };
const DESKTOP = { width: 1440, height: 900 };

/**
 * A money box rewrites its value (without the grouping commas) as it takes focus, so one that already
 * holds a figure is focused first: typing at the same moment would add to the old figure.
 */
async function fillMoney(input: Locator, value: string) {
  await input.focus();
  await input.fill(value);
  await expect(input).toHaveValue(value);
}

/** On a phone nothing may push the page wider than the screen. */
async function expectFits(page: Page, name: string) {
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(wide, `${name}: horizontal overflow`).toBeLessThanOrEqual(1);
}

test('a trip is asked for, approved, paid an advance, travelled and settled in both directions', async ({
  browser,
  baseURL,
}, testInfo) => {
  test.setTimeout(600_000);
  const phone = testInfo.project.name.endsWith('-phone');
  const traveller = phone ? ('bala' as const) : ('asha' as const);
  const size = phone ? PHONE : DESKTOP;
  const ids = readIds();
  moveClock(NOW);
  // A repeated attempt starts from nothing of the one before.
  await removeTripsOf(ids, traveller);
  const me = await session(browser, baseURL!, phone ? BALA_STATE : ASHA_STATE, size);
  let tripId = '';

  await test.step('the traveller asks for a trip and sees the entitlement beside each choice', async () => {
    await open(me.page, '/staff/me/trips');
    await expect(me.page.getByText('No trips yet')).toBeVisible();
    await me.page.getByTestId('new-trip').click();
    await me.page
      .getByTestId('trip-purpose')
      .fill('Commissioning visit to the Jaipur rooftop site');
    await me.page.getByRole('button', { name: 'Continue' }).click();
    await expect(me.page.getByTestId('wizard-route')).toBeVisible();

    const one = me.page.getByTestId('leg-card').first();
    await one.getByTestId('leg-from').fill('Pune');
    await one.getByTestId('leg-to').fill('Jaipur');
    await pickDate(me.page, one.getByRole('button', { name: 'Leaves on' }), '2026-10-05');
    // A class above her grade is said to be above it, with what follows.
    await one.getByRole('combobox', { name: 'Class' }).click();
    await me.page.getByRole('option', { name: /^AC first class/ }).click();
    await expect(
      one.getByText('Above what your grade allows: it needs a reason and one more approval.'),
    ).toBeVisible();
    await one.getByRole('combobox', { name: 'Class' }).click();
    await me.page.getByRole('option', { name: /^Sleeper/ }).click();
    await expect(one.getByText('Within what your grade allows.')).toBeVisible();
    await one.getByLabel('Fare (estimate)').fill('1800');
    await one.getByLabel('Hotel per night (estimate)').fill('1900');
    await expect(one.getByText('Your grade may spend up to ₹2,000.00 a night here.')).toBeVisible();

    await me.page.getByTestId('add-return').click();
    const two = me.page.getByTestId('leg-card').nth(1);
    await expect(two.getByTestId('leg-from')).toHaveValue('Jaipur');
    await expect(two.getByTestId('leg-to')).toHaveValue('Pune');
    await pickDate(me.page, two.getByRole('button', { name: 'Leaves on' }), '2026-10-08');
    await two.getByRole('combobox', { name: 'Class' }).click();
    await me.page.getByRole('option', { name: /^Sleeper/ }).click();
    await two.getByLabel('Fare (estimate)').fill('1800');

    // The allowance comes from the dates, not from anything typed.
    await expect(one.getByTestId('leg-days')).toContainText(
      '3 nights, 4 days at ₹500.00 a day: allowance ₹2,000.00',
    );
    await expect(me.page.getByTestId('grade-note')).toHaveText('By the entitlement of grade L7.');
    await expect(me.page.getByTestId('summary-estimate')).toHaveText('₹11,300.00');
    await expect(me.page.getByTestId('summary-advance-limit')).toHaveText('₹9,040.00');
    await expect(me.page.getByTestId('summary-flags')).toHaveCount(0);
    if (phone) await expectFits(me.page, 'wizard route');
    await expectNoRawKeys(me.page, 'wizard route');

    await me.page.getByTestId('to-review').click();
    await expect(me.page.getByTestId('review-leg')).toHaveCount(2);
    // An advance above the estimate allows cannot be asked for.
    await me.page.getByLabel('Advance you ask for').fill('9100');
    await expect(me.page.getByText('That is more than the most you may ask for.')).toBeVisible();
    await expect(me.page.getByTestId('submit-trip')).toBeDisabled();
    await me.page.getByLabel('Advance you ask for').fill('9000');
    await expect(me.page.getByTestId('submit-trip')).toBeEnabled();
    await me.page.getByTestId('submit-trip').click();
    await expect(me.page).toHaveURL(/\/staff\/me\/trips\/[0-9a-f-]{36}$/);
    tripId = me.page.url().split('/').pop()!;
    await expect(me.page.getByTestId('trip-status')).toHaveText('With approvers');
    await expect(me.page.getByTestId('estimate')).toHaveText('₹11,300.00');
    await expect(me.page.getByTestId('advance-asked')).toHaveText('₹9,000.00');
    await expect(me.page.getByTestId('record-leg')).toHaveCount(2);
    await expect(me.page.getByTestId('leg-entitled').first()).toHaveText('Within entitlement');
    await expect(me.page.getByTestId('next-step')).toHaveText('Waiting for: An approver');
    // She cannot decide her own trip.
    await expect(me.page.getByTestId('approve-trip')).toHaveCount(0);
    if (phone) await expectFits(me.page, 'trip record');
    await expectNoRawKeys(me.page, 'trip record');
  });

  const lead = await session(browser, baseURL!, LEAD_STATE, size);
  await test.step('the reporting manager approves it, on the trip itself', async () => {
    await open(lead.page, `/staff/travel/${tripId}`);
    await expect(lead.page.getByTestId('trip-status')).toHaveText('With approvers');
    await expect(lead.page.getByTestId('leg-entitled').first()).toHaveText('Within entitlement');
    await lead.page.getByTestId('approve-trip').click();
    await expect(lead.page.getByTestId('trip-status')).toHaveText('Approved');
    await expect(lead.page.getByTestId('approve-trip')).toHaveCount(0);
    await expect(lead.page.getByTestId('trip-trail')).toContainText('Approved');
    await expectNoRawKeys(lead.page, 'approval');
  });

  const payer = await session(browser, baseURL!, PAYER_STATE, size);
  await test.step('finance records the advance; the approver and the traveller cannot', async () => {
    await open(me.page, `/staff/me/trips/${tripId}`);
    await expect(me.page.getByTestId('trip-status')).toHaveText('Approved');
    await expect(me.page.getByTestId('next-step')).toHaveText('Waiting for: Finance (advance)');
    await me.page.getByRole('tab', { name: 'Advance' }).click();
    await expect(me.page.getByTestId('advance-form')).toHaveCount(0);
    await expect(me.page.getByTestId('travelled-card')).toHaveCount(0);
    await lead.page.reload();
    await lead.page.getByRole('tab', { name: 'Advance' }).click();
    await expect(lead.page.getByTestId('advance-form')).toHaveCount(0);

    await open(payer.page, `/staff/travel/${tripId}`);
    await payer.page.getByRole('tab', { name: 'Advance' }).click();
    await expect(payer.page.getByTestId('advance-card')).toContainText(
      '₹9,000.00 was asked for (at most ₹9,040.00)',
    );
    await payer.page.getByTestId('payment-reference').fill('UTR-E2E-ADVANCE');
    await payer.page.getByRole('button', { name: 'Record the advance as paid' }).click();
    await expect(payer.page.getByTestId('trip-status')).toHaveText('Advance paid');
    await expect(payer.page.getByTestId('advance-card')).toContainText('₹9,000.00 was paid on');
    await expectNoRawKeys(payer.page, 'advance');
  });

  await test.step('after the trip the traveller says the days travelled, and the settlement opens', async () => {
    moveClock(at('2026-10-09'));
    await open(me.page, `/staff/me/trips/${tripId}`);
    await me.page.getByRole('tab', { name: 'Advance' }).click();
    const card = me.page.getByTestId('travelled-card');
    await expect(card).toBeVisible();
    await pickDate(me.page, card.getByRole('button', { name: 'Came back on' }), '2026-10-08');
    await me.page.getByTestId('mark-travelled').click();
    await expect(me.page.getByTestId('trip-status')).toHaveText('Travelled');
    await me.page.getByRole('tab', { name: 'Settlement' }).click();
    // The toast of the step before says the same words, so look inside the settlement.
    await expect(me.page.getByTestId('settlement').getByText('Enter what you spent')).toBeVisible();
    // Nothing is spent yet: the allowance alone, against the advance, is owed back.
    await expect(me.page.getByTestId('settle-allowance')).toHaveText('₹2,000.00');
    await expect(me.page.getByTestId('settle-meaning')).toHaveText(
      '₹7,000.00 is recovered from the traveller.',
    );
  });

  await test.step('she enters one bill on screen with its kind and file; the line is checked against the entitlement', async () => {
    await me.page.getByTestId('add-actual').click();
    const form = me.page.getByTestId('actual-form');
    await expect(form).toBeVisible();
    await form.getByRole('combobox', { name: 'Class' }).click();
    await me.page.getByRole('option', { name: /^Sleeper/ }).click();
    // A picture of its own each time: the phone project runs this again in the same database,
    // and the same picture twice is a bill claimed twice, which cannot be handed in unexplained.
    await form
      .locator('input[type=file]')
      .first()
      .setInputFiles({
        name: 'bill.png',
        mimeType: 'image/png',
        buffer: stampPng(billPng(3), randomUUID()),
      });
    await expect(me.page.getByTestId('bill-file-name')).toHaveText('bill.png');
    await form.getByLabel('Shop or vendor').fill('Demo Railways');
    await form.getByLabel('What it was for').fill('Pune to Jaipur, sleeper');
    await form.getByLabel('Amount on the bill').fill('1700');
    await form.getByRole('button', { name: 'Save bill' }).click();
    await expect(me.page.getByTestId('settle-line')).toHaveCount(2);
    await expect(me.page.getByTestId('settle-line').first()).toHaveAttribute(
      'data-result',
      'within',
    );
    await expect(me.page.getByTestId('line-result').first()).toHaveText('Within entitlement');
    if (phone) await expectFits(me.page, 'settlement');
    await expectNoRawKeys(me.page, 'settlement');
  });

  await test.step('the other bills, handed in, wait for the expense desk; finance cannot confirm what it approved', async () => {
    await actualBill(
      ids,
      traveller,
      tripId,
      {
        category: 'FARE',
        vendor: 'Demo Railways',
        what: 'Jaipur to Pune, sleeper',
        date: '2026-10-08',
        amount: rupees(1700),
      },
      { kind: 'fare', mode: 'train', travelClass: 'sleeper' },
      4,
    );
    await actualBill(
      ids,
      traveller,
      tripId,
      {
        category: 'LODGING',
        vendor: 'Demo Lodge',
        what: 'Three nights in Jaipur',
        date: '2026-10-08',
        amount: rupees(5400),
      },
      { kind: 'stay', city: 'Jaipur', checkIn: '2026-10-05', checkOut: '2026-10-08' },
      5,
    );
    await actualBill(
      ids,
      traveller,
      tripId,
      {
        category: 'LOCAL_TRAVEL',
        vendor: 'Demo Cabs',
        what: 'Cab to the site',
        date: '2026-10-06',
        amount: rupees(300),
      },
      { kind: 'other' },
      6,
    );
    await me.page.reload();
    await me.page.getByRole('tab', { name: 'Settlement' }).click();
    await expect(me.page.getByTestId('settle-line')).toHaveCount(5);
    await me.page.getByTestId('hand-in').click();
    await expect(me.page.getByText('The bills are being checked')).toBeVisible();
    await approveActuals(ids, tripId, { finance: true });

    const finance = await session(browser, baseURL!, FINANCE_STATE, size);
    await open(finance.page, `/staff/travel/${tripId}`);
    await finance.page.getByRole('tab', { name: 'Settlement' }).click();
    await expect(finance.page.getByText('Ready for finance')).toBeVisible();
    await expect(finance.page.getByTestId('confirm-card')).toHaveCount(0);
    await finance.context.close();
  });

  await test.step('finance confirms the figures and pays the balance in parts, to the paisa', async () => {
    await open(payer.page, `/staff/travel/${tripId}`);
    await payer.page.getByRole('tab', { name: 'Settlement' }).click();
    await expect(payer.page.getByTestId('settle-bills')).toHaveText('₹9,100.00');
    await expect(payer.page.getByTestId('settle-allowance')).toHaveText('₹2,000.00');
    await expect(payer.page.getByTestId('settle-actuals')).toHaveText('₹11,100.00');
    await expect(payer.page.getByTestId('settle-advance')).toHaveText('− ₹9,000.00');
    await expect(payer.page.getByTestId('settle-balance')).toHaveText('₹2,100.00');
    await expect(payer.page.getByTestId('settle-meaning')).toHaveText(
      '₹2,100.00 is paid to the traveller.',
    );
    await expect(payer.page.getByTestId('settle-line')).toHaveCount(5);
    await payer.page.getByTestId('confirm-settlement').click();
    await expect(payer.page.getByTestId('settle-outstanding')).toHaveText(
      'Still to pay to the traveller: ₹2,100.00.',
    );

    const form = payer.page.getByTestId('pay-form');
    await fillMoney(form.getByLabel('Amount'), '1000');
    await form.getByTestId('payment-reference').fill('UTR-E2E-BAL-1');
    await form.getByRole('button', { name: 'Record the payment' }).click();
    await expect(payer.page.getByTestId('settle-outstanding')).toHaveText(
      'Still to pay to the traveller: ₹1,100.00.',
    );
    await expect(payer.page.getByTestId('trip-status')).toHaveText('Travelled');
    // More than is left is refused in words.
    await fillMoney(form.getByLabel('Amount'), '1100.01');
    await expect(form.getByText('More than the ₹1,100.00 allowed here.')).toBeVisible();
    await fillMoney(form.getByLabel('Amount'), '1100');
    await form.getByTestId('payment-reference').fill('UTR-E2E-BAL-2');
    await form.getByRole('button', { name: 'Record the payment' }).click();
    await expect(payer.page.getByTestId('trip-status')).toHaveText('Settled');
    await expect(payer.page.getByTestId('settle-outstanding')).toHaveText('Settled on 9 Oct 2026.');
    await expect(payer.page.getByTestId('payment-row')).toHaveCount(3);
    await expect(payer.page.getByTestId('pay-card')).toHaveCount(0);
    await expectNoRawKeys(payer.page, 'settled');

    await open(me.page, `/staff/me/trips/${tripId}`);
    await expect(me.page.getByTestId('trip-status')).toHaveText('Settled');
    await expect(me.page.getByTestId('trip-trail')).toContainText('Settled');
  });

  await test.step('a second trip, spent less than the advance: the balance is recovered from the traveller', async () => {
    moveClock(at('2026-10-09', '11:00'));
    const second = await approvedTripWithAdvance(
      ids,
      traveller,
      jaipurTrip({
        purpose: 'Meter inspection at the Nagpur site',
        legs: [
          {
            fromCity: 'Pune',
            toCity: 'Nagpur',
            departOn: '2026-10-12',
            mode: 'train',
            travelClass: 'sleeper',
            isReturn: false,
            fareEstimatePaise: rupees(2000),
            hotelPerNightPaise: rupees(1800),
          },
          {
            fromCity: 'Nagpur',
            toCity: 'Pune',
            departOn: '2026-10-14',
            mode: 'train',
            travelClass: 'sleeper',
            isReturn: true,
            fareEstimatePaise: rupees(2000),
            hotelPerNightPaise: 0n,
          },
        ],
        advanceRequestedPaise: rupees(7000),
      }),
      rupees(7000),
    );
    moveClock(at('2026-10-15'));
    await travelled(ids, traveller, second, '2026-10-12', '2026-10-14');
    await actualBill(
      ids,
      traveller,
      second,
      {
        category: 'FARE',
        vendor: 'Demo Railways',
        what: 'Pune to Nagpur, sleeper',
        date: '2026-10-12',
        amount: rupees(1500),
      },
      { kind: 'fare', mode: 'train', travelClass: 'sleeper' },
      7,
    );
    await actualBill(
      ids,
      traveller,
      second,
      {
        category: 'LOCAL_TRAVEL',
        vendor: 'Demo Cabs',
        what: 'Cab',
        date: '2026-10-13',
        amount: rupees(150),
      },
      { kind: 'other' },
      8,
    );
    await handInActuals(ids, traveller, second);
    await approveActuals(ids, second, { finance: false });
    await confirm(ids, second);

    await open(payer.page, `/staff/travel/${second}`);
    await payer.page.getByRole('tab', { name: 'Settlement' }).click();
    // Bills 1,650 and the allowance of 3 days at 500 are 3,150: 3,850 of the 7,000 advance comes back.
    await expect(payer.page.getByTestId('settle-actuals')).toHaveText('₹3,150.00');
    await expect(payer.page.getByTestId('settle-meaning')).toHaveText(
      '₹3,850.00 is recovered from the traveller.',
    );
    await expect(payer.page.getByTestId('settle-outstanding')).toHaveText(
      'Still to recover from the traveller: ₹3,850.00.',
    );
    await expect(payer.page.getByTestId('recovery-card')).toBeVisible();
    await expect(payer.page.getByTestId('pay-card')).toHaveCount(0);
    await expect(payer.page.getByRole('radio', { name: 'From salary' })).toBeVisible();
    const form = payer.page.getByTestId('repay-form');
    await form.getByTestId('payment-reference').fill('UPI-E2E-BACK');
    await form.getByRole('button', { name: 'Record the repayment' }).click();
    await expect(payer.page.getByTestId('trip-status')).toHaveText('Settled');
    await expect(payer.page.getByTestId('payment-row').last()).toHaveAttribute(
      'data-kind',
      'repayment',
    );
    if (phone) await expectFits(payer.page, 'second settlement');
    await expectNoRawKeys(payer.page, 'second settlement');
  });

  await me.context.close();
  await lead.context.close();
  await payer.context.close();
});

test('removing a bill from a settlement asks first: Cancel keeps it, Remove takes it away', async ({
  browser,
  baseURL,
}, testInfo) => {
  test.setTimeout(240_000);
  const phone = testInfo.project.name.endsWith('-phone');
  const traveller = phone ? ('bala' as const) : ('asha' as const);
  const ids = readIds();
  // A trip of its own, on days the story above does not use, with one bill entered.
  moveClock(at('2026-10-15', '12:00'));
  const tripId = await approvedTripWithAdvance(
    ids,
    traveller,
    jaipurTrip({
      purpose: 'Remove a bill from the settlement',
      legs: [
        {
          fromCity: 'Pune',
          toCity: 'Nagpur',
          departOn: '2026-10-16',
          mode: 'train',
          travelClass: 'sleeper',
          isReturn: false,
          fareEstimatePaise: rupees(1000),
          hotelPerNightPaise: rupees(1500),
        },
        {
          fromCity: 'Nagpur',
          toCity: 'Pune',
          departOn: '2026-10-17',
          mode: 'train',
          travelClass: 'sleeper',
          isReturn: true,
          fareEstimatePaise: rupees(1000),
          hotelPerNightPaise: 0n,
        },
      ],
      advanceRequestedPaise: rupees(1000),
    }),
    rupees(1000),
  );
  moveClock(at('2026-10-19'));
  await travelled(ids, traveller, tripId, '2026-10-16', '2026-10-17');
  await actualBill(
    ids,
    traveller,
    tripId,
    {
      category: 'LOCAL_TRAVEL',
      vendor: 'Demo Cabs',
      what: 'Cab to be removed',
      date: '2026-10-16',
      amount: rupees(120),
    },
    { kind: 'other' },
    9,
  );

  const me = await session(
    browser,
    baseURL!,
    phone ? BALA_STATE : ASHA_STATE,
    phone ? PHONE : DESKTOP,
  );
  await open(me.page, `/staff/me/trips/${tripId}`);
  await me.page.getByRole('tab', { name: 'Settlement' }).click();
  const line = me.page.getByTestId('settle-line').filter({ hasText: 'Cab to be removed' });
  await expect(line).toHaveCount(1);

  const remove = line.getByRole('button', { name: 'Remove' });
  const dialog = me.page.getByRole('alertdialog', { name: 'Remove this bill?' });
  await remove.click();
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await me.page.keyboard.press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(line).toHaveCount(1);
  await expect(remove).toBeFocused();

  await remove.click();
  await dialog.getByRole('button', { name: 'Remove' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(line).toHaveCount(0);
  await me.context.close();
});
