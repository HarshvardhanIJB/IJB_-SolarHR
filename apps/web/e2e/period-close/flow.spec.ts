import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '../auth/fixtures';
import {
  DAYS,
  EMPLOYEE_STATE,
  HEAD_STATE,
  HR2_STATE,
  HR_STATE,
  IDS_FILE,
  LEAD_STATE,
  PEOPLE,
} from './env';
import { expectNoRawKeys, open, session } from './helpers';
import {
  closeCloseDb,
  correctAfterClose,
  periodStatus,
  probeLock,
  readNextPeriod,
  readPayable,
  regulariseAbsence,
  type CloseIds,
} from './support';

/*
 * The story, told on fixed days in June and July 2031 with the servers' clocks fixed on Monday 28 July:
 * the lead sees an unexplained absence and sends the person back, the employee regularises it, the lead
 * confirms the team; the head confirms the level above; HR confirms for an absent director and for the
 * top of the line, converts the one remaining absence to loss of pay, and prepares the close, which a
 * second person approves; the days are then frozen (a correction and a leave request are refused),
 * the payable days come out exact for everyone including the joiner and the overtime, and a correction
 * made afterwards arrives as late loss of pay and a reversal in the next period. The people are this
 * package's own.
 */

test.describe.configure({ mode: 'serial' });

test.afterAll(async () => {
  await closeCloseDb();
});

const stored = (): CloseIds & { persons: Record<string, string> } => {
  const raw = JSON.parse(readFileSync(IDS_FILE, 'utf8'));
  return {
    fixture: { persons: raw.persons, entityId: raw.entityId } as CloseIds['fixture'],
    logins: raw.logins,
    periodId: raw.periodId,
    previousId: raw.previousId,
    nextId: raw.nextId,
    deepPeriodId: raw.deepPeriodId,
    persons: raw.persons,
  };
};

const card = (page: Page, name: string) =>
  page.getByTestId('member-card').filter({ hasText: name });

test('the lead sees an unexplained absence and sends the person back', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(180_000);
  const { context, page } = await session(browser, baseURL!, LEAD_STATE);
  await open(page, '/staff/attendance/verification');
  const asha = card(page, PEOPLE.asha);
  await expect(asha.getByTestId('member-issues')).toContainText('Absent on');
  await expect(page.getByTestId('verification-summary')).toBeVisible();
  await asha.getByRole('button', { name: 'Open days' }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByTestId('person-days')).toBeVisible();
  await sheet.getByRole('button', { name: 'Send back to check' }).click();
  await sheet.getByLabel('What should they check?').fill('Please regularise the 15th of July.');
  await sheet.getByRole('button', { name: 'Send back', exact: true }).click();
  await expect(page.getByText('Sent back. They have been told.')).toBeVisible();
  await expectNoRawKeys(page, 'lead after send back');
  await context.close();
});

test('the employee regularises it and the lead confirms the team', async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  await regulariseAbsence(stored());
  const { context, page } = await session(browser, baseURL!, LEAD_STATE);
  await open(page, '/staff/attendance/verification');
  const asha = card(page, PEOPLE.asha);
  await expect(asha).toBeVisible();
  await expect(asha.getByTestId('member-issues')).toHaveCount(0);
  await expect(asha).toContainText('Sent back');
  await page.getByTestId('sign-off').click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(page.getByText('Your team is confirmed')).toBeVisible();
  await expect(card(page, PEOPLE.asha)).toHaveAttribute('data-state', 'confirmed');
  await expectNoRawKeys(page, 'lead after sign-off');
  await context.close();
});

test('the head sees the level below confirmed and confirms in turn', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(180_000);
  const { context, page } = await session(browser, baseURL!, HEAD_STATE);
  await open(page, '/staff/attendance/verification');
  const below = page.getByTestId('below-group').filter({ hasText: PEOPLE.lead });
  await expect(below).toContainText('Confirmed');
  await page.getByTestId('sign-off').click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(page.getByText('Your team is confirmed')).toBeVisible();
  await context.close();
});

