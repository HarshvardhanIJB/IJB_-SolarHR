import { devices, expect, test } from '@playwright/test';
import { hydrated, settle } from '../auth/fixtures';
import { EMPLOYEE_STATE, HR2_STATE, HR_STATE, MANAGER_STATE, PEOPLE } from './env';
import { askToAcknowledge, closeAllHomeDbs, joinedOn, readIds } from './support';

/*
 * The story, with the people of the setup and the server's clocks fixed on Friday 6 November 2026.
 * An employee on a phone-width screen punches in from the home, sees her leave balance and a task, and
 * opens it. Her manager sees who is in and who is on leave, a leave request and a correction waiting,
 * approves the leave from the inbox with a comment and sends the correction back. The employee's home
 * shows the outcome. An HR administrator sees approvals of four kinds from different parts of the company
 * in one list, approves two leave requests together, opens a bank change through its link (it is decided
 * in People, never from the inbox), and hands her approvals to the other HR administrator, who then sees
 * the work marked as delegated.
 */

test.describe.configure({ mode: 'serial' });

test.afterAll(async () => {
  await closeAllHomeDbs();
});

const phone = {
  ...devices['Desktop Chrome'],
  viewport: { width: 360, height: 780 },
  hasTouch: true,
  deviceScaleFactor: 2,
};

