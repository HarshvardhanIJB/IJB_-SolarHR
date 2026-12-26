import { mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { stampPng } from '@solarhr/module-expenses';
import { join } from 'node:path';
import { expect, test, setTheme, type Page } from '../auth/fixtures';
import { billPng } from '../expenses/support';
import { open, session } from '../payroll-outputs/helpers';
import { pickDate } from '../rules/helpers';
import { ASHA_STATE, BALA_STATE, FINANCE_STATE, LEAD_STATE, PAYER_STATE } from './env';
import { expectNoRawKeys } from './helpers';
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
  payrollTook,
  readIds,
  removeTripsOf,
  rupees,
  travelled,
} from './support';
import { NOW } from './env';

/*
 * Every step that needs someone's approval or a payment, done on screen by the person it belongs to
 * (the other stories approve and pay through the services, which hides a missing button): the stay bill
 * with its nights, actuals above the estimate going to the manager before finance, the manager deciding
 * on the trip itself, finance confirming and paying, a recovery by salary with a refund due, and finance
 * closing a trip its traveller left open (who may then not confirm it). Set TRV_WALK_DIR to also
 * write what each screen looks like (for a person to look at, never compared).
 */
test.afterAll(async () => {
  await closeTravelDb();
});

const PHONE = { width: 360, height: 780 };
const DESKTOP = { width: 1440, height: 900 };
const SHOTS = process.env.TRV_WALK_DIR;

/** What the screen looks like, in both themes (the page is reloaded for the dark one). */
async function snap(page: Page, label: string, project: string, dark = true) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(SHOTS, `${label}-light-${project}.png`), fullPage: true });
  if (!dark) return;
  await setTheme(page, 'dark');
  await page.reload();
  await page.locator('html[data-hydrated]').waitFor({ state: 'attached' });
  await page.waitForTimeout(700);
  await page.screenshot({ path: join(SHOTS, `${label}-dark-${project}.png`), fullPage: true });
  await setTheme(page, 'light');
}

