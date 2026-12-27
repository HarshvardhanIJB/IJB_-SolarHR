import { expect, test, type Page } from '@playwright/test';
import { expectNoAxeViolations } from '../auth/fixtures';
import { open, session } from '../loans/helpers';
import { rowsSettled } from '../org-chart/helpers';
import { HR_STATE, PREPARER_STATE, SEATS, VERIFIER_STATE } from './env';
import { closeOpeningDb, figuresFile, readIds } from './support';

/*
 * The story on screen, once at 1440 px (project `openpay`) and once at 360 px (`openpay-phone`),
 * each for people of its own: the October run blocks them by name; a file with a wrong row is
 * refused row by row; the right file is sent; a second payroll person checks the quarter totals and
 * approves; a statement goes the same way; the run no longer names them.
 */
test.afterAll(async () => {
  await closeOpeningDb();
});

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

async function noSidewaysScroll(page: Page) {
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
  ).toBe(true);
}

test('the block, the import with errors, the approval and the statement', async ({
  browser,
  baseURL,
}, info) => {
  test.setTimeout(360_000);
  const phone = info.project.name === 'openpay-phone';
  const size = phone ? { width: 360, height: 780 } : { width: 1440, height: 900 };
  const { runId, persons, names } = readIds();
  const seats = SEATS[phone ? 'phone' : 'desktop'];
  const name = names[seats.figures];
  const stated = names[seats.statement];
  const preparer = await session(browser, baseURL!, PREPARER_STATE, size);
  const verifier = await session(browser, baseURL!, VERIFIER_STATE, size);
  const mine = preparer.page;
  const theirs = verifier.page;
  const blocked = (page: Page) =>
    page.locator('[data-testid="check"][data-key="opening_pay_missing"]');

  await test.step('the run names who has earlier months missing, not the month’s joiner', async () => {
    await open(mine, `/staff/payroll/runs/${runId}`);
    const card = blocked(mine);
    await expect(card).toContainText('Earlier pay of this tax year is missing');
    await expect(card.getByTestId('check-item').filter({ hasText: name })).toContainText(
      // en-IN words September as "Sept" or "Sep", by the ICU the server runs.
      /Apr 2026 – Sept? 2026/,
    );
    await expect(card.getByTestId('check-item').filter({ hasText: names.chetan })).toHaveCount(0);
    await expectNoAxeViolations(mine, 'run checks');
  });

  await test.step('a wrong row is reported and nothing is sent', async () => {
    await open(mine, '/staff/payroll/opening');
    await expect(mine.getByText(name).locator('visible=true').first()).toBeVisible();
    await noSidewaysScroll(mine);
    // The rows fade in one after another; contrast is judged once they have.
    await rowsSettled(mine);
    await expectNoAxeViolations(mine, 'opening pay list');
    await open(mine, '/staff/payroll/opening/bring');
    await mine.getByTestId('opening-file').setInputFiles({
      name: 'wrong.xlsx',
      mimeType: XLSX,
      buffer: await figuresFile(seats.figures, { wrong: true }),
    });
    await expect(mine.getByTestId('opening-result')).toContainText('1 error to fix');
    await expect(mine.getByTestId('opening-errors')).toContainText(
      'Row 2: Tax deducted is more than the taxable pay.',
    );
    await expect(mine.getByRole('button', { name: 'Send for approval' })).toHaveCount(0);
    await noSidewaysScroll(mine);
    await expectNoAxeViolations(mine, 'bring with errors');
  });

  await test.step('the right file is checked and sent', async () => {
    await mine.getByTestId('opening-file').setInputFiles({
      name: `april-to-september-${seats.figures}.xlsx`,
      mimeType: XLSX,
      buffer: await figuresFile(seats.figures),
    });
    await expect(mine.getByTestId('opening-result')).toContainText(
      '6 rows for 1 person: no errors',
    );
    await mine.getByRole('button', { name: 'Send for approval' }).click();
    await expect(mine).toHaveURL(/\/staff\/payroll\/opening\/batches\//);
    await expect(mine.getByText('Waiting for approval').first()).toBeVisible();
    await expect(mine.getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0);
  });

  await test.step('a second person holds the totals against the returns and approves', async () => {
    await open(theirs, new URL(mine.url()).pathname);
    const quarters = theirs.getByTestId('opening-quarters');
    const rows = quarters
      .getByTestId(phone ? 'opening-quarter-card' : 'opening-quarter')
      .filter({ hasText: 'Q1' });
    await expect(rows).toContainText('₹3,00,000.00');
    await expect(rows).toContainText('₹15,000.00');
    await expect(theirs.getByTestId('opening-total')).toContainText('₹6,00,000.00');
    await expect(theirs.getByTestId('opening-total')).toContainText('₹30,000.00');
    await expect(theirs.getByTestId('opening-flagged')).toHaveText(
      '6 months differ from the salary on record',
    );
    const person = theirs.getByTestId('opening-review-person').filter({ hasText: name });
    await person.getByRole('button', { name: 'Show months' }).click();
    await expect(
      person.getByTestId(phone ? 'opening-month-card' : 'opening-month').first(),
    ).toContainText('₹1,00,000.00');
    // The return filed for the first quarter says less was deducted than was brought in.
    const filed = theirs.getByLabel(
      'Tax deducted per the return, quarter 1, WPO Demo Close Private Limited',
    );
    await filed.click();
    await expect(filed).toBeFocused();
    await filed.fill('14000');
    await filed.blur();
    await theirs.getByRole('button', { name: 'Save the returns’ figures' }).click();
    await expect(theirs.getByText('Saved with the totals').first()).toBeVisible();
    await expect(rows.getByText('Differs')).toBeVisible();
    await noSidewaysScroll(theirs);
    await expectNoAxeViolations(theirs, 'opening pay approval');
    await theirs.getByRole('button', { name: 'Approve', exact: true }).click();
    await expect(theirs.getByText('Approved').first()).toBeVisible();
  });

  await test.step('their record holds version 1, and the run no longer names them', async () => {
    await open(mine, `/staff/payroll/opening/people/${persons[seats.figures]}`);
    const version = mine.getByTestId('opening-version').first();
    await expect(version).toContainText('Version 1');
    await expect(version).toContainText('In use');
    await expect(version).toContainText('₹6,00,000.00');
    await noSidewaysScroll(mine);
    await expectNoAxeViolations(mine, 'opening pay record');
    await open(mine, `/staff/payroll/runs/${runId}`);
    await expect(blocked(mine).getByTestId('check-item').filter({ hasText: name })).toHaveCount(0);
  });

  await test.step('a statement of no earlier pay, approved by the second person', async () => {
    await open(mine, `/staff/payroll/opening/people/${persons[seats.statement]}`);
    await mine.getByRole('button', { name: 'Record no earlier pay' }).click();
    const dialog = mine.getByRole('dialog');
    await dialog.getByLabel('Reason').fill('On unpaid leave from April to September.');
    await dialog.getByRole('button', { name: 'Send for approval' }).click();
    await expect(mine.getByText('Waiting for approval').first()).toBeVisible();
    await mine
      .getByTestId('opening-version')
      .first()
      .getByRole('link', { name: 'Open the import' })
      .click();
    await expect(mine).toHaveURL(/\/staff\/payroll\/opening\/batches\//);
    await open(theirs, new URL(mine.url()).pathname);
    await expect(theirs.getByTestId('opening-statements')).toContainText(stated);
    await theirs.getByRole('button', { name: 'Approve', exact: true }).click();
    await expect(theirs.getByText('Approved').first()).toBeVisible();
    await open(mine, `/staff/payroll/runs/${runId}`);
    await expect(blocked(mine).getByTestId('check-item').filter({ hasText: stated })).toHaveCount(
      0,
    );
  });

  await test.step('the go-live checklist counts them, without an amount', async () => {
    const hr = await session(browser, baseURL!, HR_STATE, size);
    await open(hr.page, '/staff/settings/go-live');
    const card = hr.page.getByTestId('step-opening-pay');
    await expect(card).toContainText('Pay and tax so far this year');
    await expect(card.getByTestId('opening-progress')).toHaveText(
      /\d+ of \d+ people accounted for/,
    );
    await expect(card).not.toContainText('₹');
    await expectNoAxeViolations(hr.page, 'go-live with opening pay');
    await hr.context.close();
  });

  await preparer.context.close();
  await verifier.context.close();
});
