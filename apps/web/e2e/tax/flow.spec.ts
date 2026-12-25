import { expect, test, type Page } from '@playwright/test';
import { expectNoAxeViolations } from '../auth/fixtures';
import { open, session } from '../loans/helpers';
import { DESKTOP_STATE, PAYROLL_STATE, PEOPLE, PHONE_STATE, TAX_YEAR } from './env';
import { closeTaxDb, readIds } from './support';

/*
 * The story on screen, once at 1440 px (project `tax`) and once at 360 px (`tax-phone`), each for an
 * employee of its own: they declare under the old regime, send a proof, payroll accepts less than
 * declared, and the employee sees the accepted amount and the monthly tax rising at the cut-off.
 * Amounts typed and fixed by the pack are asserted exactly; the tax itself is checked against itself
 * (the card against the month table), as it follows the team's invented pay.
 */
test.afterAll(async () => {
  await closeTaxDb();
});

const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n');
const MONEY = /₹[\d,]+\.\d{2}/;

/** A new step of the wizard is met at the top of the page, with its heading in focus. */
async function landsOn(page: Page, step: string, heading: string) {
  await expect(page.getByTestId(step).getByRole('heading', { name: heading })).toBeFocused();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
}

async function fillMoney(page: Page, label: string, rupees: string) {
  const input = page.getByLabel(label, { exact: true });
  // A filled field swaps to its editing text on focus: take the focus first, or the typing is added
  // to what was there.
  await input.click();
  await expect(input).toBeFocused();
  await input.fill(rupees);
  await expect(input).toHaveValue(rupees);
  await input.blur();
}

