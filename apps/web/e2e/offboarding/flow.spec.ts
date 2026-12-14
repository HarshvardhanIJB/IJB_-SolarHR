import { randomBytes } from 'node:crypto';
import type { Browser, Page } from '@playwright/test';
import { expect, hydrated, test } from '../auth/fixtures';
import { totpCode } from '../auth/totp';
import { pickDate } from '../rules/helpers';
import {
  OFF_APPROVER_STATE,
  OFF_HR_STATE,
  OFF_IT_STATE,
  OFF_MANAGER_STATE,
  OFF_OFFICE_STATE,
  OFF_PAYROLL_STATE,
  OFF_PEOPLE,
  OFF_SEATS,
  OFF_STORY_STATE,
  OFF_TARGET_STATE,
  addDays,
  dayFirst,
} from './env';
import {
  caseOf,
  closeOffDb,
  makeLetters,
  query,
  readEnv,
  resignedDaysAgo,
  runDaily,
  today,
} from './support';

/*
 * One exit from resignation to left, by different signed-in users, one screen per step: Lata
 * resigns; her manager accepts; HR approves a last working day; each department clears its item
 * and the asset clearance is approved with one recovery; payroll finds the settlement already open
 * with the last day, reason and notice days, and the recovery once computed again, typed by nobody;
 * after the last working day her staff access is gone, the letters are signed by an authorised
 * signatory and she downloads them; the seat is vacant in the org chart and the vacancies list,
 * and a replacement requisition is raised for it. Then a termination: its person sees nothing
 * before approval, and neither its raiser nor its person can approve it.
 *
 * Her resignation is backdated by the support code right after she sends it (as if sent ten days
 * ago), so the last working day can be yesterday and the steps after it run on the real date.
 */

test.describe.configure({ mode: 'serial' });
test.setTimeout(120_000);
test.afterAll(closeOffDb);

const DESKTOP = { width: 1440, height: 900 };

async function open(browser: Browser, baseURL: string, storageState?: string): Promise<Page> {
  const [a, b, c] = randomBytes(3);
  const context = await browser.newContext({
    baseURL,
    ...(storageState ? { storageState } : {}),
    viewport: DESKTOP,
    locale: 'en-GB',
    reducedMotion: 'reduce',
    extraHTTPHeaders: { 'x-forwarded-for': `10.${a}.${b}.${(c! % 250) + 1}` },
  });
  const page = await context.newPage();
  const goto = page.goto.bind(page);
  page.goto = async (url, options) => {
    const response = await goto(url, options);
    await hydrated(page);
    return response;
  };
  return page;
}

async function choose(page: Page, label: string, option: string) {
  await page.getByRole('combobox', { name: label }).first().click();
  await page.getByRole('option', { name: option }).click();
}

const yesterday = () => addDays(today(), -1);

test('the employee resigns from her own page', async ({ browser, baseURL }) => {
  const page = await open(browser, baseURL!, OFF_STORY_STATE);
  await page.goto('/staff/me/exit');
  await page.getByTestId('resign-note').fill('I am joining a family business.');
  await page.getByTestId('resign-send').click();
  await expect(page.getByTestId('my-exit')).toBeVisible();
  await expect(page.getByRole('main')).toContainText('Waiting for approval');
  await expect(page.getByRole('main')).toContainText('Manager accepts');
  const env = readEnv();
  const { id } = await caseOf(env.persons.story);
  await resignedDaysAgo(id, 10);
  await page.context().close();
});

test('her manager accepts; the employee cannot decide her own exit', async ({
  browser,
  baseURL,
}) => {
  const env = readEnv();
  const { id } = await caseOf(env.persons.story);
  const manager = await open(browser, baseURL!, OFF_MANAGER_STATE);
  await manager.goto(`/staff/people/exits/${id}`);
  const decide = manager.getByTestId('decide');
  await expect(decide).toContainText('Manager accepts');
  // A manager accepts; the last working day is HR's to set.
  await expect(manager.getByTestId('approve-last-day')).toHaveCount(0);
  await decide.getByRole('button', { name: 'Accept' }).click();
  await expect(manager.getByTestId('decide')).toHaveCount(0);
  await manager.context().close();

  const employee = await open(browser, baseURL!, OFF_STORY_STATE);
  await employee.goto(`/staff/people/exits/${id}`);
  await expect(employee.getByTestId('decide')).toHaveCount(0);
  await expect(employee.getByRole('main')).toContainText('This is not here');
  await employee.context().close();
});