test('HR confirms for the absent director and for the top of the line', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(180_000);
  const ids = stored();
  const { context, page } = await session(browser, baseURL!, HR_STATE);
  await open(page, `/staff/attendance/periods/${ids.periodId}`);
  await expect(page.getByTestId('line-status-text')).toContainText('Waiting for');
  const director = page.locator(`[data-testid="line-node"][data-group="${ids.persons.director}"]`);
  await director.getByTestId('confirm-for').first().click();
  const dialog = page.getByRole('dialog');
  // A reason is required for confirming on someone's behalf.
  await expect(dialog.getByRole('button', { name: 'Confirm', exact: true })).toBeDisabled();
  await dialog.getByLabel('Why').fill('Director is away this week.');
  await dialog.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(page.getByText('1 person confirmed.')).toBeVisible();
  const top = page.locator('[data-testid="line-node"][data-group="hr"]');
  await top.getByTestId('confirm-for').first().click();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(page.getByText('Every level is confirmed')).toBeVisible();
  await expectNoRawKeys(page, 'line, all confirmed');
  await context.close();
});

test('HR turns the remaining absence into loss of pay and the manager approves overtime', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const ids = stored();
  const lead = await session(browser, baseURL!, LEAD_STATE);
  await open(lead.page, `/staff/attendance/overtime?period=${ids.periodId}`);
  const row = lead.page.getByTestId('overtime-row').filter({ hasText: PEOPLE.asha });
  await expect(row).toContainText('1h 15m counted');
  await row.getByRole('button', { name: 'Details' }).click();
  await lead.page
    .getByRole('dialog')
    .getByRole('button', { name: /^Approve/ })
    .click();
  await expect(
    lead.page.getByTestId('overtime-row').filter({ hasText: PEOPLE.asha }),
  ).toHaveAttribute('data-status', 'approved');
  await lead.context.close();

  const { context, page } = await session(browser, baseURL!, HR_STATE);
  await open(page, `/staff/attendance/periods/${ids.periodId}/close`);
  await expect(
    page.getByTestId('check').filter({ has: page.getByText('Absences nothing explains') }),
  ).toHaveAttribute('data-count', '1');
  await expect(page.getByTestId('prepare-close')).toBeDisabled();
  await page.getByTestId('convert-absences').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Turn into loss of pay' }).click();
  await expect(page.getByText('1 day turned into loss of pay.')).toBeVisible();
  await expect(page.getByRole('status').getByText('Ready to close')).toBeVisible();
  await context.close();
});

test('HR prepares the close and a second person approves it', async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const ids = stored();
  const hr = await session(browser, baseURL!, HR_STATE);
  await open(hr.page, `/staff/attendance/periods/${ids.periodId}/close`);
  await hr.page.getByTestId('prepare-close').click();
  await hr.page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Prepare', exact: true })
    .click();
  await expect(hr.page.getByTestId('close-request')).toBeVisible();
  // The person who prepared it cannot approve it.
  await expect(
    hr.page.getByText('You prepared this close, so someone else has to approve it.'),
  ).toBeVisible();
  await hr.context.close();

  const second = await session(browser, baseURL!, HR2_STATE);
  await open(second.page, `/staff/attendance/periods/${ids.periodId}/close`);
  await second.page.getByTestId('close-decision').getByRole('button', { name: 'Approve' }).click();
  await expect(second.page.getByText('This period is closed').first()).toBeVisible();
  await expectNoRawKeys(second.page, 'close, closed');
  await second.context.close();
  expect(await periodStatus(ids.periodId)).toEqual({ status: 'closed', currentVersion: 1 });
});

test('the days are frozen: a correction and a leave request inside the period are refused', async () => {
  const refused = await probeLock(stored());
  expect(refused.correction).toBe('errors.attendance.periodClosed');
  expect(refused.leave).toBe('errors.leave.periodClosed');
});

test('payable days are exact for everyone, including the joiner, loss of pay and overtime', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(180_000);
  const ids = stored();
  const { context, page } = await session(browser, baseURL!, HR_STATE);
  await open(page, `/staff/attendance/periods/${ids.periodId}/register`);
  const table = page.getByTestId('register');
  const row = (name: string) => table.getByRole('row', { name: new RegExp(name) });
  const cell = (name: string, n: number) => row(name).getByRole('cell').nth(n);
  // Columns: days employed, paid days, loss of pay, working days, late, reversals, overtime, holiday work.
  await expect(cell(PEOPLE.asha, 0)).toContainText('30 / 30');
  await expect(cell(PEOPLE.asha, 6)).toHaveText('1:15');
  await expect(cell(PEOPLE.chetan, 0)).toContainText('14 / 30');
  await expect(row(PEOPLE.chetan)).toContainText(`Joined`);
  await expect(cell(PEOPLE.dev, 1)).toHaveText('29');
  await expect(cell(PEOPLE.dev, 2)).toHaveText('1');
  await expectNoRawKeys(page, 'register');
  await context.close();

  const dev = await readPayable(ids, ids.persons.dev!);
  expect(dev.people[0]).toMatchObject({
    lopDays: '1',
    paidDays: '29',
    timeInput: { lopDays: '1' },
  });
  const chetan = await readPayable(ids, ids.persons.chetan!);
  expect(chetan.people[0]).toMatchObject({ daysEmployed: '14', joinedInPeriod: true });
  expect(DAYS.joined).toBe(chetan.people[0]!.employedFrom);
});