test('declare, choose a regime, send a proof, verify it and see the deduction', async ({
  browser,
  baseURL,
}, info) => {
  test.setTimeout(360_000);
  const phone = info.project.name === 'tax-phone';
  const size = phone ? { width: 360, height: 780 } : { width: 1440, height: 900 };
  const who = phone ? 'phone' : 'desktop';
  const name = PEOPLE[who];
  const personId = readIds().persons[who];
  const employee = await session(browser, baseURL!, phone ? PHONE_STATE : DESKTOP_STATE, size);
  const payroll = await session(browser, baseURL!, PAYROLL_STATE, size);
  const mine = employee.page;

  await test.step('before declaring: the window, the cut-off and both regimes', async () => {
    await open(mine, '/staff/me/tax');
    await expect(mine.getByText('Declaring is open until 30 Nov 2026')).toBeVisible();
    await expect(mine.getByTestId('tax-cutoff')).toContainText(
      'From Jan 2027, only amounts with an accepted proof count.',
    );
    await expect(mine.getByRole('heading', { name: 'New regime' }).first()).toBeVisible();
    for (const regime of ['new', 'old']) {
      await expect(mine.getByTestId(`annual-${regime}`)).toHaveText(MONEY);
    }
    // October to March: nothing has been run for this team, so six months are still to be paid.
    await expect(mine.getByTestId('tax-months').locator('tbody tr')).toHaveCount(6);
    await expectNoAxeViolations(mine, 'my tax');
  });

  await test.step('the wizard: old regime, savings, rent, review and submit', async () => {
    await mine.getByRole('link', { name: 'Declare', exact: true }).click();
    await expect(mine.getByTestId('step-regime')).toBeVisible();
    await mine.getByRole('radio', { name: /Old regime/ }).click();
    await mine.getByRole('button', { name: 'Save and continue' }).click();

    await landsOn(mine, 'step-investments', 'What do you plan to claim this year?');
    await fillMoney(mine, 'Savings, insurance and investments', '150000');
    await expect(mine.getByTestId('summary-deductions')).toHaveText('₹1,50,000.00');
    await mine.getByRole('button', { name: 'Save and continue' }).click();

    await landsOn(mine, 'step-rent', 'Do you pay rent?');
    await mine.getByRole('button', { name: 'Add rent' }).click();
    await mine.getByRole('combobox', { name: 'City' }).click();
    await mine.getByRole('option', { name: 'Mumbai' }).click();
    await fillMoney(mine, 'Rent a month', '30000');
    await expect(mine.getByTestId('summary-rent')).toHaveText('₹3,60,000.00');
    await mine.getByRole('button', { name: 'Save and continue' }).click();

    await landsOn(mine, 'step-other', 'Home loan');
    // An earlier employer half filled in is never dropped in silence.
    const earlier = mine.getByRole('switch', { name: 'I had an earlier employer this year' });
    await earlier.click();
    await mine.getByRole('button', { name: 'Save and continue' }).click();
    await expect(mine.getByTestId('step-other')).toContainText('This is needed.');
    await earlier.click();
    await mine.getByRole('button', { name: 'Save and continue' }).click();

    await landsOn(mine, 'step-review', 'Check and submit');
    const review = mine.getByTestId('step-review');
    await expect(review).toContainText('Savings, insurance and investments');
    await expect(review).toContainText('Rent, Apr 2026 to Mar 2027, Mumbai');
    await expect(review).toContainText('₹30,000.00 a month');
    // Rent from April, and this system has paid this team nothing before October: said, not assumed.
    await expect(review.getByTestId('tax-rent-without-pay')).toContainText('no pay on record');
    await expect(review.getByTestId('annual-old')).toHaveText(MONEY);
    await expectNoAxeViolations(mine, 'declaration review');
    await mine.getByRole('button', { name: 'Submit declaration' }).click();
    await expect(
      mine.getByText('Declaration submitted. Payroll uses it from the next calculation.').first(),
    ).toBeVisible();
  });

  await test.step('the old regime is theirs now, with the amounts in its working', async () => {
    await open(mine, `/staff/me/tax?year=${TAX_YEAR}`);
    await expect(mine.getByTestId('declaration-summary')).toContainText('Version 1');
    const old = mine.getByTestId('side-old');
    await expect(old.getByText('Your regime')).toBeVisible();
    await old.getByRole('button', { name: 'How it is worked out' }).click();
    await expect(old.locator('[data-line="deduction.investments"]')).toContainText('₹1,50,000.00');
    await expect(old.locator('[data-line="deduction.standard"]')).toContainText('₹50,000.00');
    const newer = mine.getByTestId('side-new');
    await newer.getByRole('button', { name: 'How it is worked out' }).click();
    await expect(newer.locator('[data-line="deduction.standard"]')).toContainText('₹75,000.00');
    const next = await mine.getByTestId('next-old').innerText();
    await expect(mine.getByTestId('tax-months').locator('tbody tr').first()).toContainText(next);
  });

  await test.step('a proof for the savings, from the camera or a file', async () => {
    const item = mine.locator('[data-testid="tax-item"][data-item="investments"]');
    await expect(item.getByText('No proof yet')).toBeVisible();
    await item
      .locator('input[type="file"]')
      .first()
      .setInputFiles({ name: 'receipt.pdf', mimeType: 'application/pdf', buffer: PDF });
    await expect(mine.getByText('Proof added.').first()).toBeVisible();
    await expect(item.getByText('Waiting for payroll')).toBeVisible();
    await expect(item.getByTestId('proof-name')).toHaveText('receipt.pdf');
    await expectNoAxeViolations(mine, 'my tax with a proof');
  });

  await test.step('payroll finds it in the queue and accepts less than declared', async () => {
    const page = payroll.page;
    await open(page, '/staff/tax/verify');
    await page.getByText(name).locator('visible=true').first().click();
    await expect(page).toHaveURL(new RegExp(`/staff/tax/declarations/${personId}`));
    await expect(page.getByRole('heading', { name })).toBeVisible();
    const item = page.locator('[data-testid="record-item"][data-item="investments"]');
    await expect(item).toContainText('₹1,50,000.00');
    // Reached by a click in the queue: the title follows the content.
    await expect(page).toHaveTitle(/Tax declaration/);
    await expectNoAxeViolations(page, 'declaration record');
    await item.getByRole('button', { name: 'Accept', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await fillMoney(page, 'Amount accepted', '100000');
    await dialog.getByRole('button', { name: 'Accept', exact: true }).click();
    await expect(page.getByText('Accepted.').first()).toBeVisible();
    await expect(item).toContainText('Accepted ₹1,00,000.00');
  });

  await test.step('the employee sees what was accepted and what January will do', async () => {
    await open(mine, `/staff/me/tax?year=${TAX_YEAR}`);
    const item = mine.locator('[data-testid="tax-item"][data-item="investments"]');
    await expect(item.getByTestId('item-accepted')).toContainText('Accepted ₹1,00,000.00');
    await expect(mine.getByText('Your monthly tax rises from Jan 2027').first()).toBeVisible();
    await expect(mine.getByTestId('tax-recovery').first()).toContainText('to ₹');
  });

  await test.step('payroll reads the dates that were approved', async () => {
    await open(payroll.page, '/staff/tax/settings');
    const card = payroll.page.locator(`[data-year="${TAX_YEAR}"]`);
    await expect(card).toContainText('1 Apr 2026 to 30 Nov 2026');
    await expect(card).toContainText('Jan 2027');
    await expectNoAxeViolations(payroll.page, 'tax dates');
  });

  await employee.context.close();
  await payroll.context.close();
});