test('HR approves with the last working day', async ({ browser, baseURL }) => {
  const env = readEnv();
  const { id } = await caseOf(env.persons.story);
  const page = await open(browser, baseURL!, OFF_APPROVER_STATE);
  await page.goto(`/staff/people/exits/${id}`);
  await expect(page.getByTestId('decide')).toContainText('HR approves');
  await pickDate(
    page,
    page.getByTestId('approve-last-day').getByRole('button').first(),
    yesterday(),
  );
  // Ten days into her notice: the rest is released at her request, with a reason.
  if (await page.getByRole('combobox', { name: 'Why the notice is shorter' }).isVisible()) {
    await choose(page, 'Why the notice is shorter', 'Early release at the person’s request');
    await page.getByTestId('approve-release-reason').fill('Agreed handover is complete');
  }
  await page.getByTestId('approve-exit').click();
  await expect(page.getByTestId('decide')).toHaveCount(0);
  const main = page.getByRole('main');
  await expect(main).toContainText('Serving notice');
  await expect(page.getByTestId('last-day')).toHaveText(dayFirst(yesterday()));
  await expect(page.getByTestId('settlement')).toContainText('Waiting on clearance');
  await page.context().close();
});

test('the draft settlement says why it cannot be sent, with the exit, before anyone presses', async ({
  browser,
  baseURL,
}) => {
  const env = readEnv();
  const { id } = await caseOf(env.persons.story);
  const [row] = await query<{ settlement_id: string }>(
    `select settlement_id from exit_cases where id = $1`,
    [id],
  );
  const page = await open(browser, baseURL!, OFF_PAYROLL_STATE);
  await page.goto(`/staff/payroll/settlements/${row!.settlement_id}`);
  const blocked = page.getByTestId('blocked');
  await expect(blocked).toContainText('Exit clearance is not complete.');
  await expect(blocked.getByRole('link', { name: 'Open the exit' })).toHaveAttribute(
    'href',
    `/staff/people/exits/${id}`,
  );
  await expect(page.getByTestId('send')).toBeDisabled();
  await page.context().close();
});

for (const [desk, state, item] of [
  ['IT', OFF_IT_STATE, 'IT'],
  ['administration', OFF_OFFICE_STATE, 'Administration'],
  ['payroll', OFF_PAYROLL_STATE, 'Finance'],
  ['HR', OFF_HR_STATE, 'HR'],
] as const) {
  test(`the ${desk} desk clears its item`, async ({ browser, baseURL }) => {
    const page = await open(browser, baseURL!, state);
    await page.goto('/staff/people/exits/clearance');
    const sign = page.getByRole('button', {
      name: `Sign off: ${item} for ${OFF_PEOPLE.story}`,
      exact: true,
    });
    await sign.click();
    // The button goes once the sign-off is saved; the row then says so.
    await expect(sign).toHaveCount(0);
    const row = page
      .getByTestId('queue-item')
      .filter({ hasText: `${item}:` })
      .filter({ hasText: OFF_PEOPLE.story });
    await expect(row.getByText('Cleared', { exact: true })).toBeVisible();
    await page.context().close();
  });
}

test('the asset clearance is approved with one recovery', async ({ browser, baseURL }) => {
  const env = readEnv();
  const hr = await open(browser, baseURL!, OFF_HR_STATE);
  await hr.goto(`/staff/assets/clearance/${env.persons.story}`);
  await hr.getByTestId('start-clearance').click();
  const line = hr.getByTestId('clearance-line').filter({ hasText: 'Safety helmet' });
  await line.getByRole('combobox', { name: 'What happened' }).click();
  await hr.getByRole('option', { name: 'Not returned', exact: true }).click();
  await line.getByTestId('save-line').click();
  await expect(line.getByText('Not marked')).toHaveCount(0);
  await hr.getByTestId('submit-clearance').click();
  await expect(hr.getByText('Sent for approval')).toBeVisible();
  await hr.context().close();

  const approver = await open(browser, baseURL!, OFF_APPROVER_STATE);
  await approver.goto(`/staff/assets/clearance/${env.persons.story}`);
  await approver.getByTestId('approve').click();
  await expect(
    approver.getByText('The final settlement picks up the amounts below.'),
  ).toBeVisible();
  await approver.context().close();
});