test('the employee punches in from the home, sees her leave and a task, and opens it', async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const context = await browser.newContext({
    ...phone,
    storageState: EMPLOYEE_STATE,
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  await page.goto('/staff');
  await hydrated(page);
  await expect(page.getByRole('heading', { name: 'Hello, Asha' })).toBeVisible();
  await expect(page.getByTestId('home-punch-state')).toHaveText('Not punched in yet');
  await expect(page.getByTestId('home-leave-balances')).toContainText('Earned leave');
  // The tasks of the joiner for IT support, which she holds.
  const task = page.getByTestId('need-joining_task').first();
  await expect(task).toContainText('Demo-Joining');
  await page.getByTestId('home-punch-button').click();
  await expect(page.getByTestId('home-punch-state')).toContainText('In since 10:00 am');
  await task.click();
  await expect(page).toHaveURL(/\/staff\/joining\/tasks$/);
  await expect(page.getByText('Issue a laptop').first()).toBeVisible();
  await context.close();
});

test('the manager sees who is in, approves the leave with a comment and sends the correction back', async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const context = await browser.newContext({
    storageState: MANAGER_STATE,
    viewport: { width: 1440, height: 900 },
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  await page.goto('/staff');
  await hydrated(page);
  await expect(page.getByTestId('need-approvals')).toHaveCount(2);

  await page.goto('/staff/team');
  await hydrated(page);
  await expect(page.getByTestId('team-member-in').filter({ hasText: PEOPLE.asha })).toBeVisible();
  await expect(
    page.getByTestId('team-member-on_leave').filter({ hasText: PEOPLE.bala }),
  ).toBeVisible();
  await expect(page.getByTestId('team-waiting').getByRole('link')).toHaveCount(2);
  await expect(page.getByTestId('team-calendar')).toContainText(PEOPLE.chetan);

  await page.goto('/staff/approvals');
  await hydrated(page);
  await page.getByTestId('inbox-open-leave.request').click();
  const detail = page.getByTestId('request-detail');
  await expect(detail).toContainText(`Asked by ${PEOPLE.asha}`);
  await page.getByTestId('decision-comment').fill('Enjoy the break, the team is covered.');
  await page.getByTestId('decision-approve').click();
  await expect(page.getByText('Approved', { exact: true }).first()).toBeVisible();
  await expect(page.getByTestId('inbox-open-leave.request')).toHaveCount(0);

  await page.getByTestId('inbox-open-attendance.regularisation').click();
  await page.getByTestId('decision-send-back').click();
  const confirm = page.getByTestId('decision-confirm');
  await expect(confirm).toBeDisabled();
  await page.getByTestId('decision-comment').fill('Please attach the note from the site engineer.');
  await confirm.click();
  await expect(page.getByTestId('inbox-row')).toHaveCount(0);
  await context.close();
});

test('the employee’s home shows the outcome', async ({ browser }) => {
  test.setTimeout(180_000);
  const context = await browser.newContext({
    ...phone,
    storageState: EMPLOYEE_STATE,
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  await page.goto('/staff');
  await hydrated(page);
  await expect(page.getByTestId('need-sent_back')).toContainText('Sent back to you');
  await expect(page.getByTestId('home-leave-balances')).toBeVisible();
  await expect(page.getByText('Waiting for a decision')).toHaveCount(0);
  const requests = page.getByTestId('home-requests');
  await expect(requests).toContainText('Approved');
  await expect(requests).toContainText('Sent back');
  await page.getByTestId('need-sent_back').click();
  await expect(page.getByTestId('request-detail')).toContainText(
    'Please attach the note from the site engineer.',
  );
  await context.close();
});

test('HR sees four kinds in one list, approves two leave requests together and opens the bank change', async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const context = await browser.newContext({
    storageState: HR_STATE,
    viewport: { width: 1440, height: 900 },
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  await page.goto('/staff/approvals');
  await hydrated(page);
  for (const kind of [
    'leave.request',
    'attendance.regularisation',
    'org.position_change',
    'people.bank_change',
  ]) {
    await expect(page.getByTestId(`inbox-open-${kind}`).first(), kind).toBeVisible();
  }
  // Only routine kinds can be ticked.
  const bankRow = page
    .getByTestId('inbox-row')
    .filter({ has: page.getByTestId('inbox-open-people.bank_change') });
  await expect(bankRow).toHaveCount(1);
  await expect(bankRow.getByRole('checkbox')).toHaveCount(0);
  const leaveRows = page
    .getByTestId('inbox-row')
    .filter({ has: page.getByTestId('inbox-open-leave.request') });
  await expect(leaveRows).toHaveCount(2);
  for (const row of await leaveRows.all()) await row.getByRole('checkbox').check();
  await page.getByTestId('bulk-approve').click();
  await expect(page.getByText('2 requests approved')).toBeVisible();
  await expect(page.getByTestId('inbox-open-leave.request')).toHaveCount(0);

  // A bank account change is decided in People: the inbox shows it and opens that screen.
  await page.getByTestId('inbox-open-people.bank_change').click();
  await expect(page.getByTestId('request-detail')).toContainText('This one is decided in People');
  await expect(page.getByTestId('decision-approve')).toHaveCount(0);
  await page.getByTestId('open-in-module').click();
  await expect(page).toHaveURL(/\/staff\/people$/);

  // Hands the approvals to the other HR administrator.
  await page.goto('/staff/approvals?tab=delegations');
  await hydrated(page);
  await page.getByTestId('delegation-new').click();
  await page.getByTestId('delegate-search').fill('Rohit');
  await page
    .getByTestId('delegate-results')
    .getByRole('button', { name: new RegExp(PEOPLE.hr2) })
    .click();
  await expect(page.getByTestId('delegate-picked')).toHaveText(PEOPLE.hr2);
  await page.getByTestId('delegation-save').click();
  await expect(page.getByTestId('delegation-list')).toContainText(
    `You hand your approvals to ${PEOPLE.hr2}`,
  );
  await settle(page);
  await context.close();
});

test('the delegate sees the work marked as delegated, and what they asked for says someone else decides', async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const context = await browser.newContext({
    storageState: HR2_STATE,
    viewport: { width: 1440, height: 900 },
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  await page.goto('/staff/approvals');
  await hydrated(page);
  await expect(
    page.getByTestId('inbox-row').getByText(`Delegated by ${PEOPLE.hr}`).first(),
  ).toBeVisible();
  await page.goto('/staff/approvals?tab=mine');
  await hydrated(page);
  await expect(page.getByTestId('mine-list')).toContainText(
    'You asked for this, someone else decides.',
  );
  await page
    .getByTestId('mine-list')
    .getByRole('button', { name: /Freeze position/ })
    .click();
  await expect(page.getByTestId('maker-cannot-approve')).toBeVisible();
  await context.close();
});

test('an employee who never joined through the module acknowledges a policy from the Company page', async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const ids = readIds();
  const title = await askToAcknowledge(ids.logins.hr, ids.fixture.persons.asha);
  const context = await browser.newContext({
    storageState: EMPLOYEE_STATE,
    viewport: { width: 1440, height: 900 },
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  // The welcome page answers a non-joiner with an error: nothing here may ask it, or follow to it.
  const welcomeCalls: string[] = [];
  page.on('response', (response) => {
    if (/joining\.me\.welcome\b/.test(response.url()) && !response.url().includes('welcomeOpen'))
      welcomeCalls.push(`${response.status()} ${response.url()}`);
  });
  await page.goto('/staff');
  await hydrated(page);
  // The home carries one row for it, which leads to the Company page and not to the joiner's welcome.
  const row = page.getByTestId('need-acknowledgement');
  await expect(row).toBeVisible();
  await expect(row).toContainText('1 policy to acknowledge');
  await row.click();
  await expect(page).toHaveURL(/\/staff\/company$/);
  await hydrated(page);
  const card = page.getByTestId('company-policies-card');
  await expect(card).toContainText('1 to acknowledge');
  const policy = card.getByTestId('policy-row').filter({ hasText: title });
  await expect(policy).toHaveAttribute('data-status', 'requested');
  await expect(card.getByText('Nothing to show yet')).toHaveCount(0);
  // Read it first (it opens in its own tab), then sign.
  await expect(policy.getByTestId('sign-policy')).toBeDisabled();
  await expect(policy.getByText('Read it first, then sign.')).toBeVisible();
  await policy.getByTestId('open-policy').click();
  await expect(policy.getByTestId('sign-policy')).toBeEnabled();
  await policy.getByTestId('sign-policy').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByTestId('typed-name').fill(PEOPLE.asha);
  await dialog.getByRole('checkbox').check();
  await dialog.getByTestId('sign-submit').click();
  await expect(dialog).toBeHidden();
  // The row now says it was acknowledged, with the date, and nothing is left to do.
  await expect(policy).toHaveAttribute('data-status', 'signed');
  await expect(policy.getByText(/Signed \d{1,2} [A-Za-z]{3,4} \d{4}/)).toBeVisible();
  await expect(card).toContainText('Nothing left to acknowledge');
  // The home no longer has the row, and the joining section's tabs ask only a question that has an answer.
  await page.goto('/staff');
  await hydrated(page);
  await expect(page.getByTestId('need-acknowledgement')).toHaveCount(0);
  await page.goto('/staff/joining/tasks');
  await hydrated(page);
  expect(welcomeCalls, 'the welcome page was asked of someone who never joined').toEqual([]);
  await context.close();
});

test('an ordinary employee sees who joined this month, though the directory shows them nobody', async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const ids = readIds();
  // Dev joins on Monday the 2nd; the story's "today" is Friday the 6th.
  await joinedOn(ids.fixture.persons.dev, '2026-11-02');
  const context = await browser.newContext({
    storageState: EMPLOYEE_STATE,
    viewport: { width: 1440, height: 900 },
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  await page.goto('/staff/company');
  await hydrated(page);
  const joiners = page.getByTestId('company-joiners');
  const dev = joiners.getByRole('listitem').filter({ hasText: PEOPLE.fuzzy });
  await expect(dev).toContainText('2 Nov');
  await expect(dev).toContainText('Joined');
  // Name, job title, department and the date: no contact details, and nothing to open.
  await expect(dev).not.toContainText(/@|\+91/);
  await expect(dev.getByRole('link')).toHaveCount(0);
  await context.close();
});