test('each approval and payment step can be done on screen by the right person', async ({
  browser,
  baseURL,
}, testInfo) => {
  test.setTimeout(900_000);
  const project = testInfo.project.name;
  const phone = project.endsWith('-phone');
  const traveller = phone ? ('bala' as const) : ('asha' as const);
  const size = phone ? PHONE : DESKTOP;
  const ids = readIds();
  moveClock(NOW);
  await removeTripsOf(ids, traveller);

  // Three trips asked for, approved and paid an advance today (the days then pass).
  const jaipur = await approvedTripWithAdvance(
    ids,
    traveller,
    jaipurTrip({ advanceRequestedPaise: rupees(6000) }),
    rupees(6000),
    'UTR-WALK-1',
  );
  const nagpur = await approvedTripWithAdvance(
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
    'UTR-WALK-2',
  );
  const silent = await approvedTripWithAdvance(
    ids,
    traveller,
    jaipurTrip({ purpose: 'Site check at Jaipur', advanceRequestedPaise: rupees(3000) }),
    rupees(3000),
    'UTR-WALK-3',
  );

  const me = await session(browser, baseURL!, phone ? BALA_STATE : ASHA_STATE, size);
  const lead = await session(browser, baseURL!, LEAD_STATE, size);
  const payer = await session(browser, baseURL!, PAYER_STATE, size);
  const finance = await session(browser, baseURL!, FINANCE_STATE, size);

  await test.step('a hotel bill is entered with its nights, the entitlement beside the amount', async () => {
    moveClock(at('2026-10-09'));
    await travelled(ids, traveller, jaipur, '2026-10-05', '2026-10-08');
    await open(me.page, `/staff/me/trips/${jaipur}`);
    await me.page.getByRole('tab', { name: 'Settlement' }).click();
    await me.page.getByTestId('add-actual').click();
    const form = me.page.getByTestId('actual-form');
    await form.getByRole('radio', { name: 'Hotel' }).click();
    await expect(form.getByTestId('entitlement-note')).toHaveText(
      'Your cap in Jaipur: ₹2,000.00 a night.',
    );
    // Out after in, inside the days travelled: two nights.
    await pickDate(me.page, form.getByRole('button', { name: 'Checked out' }), '2026-10-07');
    // A picture of its own each time: the phone project runs this again in the same database,
    // and the same picture twice is a bill claimed twice, which cannot be handed in unexplained.
    await form
      .locator('input[type=file]')
      .first()
      .setInputFiles({
        name: 'bill.png',
        mimeType: 'image/png',
        buffer: stampPng(billPng(61), randomUUID()),
      });
    await form.getByLabel('Shop or vendor').fill('Demo Lodge');
    await form.getByLabel('What it was for').fill('Two nights in Jaipur');
    await form.getByLabel('Amount on the bill').fill('3800');
    await snap(me.page, '1-stay-bill-form', project, false);
    await form.getByRole('button', { name: 'Save bill' }).click();
    await expect(me.page.getByTestId('settle-line')).toHaveCount(2);
    await expect(me.page.getByTestId('settle-line').first()).toHaveAttribute(
      'data-result',
      'within',
    );
    await expectNoRawKeys(me.page, 'stay bill');
  });

  await test.step('actuals above the estimate go to the manager first; finance waits', async () => {
    await actualBill(
      ids,
      traveller,
      jaipur,
      {
        category: 'FARE',
        vendor: 'Demo Railways',
        what: 'Pune to Jaipur, sleeper, extra journey for the client',
        date: '2026-10-06',
        amount: rupees(9000),
      },
      { kind: 'fare', mode: 'train', travelClass: 'sleeper' },
      62,
    );
    await me.page.reload();
    await me.page.getByRole('tab', { name: 'Settlement' }).click();
    // Above the estimate, so a reason is asked for before the bills are handed in.
    await me.page
      .getByTestId('actuals-reason')
      .fill('The client asked for extra cab hire on site.');
    await me.page.getByTestId('hand-in').click();
    await expect(me.page.getByText('With the manager first')).toBeVisible();
    await approveActuals(ids, jaipur, { finance: true });

    await open(payer.page, `/staff/travel/${jaipur}`);
    await payer.page.getByRole('tab', { name: 'Settlement' }).click();
    await expect(payer.page.getByText('With the manager first')).toBeVisible();
    await expect(payer.page.getByTestId('confirm-card')).toHaveCount(0);

    // The manager decides on the trip itself.
    await open(lead.page, `/staff/travel/${jaipur}`);
    await expect(lead.page.getByTestId('approve-trip')).toBeVisible();
    await snap(lead.page, '2-manager-actuals', project);
    await lead.page.getByTestId('approve-trip').click();
    await expect(lead.page.getByTestId('approve-trip')).toHaveCount(0);
  });

  await test.step('finance confirms, then pays the balance, on screen', async () => {
    await payer.page.reload();
    await payer.page.getByRole('tab', { name: 'Settlement' }).click();
    await payer.page.getByTestId('confirm-settlement').click();
    await expect(payer.page.getByTestId('pay-card')).toBeVisible();
    await snap(payer.page, '3-pay-balance', project);
    await payer.page.getByTestId('payment-reference').fill('UTR-WALK-BAL');
    await payer.page.getByRole('button', { name: 'Record the payment' }).click();
    await expect(payer.page.getByTestId('trip-status')).toHaveText('Settled');
  });

  await test.step('a balance recovered from salary, payroll takes too much, the refund is paid on screen', async () => {
    moveClock(at('2026-10-15'));
    await travelled(ids, traveller, nagpur, '2026-10-12', '2026-10-14');
    await actualBill(
      ids,
      traveller,
      nagpur,
      {
        category: 'FARE',
        vendor: 'Demo Railways',
        what: 'Pune to Nagpur, sleeper',
        date: '2026-10-12',
        amount: rupees(1500),
      },
      { kind: 'fare', mode: 'train', travelClass: 'sleeper' },
      63,
    );
    await handInActuals(ids, traveller, nagpur);
    await approveActuals(ids, nagpur, { finance: false });
    await confirm(ids, nagpur);
    await open(payer.page, `/staff/travel/${nagpur}`);
    await payer.page.getByRole('tab', { name: 'Settlement' }).click();
    await payer.page.getByRole('radio', { name: 'From salary' }).click();
    await expect(payer.page.getByTestId('salary-note')).toBeVisible();
    await snap(payer.page, '4-recovery-by-salary', project);
    // Bills 1,500 and the allowance of 3 days at 500 are 3,000: 4,000 of the 7,000 comes back, and payroll takes 10 more.
    await payrollTook(ids, nagpur, rupees(4010), '2026-10-15');
    await payer.page.reload();
    await payer.page.getByRole('tab', { name: 'Settlement' }).click();
    await expect(payer.page.getByText('Refund due to the traveller: ₹10.00.')).toBeVisible();
    await expect(payer.page.getByText('Refund the traveller')).toBeVisible();
    await snap(payer.page, '5-refund-due', project);
    await payer.page.getByTestId('payment-reference').fill('UPI-WALK-REFUND');
    await payer.page.getByRole('button', { name: 'Record the payment' }).click();
    await expect(payer.page.getByTestId('trip-status')).toHaveText('Settled');
    await expect(payer.page.getByTestId('pay-card')).toHaveCount(0);
  });

  await test.step('finance closes a trip its traveller left open, and may not confirm it', async () => {
    moveClock(at('2026-11-20'));
    await open(payer.page, `/staff/travel/${silent}`);
    await payer.page.getByRole('tab', { name: 'Advance' }).click();
    const card = payer.page.getByTestId('behalf-card');
    await expect(card).toBeVisible();
    await expect(card).toContainText('Their advance is older than the limit');
    await snap(payer.page, '6-finance-for-traveller', project);
    // The dark picture reloads the page, which opens its first tab again.
    await payer.page.getByRole('tab', { name: 'Advance' }).click();
    await pickDate(payer.page, card.getByRole('button', { name: 'Came back on' }), '2026-10-08');
    const why = 'No answer since the visit; confirmed with the site lead.';
    await payer.page.getByTestId('behalf-reason').fill(why);
    await payer.page.getByTestId('behalf-travelled').click();
    await expect(payer.page.getByTestId('trip-status')).toHaveText('Travelled');
    await payer.page.getByRole('tab', { name: 'Settlement' }).click();
    await payer.page.getByTestId('behalf-reason').fill(why);
    await payer.page.getByTestId('behalf-hand-in').click();
    await expect(payer.page.getByText('With the manager first')).toBeVisible();
    // The manager agrees on the trip itself; the one who closed it does not confirm.
    await open(lead.page, `/staff/travel/${silent}`);
    await lead.page.getByTestId('approve-trip').click();
    await expect(lead.page.getByTestId('approve-trip')).toHaveCount(0);
    await payer.page.reload();
    await payer.page.getByRole('tab', { name: 'Settlement' }).click();
    await expect(payer.page.getByTestId('confirm-card')).toHaveCount(0);
    await expect(
      payer.page.getByText(
        'You did a step for this traveller, so someone else confirms the figures.',
      ),
    ).toBeVisible();
    await open(finance.page, `/staff/travel/${silent}`);
    await finance.page.getByRole('tab', { name: 'Settlement' }).click();
    await finance.page.getByTestId('confirm-settlement').click();
    await expect(finance.page.getByTestId('recovery-card')).toBeVisible();
    await expectNoRawKeys(finance.page, 'closed for the traveller');
  });

  for (const s of [me, lead, payer, finance]) await s.context.close();
});