test('payroll finds the settlement open with what the exit knows, and the recovery nobody typed', async ({
  browser,
  baseURL,
}) => {
  const env = readEnv();
  const { id } = await caseOf(env.persons.story);
  const [row] = await query<{ settlement_id: string; required: number }>(
    `select settlement_id, notice_required_days as required from exit_cases where id = $1`,
    [id],
  );
  const [settlement] = await query<{
    last_working_day: string;
    reason: string;
    notice_served_days: number;
    notice_required_days: number;
  }>(
    `select last_working_day::text, reason, notice_served_days, notice_required_days
       from settlements where id = $1`,
    [row!.settlement_id],
  );
  // Opened at approval with the case's facts: ten days served of the grade's notice.
  expect(settlement).toEqual({
    last_working_day: yesterday(),
    reason: 'resignation',
    notice_served_days: 10,
    notice_required_days: row!.required,
  });
  const page = await open(browser, baseURL!, OFF_PAYROLL_STATE);
  await page.goto(`/staff/payroll/settlements/${row!.settlement_id}`);
  // Approved after the settlement was opened: the clearance makes it stale until computed again.
  const stale = page.getByTestId('stale');
  await expect(stale).toContainText('The asset register’s approved recoveries changed.');
  await stale.getByRole('button', { name: 'Compute again' }).click();
  await expect(page.getByTestId('stale')).toHaveCount(0);
  const register = page.getByTestId('register-recovery');
  await expect(register).toHaveCount(1);
  await expect(register).toContainText('Safety helmet');
  await expect(register).toContainText('Approved in the asset clearance');
  // Nobody typed it: there is no typed recovery.
  await expect(page.getByTestId('recovery-row')).toHaveCount(0);
  await page.context().close();
});

test('after the last working day her staff access is gone', async ({ browser, baseURL }) => {
  const env = readEnv();
  const result = await runDaily();
  expect(result.left).toBeGreaterThanOrEqual(1);
  const { stage } = await caseOf(env.persons.story);
  expect(stage).toBe('left');
  // Her earlier session ended with her staff access.
  const page = await open(browser, baseURL!, OFF_STORY_STATE);
  await page.goto('/staff/me/exit');
  await expect(page).toHaveURL(/\/staff\/sign-in/);
  await page.context().close();
});

test('HR prepares the letters with an authorised signatory', async ({ browser, baseURL }) => {
  const env = readEnv();
  const { id } = await caseOf(env.persons.story);
  const page = await open(browser, baseURL!, OFF_HR_STATE);
  await page.goto(`/staff/people/exits/${id}`);
  const letters = page.getByTestId('letters');
  await choose(page, 'Authorised signatory', OFF_PEOPLE.approver);
  await letters.getByTestId('prepare-letters').click();
  await expect(letters.getByTestId('letter')).toHaveCount(2);
  expect(await makeLetters()).toMatchObject({ failed: 0 });
  await page.reload();
  await expect(page.getByTestId('letter').filter({ hasText: 'Relieving letter' })).toContainText(
    'Waiting for signature',
  );
  await page.context().close();
});

test('the signatory signs both letters', async ({ browser, baseURL }) => {
  const env = readEnv();
  const { id } = await caseOf(env.persons.story);
  const page = await open(browser, baseURL!, OFF_APPROVER_STATE);
  await page.goto(`/staff/people/exits/${id}`);
  for (const kind of ['Relieving letter', 'Experience letter']) {
    await page
      .getByTestId('letter')
      .filter({ hasText: kind })
      .getByRole('button', { name: 'Sign' })
      .click();
    const box = page.getByTestId('letter-sign');
    await box.getByTestId('typed-name').fill(OFF_PEOPLE.approver);
    await box.getByTestId('sign-agree').click();
    await box.getByTestId('sign-submit').click();
    await expect(page.getByTestId('letter').filter({ hasText: kind })).toContainText('Signed');
  }
  await page.context().close();
});