test('a correction made afterwards is late loss of pay and a reversal in the next period', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const ids = stored();
  await correctAfterClose(ids);
  const next = await readNextPeriod(ids);
  const asha = next.people.find((p) => p.personName === PEOPLE.asha)!;
  expect(asha.lateLop).toEqual([expect.objectContaining({ periodFrom: '2031-06-26', days: '1' })]);
  const dev = next.people.find((p) => p.personName === PEOPLE.dev)!;
  expect(dev.earlierReversals).toEqual([
    expect.objectContaining({
      periodFrom: '2031-06-26',
      days: '1',
      originalWorkDate: DAYS.devAbsent,
    }),
  ]);
  // The closed period is untouched.
  expect((await readPayable(ids, ids.persons.dev!)).people[0]!.lopDays).toBe('1');

  const { context, page } = await session(browser, baseURL!, HR_STATE);
  await open(page, `/staff/attendance/periods/${ids.nextId}/register`);
  const table = page.getByTestId('register');
  const cell = (name: string, n: number) =>
    table
      .getByRole('row', { name: new RegExp(name) })
      .getByRole('cell')
      .nth(n);
  await expect(page.getByText('Preview, not final')).toBeVisible();
  await expect(cell(PEOPLE.asha, 4)).toHaveText('1');
  await expect(cell(PEOPLE.dev, 5)).toHaveText('1');
  await context.close();

  // The closed period lists what was raised since, and the employee sees the closed marker on a frozen day.
  const hr = await session(browser, baseURL!, HR_STATE);
  await open(hr.page, `/staff/attendance/periods/${ids.periodId}/close`);
  await expect(hr.page.getByTestId('adjustments')).toContainText(PEOPLE.asha);
  await expect(hr.page.getByTestId('versions')).toContainText('Version 1');
  await hr.context.close();

  const employee = await session(browser, baseURL!, EMPLOYEE_STATE);
  await open(employee.page, '/staff/attendance');
  await employee.page
    .getByRole('grid')
    .getByRole('gridcell', { name: /^Thursday, 10 July 2031/ })
    .click();
  await expect(employee.page.getByTestId('closed-day')).toContainText('Closed');
  // A closed day takes no correction.
  await expect(employee.page.getByTestId('ask-correction')).toHaveCount(0);
  await employee.context.close();
});

test('overtime that was worked out and came to nothing says so, and people without a shift are named with the way out', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const ids = stored();
  const { context, page } = await session(browser, baseURL!, HR_STATE);
  // Worked out, nothing found: "No overtime", with the day it was worked out.
  await open(page, `/staff/attendance/overtime?period=${ids.previousId}`);
  await expect(page.getByTestId('not-computed')).toContainText('has not been worked out yet');
  await page.getByTestId('compute-overtime').click();
  const none = page.getByTestId('computed-nothing');
  await expect(none).toContainText('No overtime in this period');
  await expect(none).toContainText('It was worked out on');
  await expect(page.getByTestId('not-computed')).toHaveCount(0);
  // A line with working days that have no shift: the screen says how many people and where to fix it.
  await open(page, `/staff/attendance/overtime?period=${ids.deepPeriodId}`);
  await expect(page.getByTestId('not-computed')).toBeVisible();
  await page.getByTestId('compute-overtime').click();
  const banner = page.getByTestId('no-shift');
  await expect(banner).toContainText('1 person has working days without a shift');
  await expect(banner).toContainText(
    'Give them a shift, or set a default roster in Attendance settings.',
  );
  await expect(banner.getByRole('link', { name: 'Open the rosters' })).toHaveAttribute(
    'href',
    '/staff/attendance/rosters',
  );
  await expectNoRawKeys(page, 'overtime, people without a shift');
  await context.close();
});
