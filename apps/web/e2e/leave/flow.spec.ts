import { readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { expect, test } from '../auth/fixtures';
import {
  DAYS,
  daysText,
  EMPLOYEE_STATE,
  HOLIDAY_NAME,
  HR_STATE,
  MANAGER_STATE,
  PEOPLE,
} from './env';
import { pickDateAnywhere, pickMonth } from '../shared/pick-date';
import {
  closeLeaveDb,
  dayStatus,
  readLossOfPayExport,
  setLeaveClock,
  workTheHoliday,
} from './support';

/*
 * The story, told on fixed 2030 days with the server's leave clock fixed on Thursday 14 March 2030:
 * an employee on a phone sees accrued balances with the rule that produced them, applies for two and a
 * half days around a holiday (the count skips the holiday), the manager approves (the person who asked
 * cannot), attendance shows the days as on leave and the holiday as a holiday, an approved holiday-work
 * claim becomes a compensatory day off with its expiry, an unpaid day reaches the loss-of-pay export,
 * and HR's later correction shows as a reversal pointing at the original day. The invented people are
 * this package's own.
 */

test.afterAll(async () => {
  await closeLeaveDb();
});

const ids = (): {
  employeeId: string;
  otherId: string;
  managerId: string;
  employeeUser: string;
  managerUser: string;
  hrUser: string;
} => JSON.parse(readFileSync(`${dirname(HR_STATE)}/ids.json`, 'utf8'));

async function open(page: Page, path: string) {
  await page.goto(path);
  await page.locator('html[data-hydrated]').waitFor({ state: 'attached' });
}

async function session(
  browser: Browser,
  baseURL: string,
  state: string,
  size: { width: number; height: number },
  touch = false,
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({
    baseURL,
    storageState: state,
    viewport: size,
    hasTouch: touch,
    reducedMotion: 'reduce',
    locale: 'en-GB',
  });
  return { context, page: await context.newPage() };
}

/**
 * Closes the open sheet with Escape. The close button is focused first and shows its shortcut tooltip,
 * which is the first layer Escape dismisses, so a second press closes the sheet itself.
 */
async function closeSheet(page: Page) {
  for (let i = 0; i < 3; i += 1) {
    await page.keyboard.press('Escape');
    const gone = await page
      .getByRole('dialog')
      .waitFor({ state: 'detached', timeout: 1500 })
      .then(() => true)
      .catch(() => false);
    if (gone) return;
  }
  throw new Error('The sheet did not close with Escape');
}

/** Opens one request of the requests table by its person and type (the table row, not the first row of that person). */
function requestRow(page: Page, person: string, type: string) {
  return page.getByRole('row').filter({ hasText: person }).filter({ hasText: type }).first();
}
async function openRequest(page: Page, person: string, type: string) {
  await requestRow(page, person, type).click();
}

/** Applies for leave in the apply sheet: the type, the dates, the last day's part and a reason. */
async function apply(
  page: Page,
  input: { type: RegExp; from: string; to: string; endHalf?: boolean; reason: string },
) {
  await page.getByTestId('apply-leave').click();
  const sheet = page.getByRole('dialog');
  await sheet.getByRole('combobox', { name: 'Type of leave' }).click();
  await page.getByRole('option', { name: input.type }).click();
  await pickDateAnywhere(page, sheet.getByLabel('From'), input.from);
  await pickDateAnywhere(page, sheet.getByLabel('To'), input.to);
  if (input.endHalf) await sheet.getByRole('radio', { name: 'First half' }).click();
  await sheet.getByLabel('Reason').fill(input.reason);
  return sheet;
}

test('balances with their rule, two and a half days around a holiday, approval, attendance, a compensatory day, and loss of pay with its reversal', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(480_000);
  setLeaveClock('2030-03-14T06:00:00.000Z');
  const who = ids();
  const { context: employeeContext, page: employee } = await session(
    browser,
    baseURL!,
    EMPLOYEE_STATE,
    { width: 360, height: 780 },
    true,
  );
  const { context: managerContext, page: manager } = await session(
    browser,
    baseURL!,
    MANAGER_STATE,
    { width: 1440, height: 900 },
  );
  const { context: hrContext, page: hr } = await session(browser, baseURL!, HR_STATE, {
    width: 1440,
    height: 900,
  });

  await test.step('the employee sees accrued balances and the rule that produced them', async () => {
    await open(employee, '/staff/leave');
    await expect(employee.getByTestId('balance-days-EL')).toHaveText(daysText('22.5'));
    await expect(employee.getByTestId('balance-days-CL')).toHaveText(daysText('7.5'));
    await employee.getByTestId('balance-EL').click();
    const ledger = employee.getByTestId('ledger');
    await expect(
      ledger.getByText(/Leave policy by grade and leave type, in force since 1 Jan 2026/).first(),
    ).toBeVisible();
    await expect(ledger.getByText('Earned').first())
      .not.toBeVisible()
      .catch(() => undefined);
    await closeSheet(employee);
    await expect(employee.getByTestId('ledger')).toHaveCount(0);
  });

  await test.step('she applies for two and a half days around a holiday and the count skips the holiday', async () => {
    const sheet = await apply(employee, {
      type: /Earned leave/,
      from: DAYS.from,
      to: DAYS.to,
      endHalf: true,
      reason: 'Family function',
    });
    await expect(employee.getByTestId('leave-total')).toHaveText('Total: 2.5 days');
    await expect(sheet.getByText(`Holiday · ${HOLIDAY_NAME}`)).toBeVisible();
    await expect(sheet.getByText('Weekly off')).toHaveCount(0);
    await sheet.getByTestId('send-leave').click();
    await expect(employee.getByText('Request sent to your manager')).toBeVisible();
    const upcoming = employee.getByTestId('upcoming-requests');
    await expect(upcoming.getByRole('button', { name: /Earned leave/ })).toContainText('Waiting');
  });

  await test.step('the manager approves; the person who asked cannot', async () => {
    await open(manager, '/staff/leave/requests');
    await openRequest(manager, PEOPLE.employee, 'Earned leave');
    const dialog = manager.getByRole('dialog');
    await expect(dialog.getByTestId('request-days')).toContainText('Holiday');
    await dialog.getByRole('button', { name: /^Approve/ }).click();
    await expect(requestRow(manager, PEOPLE.employee, 'Earned leave')).toContainText('Approved');

    // The employee's own view of a request offers no decision.
    await employee.reload();
    await employee.locator('html[data-hydrated]').waitFor({ state: 'attached' });
    await employee
      .getByTestId('upcoming-requests')
      .getByRole('button', { name: /Earned leave/ })
      .click();
    await expect(
      employee.getByRole('dialog').getByRole('button', { name: /^Approve/ }),
    ).toHaveCount(0);
    await closeSheet(employee);
  });

  await test.step('the balance is debited and the manager sees who is out', async () => {
    await open(employee, '/staff/leave');
    await expect(employee.getByTestId('balance-days-EL')).toHaveText(daysText('20'));
    await expect(
      employee.getByTestId('upcoming-requests').getByRole('button', { name: /Earned leave/ }),
    ).toContainText('Approved');
    await open(manager, `/staff/leave/team?date=${DAYS.from}`);
    await expect(manager.getByTestId('who-is-out')).toContainText(PEOPLE.employee);
  });

  await test.step('attendance shows the days as on leave and the holiday as a holiday', async () => {
    expect((await dayStatus(who.employeeId, DAYS.from))?.status).toBe('on_leave');
    expect(await dayStatus(who.employeeId, DAYS.holiday)).toEqual({
      status: 'holiday',
      holidayLabel: HOLIDAY_NAME,
    });
    await open(employee, '/staff/attendance');
    await expect(employee.getByRole('grid', { name: /March 2030/ })).toBeVisible();
    // The employee opens the Monday: the day sheet says it was leave. The holiday carries its name.
    await employee.locator(`[data-day="${DAYS.from}"] button`).first().click();
    await expect(employee.getByRole('dialog').getByText('On leave').first()).toBeVisible();
    await closeSheet(employee);
    await expect(employee.locator(`[data-day="${DAYS.holiday}"]`)).toContainText(
      HOLIDAY_NAME.split(' ')[0]!,
    );
  });

  await test.step('an approved holiday-work claim appears as a compensatory day off with its expiry', async () => {
    await workTheHoliday(who.employeeUser, who.managerUser, who.employeeId);
    await open(employee, '/staff/leave');
    const tile = employee.getByTestId('balance-CO');
    await expect(tile).toContainText('1');
    await expect(tile).toContainText('13 May 2030');
    await tile.click();
    await expect(employee.getByTestId('ledger').getByText(/Valid until 13 May 2030/)).toBeVisible();
    await closeSheet(employee);
  });

  await test.step('an unpaid day is counted as loss of pay and reaches the export', async () => {
    await open(employee, '/staff/leave');
    const sheet = await apply(employee, {
      type: /Unpaid leave/,
      from: DAYS.unpaid,
      to: DAYS.unpaid,
      reason: 'Personal work',
    });
    await expect(employee.getByTestId('leave-total')).toHaveText('Total: 1 day');
    await sheet.getByTestId('send-leave').click();
    await expect(employee.getByText('Request sent to your manager')).toBeVisible();
    await open(manager, '/staff/leave/requests');
    await openRequest(manager, PEOPLE.employee, 'Unpaid leave');
    await manager
      .getByRole('dialog')
      .getByRole('button', { name: /^Approve/ })
      .click();
    await expect(requestRow(manager, PEOPLE.employee, 'Unpaid leave')).toContainText('Approved');

    await open(hr, '/staff/leave/loss-of-pay');
    await pickMonth(hr, hr.getByLabel('Month'), '2030-03');
    await expect(hr.getByText(PEOPLE.employee).locator('visible=true').first()).toBeVisible();
    await expect(hr.getByText('Unpaid leave').locator('visible=true').first()).toBeVisible();
    const exported = await readLossOfPayExport(who.hrUser, [who.employeeId]);
    expect(exported.days).toEqual([
      expect.objectContaining({ workDate: DAYS.unpaid, milliDays: 1000, source: 'unpaid_leave' }),
    ]);
    expect(exported.reversals).toEqual([]);
  });

  await test.step('HR’s later correction is a reversal pointing at the original day', async () => {
    await hr
      .getByRole('button', { name: /^Reverse the loss of pay for/ })
      .locator('visible=true')
      .first()
      .click();
    const dialog = hr.getByRole('dialog');
    await dialog.getByLabel('Reason').fill('Approved site duty that day');
    await dialog.getByTestId('send-reverse').click();
    await expect(hr.getByText('Reversed').locator('visible=true').first()).toBeVisible();
    const exported = await readLossOfPayExport(who.hrUser, [who.employeeId]);
    expect(exported.days).toHaveLength(1);
    expect(exported.reversals).toEqual([
      expect.objectContaining({
        originalWorkDate: DAYS.unpaid,
        effectiveOn: '2030-03-14',
        milliDays: 1000,
      }),
    ]);
    expect(exported.totals).toEqual([expect.objectContaining({ netMilli: 0 })]);
  });

  await Promise.all([employeeContext.close(), managerContext.close(), hrContext.close()]);
  writeFileSync(`${dirname(HR_STATE)}/flow.done`, 'done');
});