test('the former employee signs in again, sees only her own things and downloads her letters', async ({
  browser,
  baseURL,
}) => {
  const env = readEnv();
  const page = await open(browser, baseURL!);
  const headers = { origin: baseURL! };
  const signIn = await page.request.post('/api/auth/sign-in/email', {
    headers,
    data: { email: env.story.email, password: env.story.password },
  });
  expect(signIn.ok()).toBe(true);
  // Another 30-second step than the one used when she enrolled.
  const verify = await page.request.post('/api/auth/two-factor/verify-totp', {
    headers,
    data: { code: totpCode(env.story.secret) },
  });
  expect(verify.ok()).toBe(true);
  await page.goto('/staff/me/exit');
  const letters = page.getByTestId('my-letters');
  await expect(letters).toContainText('Relieving letter');
  await expect(letters).toContainText('Experience letter');
  const answer = page.waitForResponse((r) => r.url().includes('offboarding.mine.letter'));
  await page.getByTestId('download-relieving').click();
  // The signed link the page was given opens the PDF itself.
  const link = /"url":("(?:[^"\\]|\\.)*")/.exec(await (await answer).text())?.[1];
  const file = await page.request.get(JSON.parse(link ?? '""') as string);
  expect(file.ok()).toBe(true);
  expect((await file.body()).subarray(0, 5).toString()).toBe('%PDF-');
  // No staff screen is hers any more.
  await page.goto('/staff/people/exits');
  await expect(page.getByTestId('exit-row')).toHaveCount(0);
  await page.context().close();
});

test('the seat is vacant in the org chart and the vacancies list, and a requisition is raised for it', async ({
  browser,
  baseURL,
}) => {
  const page = await open(browser, baseURL!, OFF_HR_STATE);
  await page.goto(`/staff/organisation/headcount/seats?show=open`);
  await expect(page.getByRole('main')).toContainText(OFF_SEATS.story);
  await page.goto('/staff/organisation/chart');
  await page.getByRole('combobox', { name: 'Find a position or person' }).click();
  await page.keyboard.type(OFF_SEATS.story);
  await page.getByRole('option').first().click();
  const vacant = page.locator('[role="treeitem"][data-vacant]:focus');
  await expect(vacant).toBeVisible();
  await vacant.getByRole('button', { name: /^Hire/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Requisition draft' });
  await expect(sheet.getByTestId('requisition-draft')).toContainText(OFF_SEATS.story);
  await sheet.getByRole('button', { name: 'Continue to requisition' }).click();
  await expect(page).toHaveURL(/\/staff\/hiring\/requisitions\/[0-9a-f-]+/);
  await page.context().close();
});

test('a termination: its person sees nothing before approval; its raiser and its person cannot approve it', async ({
  browser,
  baseURL,
}) => {
  const env = readEnv();
  const hr = await open(browser, baseURL!, OFF_HR_STATE);
  await hr.goto('/staff/people/exits/new');
  await hr.getByRole('searchbox', { name: 'Find a person by name' }).fill('Tarun Demo-Ex');
  await hr.getByTestId('person-option').filter({ hasText: OFF_PEOPLE.target }).click();
  await choose(hr, 'Kind of exit', 'Termination');
  await pickDate(hr, hr.getByTestId('last-day').getByRole('button').first(), addDays(today(), 90));
  await hr.getByTestId('exit-note').fill('Repeated breach of the site safety rules (invented).');
  await hr.getByTestId('raise-exit').click();
  await expect(hr).toHaveURL(/\/staff\/people\/exits\/[0-9a-f-]+$/);
  // Whoever raised it does not decide it.
  await expect(hr.getByTestId('decide')).toHaveCount(0);
  const caseUrl = hr.url();
  await hr.context().close();

  const person = await open(browser, baseURL!, OFF_TARGET_STATE);
  await person.goto('/staff/me/exit');
  await expect(person.getByTestId('resign')).toBeVisible();
  await expect(person.getByRole('main')).not.toContainText('Termination');
  await person.goto(caseUrl);
  await expect(person.getByTestId('decide')).toHaveCount(0);
  await person.context().close();

  const approver = await open(browser, baseURL!, OFF_APPROVER_STATE);
  await approver.goto(caseUrl);
  await approver.getByTestId('approve-exit').click();
  await expect(approver.getByTestId('decide')).toHaveCount(0);
  await expect(approver.getByRole('main')).toContainText('Serving notice');
  await approver.context().close();

  const after = await open(browser, baseURL!, OFF_TARGET_STATE);
  await after.goto('/staff/me/exit');
  await expect(after.getByTestId('my-exit')).toBeVisible();
  await expect(after.getByRole('main')).toContainText('HR will share the details');
  await expect(after.getByRole('main')).not.toContainText('Termination');
  // The grounds stay with HR.
  await expect(after.getByRole('main')).not.toContainText('breach');
  await after.context().close();
  expect((await caseOf(env.persons.target)).stage).toBe('approved');
});
