import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { zonedMs } from '@solarhr/module-attendance/client';
import type { Browser, Page } from '@playwright/test';
import { expect, hydrated, test } from '../auth/fixtures';
import { enrolTotp, finishEnrolment, requestCandidateCode, typeCode } from '../auth/flows';
import { latestOtp, otpCount } from '../auth/otp';
import { closeOrgDb } from '../org/db';
import { ATTENDANCE_CLOCK_FILE } from '../attendance/env';
import { pinClockFile, restoreClockFile } from '../shared/clock-files';
import {
  JNG_APPROVER_STATE,
  JNG_HR_STATE,
  JNG_IT_STATE,
  JNG_MANAGER_STATE,
  JOINERS,
  PEOPLE,
  jngCandidateState,
} from './env';
import { closeJoiningDb, makeDocuments, query, readEnv, uniqueEmail } from './support';

/*
 * The main story, with real people in real browsers: the owners of the tasks finish theirs, HR sets the
 * first day and the buddy, the joiner signs the before-joining policies on a phone-width screen and reads the
 * welcome page, HR records the joining report, the joiner signs it, someone else confirms it, HR prepares the
 * conversion, the preparer cannot approve it and a second person does; the new employee signs in, sees the
 * welcome page, punches attendance and sees leave balances; the manager recommends an extension, HR approves
 * it and the letter exists; later the manager recommends confirmation and HR approves it. Also: conversion is
 * refused while something stands in the way, and someone who did not join leaves the seat vacant.
 */

test.describe.configure({ mode: 'serial' });

const FLOW = JOINERS.flow!;

/** Where this group records what the attendance clock file held. */
const CLOCKS_DIR = join(import.meta.dirname, '.auth');

/** 10:00 in India on the first weekday from `date` on: a time the new employee can punch at. */
function workingMorning(date: string): string {
  const day = new Date(`${date}T00:00:00Z`);
  while (day.getUTCDay() === 0 || day.getUTCDay() === 6) day.setUTCDate(day.getUTCDate() + 1);
  return new Date(zonedMs(day.toISOString().slice(0, 10), '10:00', 'Asia/Kolkata')).toISOString();
}

async function open(
  browser: Browser,
  baseURL: string,
  storageState: string,
  size: { width: number; height: number } = { width: 1440, height: 900 },
) {
  const [a, b, c] = randomBytes(3);
  const context = await browser.newContext({
    baseURL,
    storageState,
    viewport: size,
    reducedMotion: 'reduce',
    deviceScaleFactor: size.width < 500 ? 2 : 1,
    hasTouch: size.width < 500,
    extraHTTPHeaders: { 'x-forwarded-for': `10.${a}.${b}.${(c! % 250) + 1}` },
  });
  const page = await context.newPage();
  const goto = page.goto.bind(page);
  page.goto = async (url, options) => {
    const response = await goto(url, options);
    if (/^\/(staff|candidate)(\/|$)/.test(new URL(page.url()).pathname)) await hydrated(page);
    return response;
  };
  return { context, page: page as Page };
}

const PHONE = { width: 360, height: 780 };
const typed = (name: string) => ({ method: 'typed' as const, typedName: name });

async function signHere(page: Page, name: string) {
  const dialog = page.getByRole('dialog');
  await dialog.getByTestId('typed-name').fill(name);
  await dialog.getByRole('checkbox').check();
  await dialog.getByTestId('sign-submit').click();
  await expect(dialog).toBeHidden();
}

test.afterAll(async () => {
  restoreClockFile(ATTENDANCE_CLOCK_FILE, CLOCKS_DIR);
  await closeJoiningDb();
  await closeOrgDb();
});

test('the owners of tasks finish theirs: the IT owner from "My joining tasks", HR from the joiner', async ({
  browser,
  baseURL,
}) => {
  const env = readEnv();
  const it = await open(browser, baseURL!, JNG_IT_STATE);
  await it.page.goto('/staff/joining/tasks');
  await expect(it.page.getByRole('heading', { name: 'My joining tasks', level: 1 })).toBeVisible();
  for (const title of ['Issue a laptop', 'Create the email account']) {
    const row = it.page
      .getByTestId('my-task')
      .filter({ hasText: FLOW.name })
      .filter({ hasText: title });
    await expect(row).toBeVisible();
    await expect(row.getByTestId('due')).toBeVisible();
    await row.getByTestId('task-done').click();
    await it.page.getByRole('dialog').getByLabel('Note').fill('Done and checked.');
    await it.page.getByRole('dialog').getByRole('button', { name: 'Mark done' }).click();
    await expect(row).toBeHidden();
  }
  await it.context.close();
  const rows = await query<{ key: string; status: string; note: string | null }>(
    `select key, status, note from joining_tasks where joining_id = $1 and key in ('laptop', 'email_account') order by key`,
    [env.joinings.flow],
  );
  expect(rows).toEqual([
    { key: 'email_account', status: 'done', note: 'Done and checked.' },
    { key: 'laptop', status: 'done', note: 'Done and checked.' },
  ]);

  const hr = await open(browser, baseURL!, JNG_HR_STATE);
  await hr.page.goto(`/staff/joining/${env.joinings.flow}`);
  const induction = hr.page.getByTestId('task-row').filter({ hasText: 'Plan the induction' });
  await induction.getByRole('button', { name: 'Do' }).click();
  await hr.page.getByRole('menuitem', { name: 'Mark done' }).click();
  await hr.page.getByRole('dialog').getByRole('button', { name: 'Mark done' }).click();
  await expect(induction).toHaveAttribute('data-status', 'done');
  // Overdue stands out: nothing is overdue yet, so no task carries the badge.
  await expect(hr.page.getByTestId('tasks-card').getByText('Late', { exact: true })).toHaveCount(0);
  await hr.context.close();
});

test('HR sets the first day and the buddy; the joiner, on a phone, signs the policies and reads the welcome page', async ({
  browser,
  baseURL,
}) => {
  const env = readEnv();
  const hr = await open(browser, baseURL!, JNG_HR_STATE);
  await hr.page.goto(`/staff/joining/${env.joinings.flow}`);
  await hr.page.getByTestId('record-actions').click();
  await hr.page.getByRole('menuitem', { name: 'First day: place and time' }).click();
  await hr.page.getByTestId('arr-place').fill('Ahmedabad Branch, second floor');
  await hr.page.getByTestId('arr-time').fill('10:00');
  await hr.page.getByTestId('arr-contact').fill('Kavita Demo-Rao');
  await hr.page.getByTestId('save-arrangements').click();
  await expect(hr.page.getByText('Ahmedabad Branch, second floor, 10:00')).toBeVisible();
  await hr.page.getByTestId('record-actions').click();
  await hr.page.getByRole('menuitem', { name: 'Choose a buddy' }).click();
  await hr.page.getByRole('combobox', { name: 'Buddy' }).click();
  await hr.page.getByRole('option', { name: /Bina Demo-Buddy/ }).click();
  await hr.page.getByTestId('save-buddy').click();
  await expect(hr.page.getByText('Buddy chosen').first()).toBeVisible();
  await expect(hr.page.getByText(PEOPLE.buddy).first()).toBeVisible();
  await hr.context.close();

  const joiner = await open(browser, baseURL!, jngCandidateState('flow'), PHONE);
  const page = joiner.page;
  await page.goto('/candidate');
  await page.getByTestId('joining-entry-link').click();
  await expect(page.getByTestId('welcome-place')).toHaveText('Ahmedabad Branch, second floor');
  await expect(page.getByTestId('welcome-time')).toHaveText('10:00');
  await expect(page.getByTestId('welcome-manager')).toContainText(PEOPLE.manager);
  await expect(page.getByTestId('welcome-buddy')).toContainText(PEOPLE.buddy);
  await expect(page.getByTestId('welcome-plan')).toBeVisible();
  await expect(page.getByTestId('welcome')).not.toContainText('+91');
  // One screen width, no sideways scrolling.
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
  ).toBe(true);

  await expect(page.getByTestId('policy-row')).toHaveCount(5);
  for (const key of ['code_of_conduct', 'posh_policy', 'it_use_policy']) {
    const row = page.locator(`[data-testid="policy-row"][data-key="${key}"]`);
    // Signing comes after reading.
    await expect(row.getByTestId('sign-policy')).toBeDisabled();
    await row.getByTestId('open-policy').click();
    await expect(row.getByTestId('sign-policy')).toBeEnabled();
    await row.getByTestId('sign-policy').click();
    await signHere(page, FLOW.name);
    await expect(row).toHaveAttribute('data-status', 'signed');
  }
  // The undertakings are made for the person: their own copy, with a place for a disclosure.
  for (const key of ['confidentiality_ip', 'conflict_of_interest']) {
    const row = page.locator(`[data-testid="policy-row"][data-key="${key}"]`);
    if (key === 'conflict_of_interest')
      await row.getByTestId('disclosure').fill('A cousin works at a supplier.');
    await row.getByTestId('prepare-copy').click();
    await expect(row.getByTestId('preparing')).toBeVisible();
    // What the worker does: the real browser makes the PDF.
    expect((await makeDocuments()).copies).toBeGreaterThan(0);
    await expect(row.getByTestId('open-policy')).toBeVisible({ timeout: 30_000 });
    await row.getByTestId('open-policy').click();
    await expect(row.getByTestId('sign-policy')).toBeEnabled();
    await row.getByTestId('sign-policy').click();
    await signHere(page, FLOW.name);
    await expect(row).toHaveAttribute('data-status', 'signed');
  }
  await joiner.context.close();
  const signed = await query<{ n: string }>(
    `select count(*) n from joining_acknowledgements where joining_id = $1 and status = 'signed' and signed_as = 'candidate'`,
    [env.joinings.flow],
  );
  expect(signed[0]!.n).toBe('5');
});

test('the joining day: HR records the report, the joiner signs, someone else confirms; the preparer cannot approve; a second person does', async ({
  browser,
  baseURL,
}) => {
  const env = readEnv();
  const hr = await open(browser, baseURL!, JNG_HR_STATE);
  await hr.page.goto(`/staff/joining/${env.joinings.flow}`);
  // Everything else is in place except the report (and, without a report, the planned joining date is still ahead).
  await expect(hr.page.getByTestId('blockers')).toContainText(
    'The joining report is not recorded yet.',
  );
  await expect(hr.page.getByTestId('blockers').locator('li')).toHaveCount(2);
  await hr.page.getByTestId('record-report').click();
  await expect(hr.page.getByTestId('report-place')).toHaveValue('Ahmedabad Branch, second floor');
  await hr.page.getByTestId('save-report').click();
  await expect(hr.page.getByTestId('report-summary')).toContainText(
    'Ahmedabad Branch, second floor',
  );
  await expect(hr.page.getByTestId('blockers')).toContainText(
    'The joiner has not signed the joining report.',
  );

  const joiner = await open(browser, baseURL!, jngCandidateState('flow'), PHONE);
  await joiner.page.goto('/candidate/welcome');
  await joiner.page.getByTestId('sign-report').click();
  await signHere(joiner.page, FLOW.name);
  await expect(joiner.page.getByTestId('welcome-report')).toContainText(
    'You signed your joining report',
  );
  await joiner.context.close();

  // The recorder cannot confirm their own record.
  await hr.page.reload();
  await expect(hr.page.getByTestId('confirm-report')).toHaveCount(0);
  await expect(
    hr.page.getByText('You recorded this report, so someone else confirms it.'),
  ).toBeVisible();
  const approver = await open(browser, baseURL!, JNG_APPROVER_STATE);
  await approver.page.goto(`/staff/joining/${env.joinings.flow}`);
  await approver.page.getByTestId('confirm-report').click();
  await expect(approver.page.getByTestId('blockers')).toHaveCount(0);
  await expect(approver.page.getByTestId('conversion')).toContainText('Everything is in place');

  // HR prepares the conversion; the work email is the only thing asked.
  await hr.page.reload();
  await hr.page.getByTestId('prepare-conversion').click();
  const email = uniqueEmail('maya');
  await hr.page.getByTestId('work-email').fill(email);
  // The contribution settings are never guessed: nothing is chosen and nothing can be sent until it is.
  await expect(hr.page.getByTestId('contribution-known')).toContainText('work state');
  await expect(hr.page.getByTestId('send-conversion')).toBeDisabled();
  await hr.page.getByRole('radio', { name: 'Propose them now' }).click();
  await expect(hr.page.getByTestId('send-conversion')).toBeDisabled();
  await hr.page.getByTestId('pf').getByRole('radio', { name: 'Yes' }).click();
  await hr.page.getByTestId('ceiling').getByRole('radio', { name: 'No' }).click();
  await expect(hr.page.getByTestId('send-conversion')).toBeDisabled();
  await hr.page.getByTestId('eps').getByRole('radio', { name: 'Yes' }).click();
  await expect(hr.page.getByTestId('send-conversion')).toBeEnabled();
  await hr.page.getByTestId('send-conversion').click();
  await expect(hr.page.getByTestId('conversion-pending')).toBeVisible();
  await expect(hr.page.getByTestId('maker-cannot-approve')).toBeVisible();
  await expect(hr.page.getByTestId('pending-contribution')).toContainText(
    'provident fund member Yes; restricted to the wage ceiling No; pension member Yes',
  );
  await expect(hr.page.getByRole('button', { name: 'Approve' })).toHaveCount(0);
  expect(
    await query(`select 1 from employments where person_id = $1`, [env.persons.flow]),
  ).toHaveLength(0);

  // A second person approves it: everything happens together.
  await approver.page.reload();
  // The approver sees the choices they are approving.
  await expect(approver.page.getByTestId('pending-contribution')).toContainText(
    'provident fund member Yes; restricted to the wage ceiling No; pension member Yes',
  );
  await approver.page.getByRole('button', { name: 'Approve' }).click();
  await expect(approver.page.getByTestId('converted')).toContainText('is now an employee');
  await hr.page.reload();
  const converted = hr.page.getByTestId('converted');
  await expect(converted).toContainText('is now an employee');
  // The converted record: the code, the way to the employee record, the probation end and what waits.
  await expect(converted.getByTestId('employee-code')).not.toBeEmpty();
  await expect(converted.getByTestId('open-employee')).toHaveAttribute(
    'href',
    `/staff/people/${env.persons.flow}`,
  );
  await expect(converted.getByTestId('probation-end').locator('time')).toBeVisible();
  await expect(converted.getByTestId('how-they-get-in')).toContainText('Forgot password');
  await expect(converted.getByTestId('still-waiting')).toContainText(
    'Pay is waiting for approval.',
  );
  await expect(converted.getByTestId('contribution-state')).toHaveText(
    'Contribution settings are waiting for approval.',
  );
  await expect(converted.getByTestId('open-pay-tab')).toHaveAttribute(
    'href',
    `/staff/people/${env.persons.flow}?tab=pay`,
  );
  // The history names what happened.
  const history = hr.page.getByTestId('history');
  await expect(history).toContainText(`approved the conversion: ${FLOW.name} is now an employee`);

  const [job] = await query<{ id: string; code: string }>(
    `select e.id, d.employee_code as code from employments e join employment_details d on d.employment_id = e.id where e.person_id = $1`,
    [env.persons.flow],
  );
  expect(job!.code).toMatch(/\w+/);
  const [pay] = await query<{ status: string }>(
    `select status from pay_assignments where employment_id = $1`,
    [job!.id],
  );
  expect(pay!.status).toBe('pending');
  const [stage] = await query<{ kind: string }>(
    `select s.kind from application_pipeline p join opening_stages s on s.id = p.stage_id where p.application_id = $1`,
    [env.applications.flow],
  );
  expect(stage!.kind).toBe('hired');
  expect(
    await query(
      `select 1 from appointment_letters l join offers o on o.id = l.offer_id where o.application_id = $1`,
      [env.applications.flow],
    ),
  ).toHaveLength(1);

  // The person is in the directory and on the org chart, and the seat shows filled.
  await hr.page.goto('/staff/people');
  await hr.page.getByPlaceholder('Search by name, code, title or department').fill('Maya');
  await expect(hr.page.getByText(FLOW.name).filter({ visible: true }).first()).toBeVisible();
  await hr.page.goto('/staff/organisation/chart?view=outline');
  await expect(hr.page.getByText(FLOW.name).filter({ visible: true }).first()).toBeVisible();
  await hr.context.close();
  await approver.context.close();

  // The new employee gets in with no help from anyone: the staff login has the phone number the candidate login
  // had and no password, so "Forgot password" with the phone code sets the first one, then the second step is set up.
  const [person] = await query<{ user_id: string }>(`select user_id from people where id = $1`, [
    env.persons.flow,
  ]);
  const phone = `+91${FLOW.phone}`;
  // The same phone on the candidate sign-in makes no second account: the number belongs to the staff login now.
  const stranger = await browser.newContext({ baseURL: baseURL!, reducedMotion: 'reduce' });
  const strangerPage = await stranger.newPage();
  const candidateCode = await requestCandidateCode(strangerPage, FLOW.phone);
  await typeCode(strangerPage, candidateCode);
  await expect(strangerPage).not.toHaveURL(/\/candidate(\/(?!sign-in)|$)/);
  expect(
    await query(`select id from users where phone_number = $1 and status = 'active'`, [phone]),
  ).toHaveLength(1);
  expect(
    await query(`select 1 from users where user_type = 'candidate' and phone_number = $1`, [phone]),
  ).toHaveLength(0);
  expect(await query(`select 1 from sessions where user_id = $1`, [person!.user_id])).toHaveLength(
    0,
  );
  await stranger.close();

  const password = `Test-pass-${randomBytes(4).toString('hex')}-${randomBytes(4).toString('hex')}`;
  const context = await browser.newContext({
    baseURL: baseURL!,
    viewport: { width: 1440, height: 900 },
    reducedMotion: 'reduce',
    extraHTTPHeaders: { 'x-forwarded-for': '10.18.7.9' },
  });
  const page = await context.newPage();
  await page.goto('/staff/sign-in');
  await page.getByRole('link', { name: 'Forgot your password?' }).click();
  await expect(page).toHaveURL(/\/staff\/reset-password/);
  const before = await otpCount(phone, 'password_reset');
  await page.getByLabel('Mobile number').fill(FLOW.phone);
  await page.getByRole('button', { name: 'Send code' }).click();
  const resetCode = await latestOtp(phone, 'password_reset', before);
  await page.getByLabel('New password', { exact: true }).fill(password);
  await page.getByLabel('Confirm new password').fill(password);
  await typeCode(page, resetCode);
  await page.getByRole('button', { name: 'Set new password' }).click();
  await expect(page.getByRole('heading', { name: 'Password updated' })).toBeVisible();
  await page.getByRole('link', { name: 'Go to sign in' }).click();
  await page.getByLabel('Work email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await enrolTotp(page, { password });
  await finishEnrolment(page);
  await page.goto('/staff/welcome');
  await hydrated(page);
  await expect(page.getByTestId('welcome-when')).toContainText('You joined on');
  await expect(page.getByTestId('welcome-manager')).toContainText(PEOPLE.manager);
  // The policy due after joining was asked at conversion.
  await expect(
    page.getByTestId('policy-row').filter({ hasText: 'Leave and attendance rules' }),
  ).toBeVisible();
  // The punch is made on a working morning from the joining day on, not at whatever time an earlier
  // group left the attendance clock.
  pinClockFile(ATTENDANCE_CLOCK_FILE, CLOCKS_DIR, workingMorning(env.today));
  await page.goto('/staff/attendance');
  await page.getByTestId('punch-button').click();
  // This grade's punches are location checked: the first one shows the location notice, and only
  // then the selfie notice. A photo is optional for this grade.
  await expect(page.getByRole('dialog', { name: 'Before your location is stored' })).toBeVisible();
  await page.getByTestId('notice-accept').click();
  await page.getByRole('button', { name: 'I agree' }).click();
  await page.getByRole('button', { name: 'Punch without a photo' }).click();
  await expect(page.getByText(/Punched in at/).first()).toBeVisible();
  // This browser is given no location permission, so the punch says that none was recorded.
  await expect(page.getByText('No location was recorded.')).toBeVisible();
  restoreClockFile(ATTENDANCE_CLOCK_FILE, CLOCKS_DIR);
  await page.goto('/staff/leave');
  await expect(page.getByRole('heading', { name: 'My leave', level: 1 })).toBeVisible();
  await expect(page.getByText('Balances').first()).toBeVisible();
  await context.close();
});

test('probation: the manager recommends an extension and HR approves it, the letter exists; later confirmation', async ({
  browser,
  baseURL,
}) => {
  const env = readEnv();
  const [job] = await query<{ id: string }>(`select id from employments where person_id = $1`, [
    env.persons.flow,
  ]);
  const [before] = await query<{ end_date: string }>(
    `select end_date::text from joining_probation_periods where employment_id = $1 order by created_at desc limit 1`,
    [job!.id],
  );

  const manager = await open(browser, baseURL!, JNG_MANAGER_STATE);
  await manager.page.goto('/staff/people/probation');
  await expect(manager.page.getByText(FLOW.name).filter({ visible: true }).first()).toBeVisible();
  // Only the manager's own line: nobody who reports elsewhere is here.
  await manager.page.getByText(FLOW.name).filter({ visible: true }).first().click();
  await expect(manager.page.getByTestId('review-form')).toBeVisible();
  // No recommendation is chosen for the manager: nothing is selected and the form cannot be sent until one is.
  await expect(
    manager.page.getByTestId('review-form').getByRole('radio', { checked: true }),
  ).toHaveCount(0);
  await manager.page.getByTestId('review-reason').fill('Needs a little longer on site work.');
  await expect(manager.page.getByTestId('send-review')).toBeDisabled();
  await manager.page.getByRole('radio', { name: 'Extend the probation' }).check();
  await expect(manager.page.getByTestId('send-review')).toBeEnabled();
  await manager.page.getByTestId('extend-months').fill('1');
  await manager.page.getByTestId('review-reason').fill('Needs a little longer on site work.');
  await manager.page.getByTestId('send-review').click();
  await expect(manager.page.getByTestId('open-review')).toContainText('Extend the probation');
  // The manager recorded it, so HR decides: no decision bar for them.
  await expect(manager.page.getByRole('button', { name: 'Approve' })).toHaveCount(0);
  await expect(manager.page.getByTestId('maker-cannot-approve')).toBeVisible();

  const approver = await open(browser, baseURL!, JNG_APPROVER_STATE);
  await approver.page.goto(`/staff/people/probation/${job!.id}`);
  await expect(approver.page.getByTestId('open-recommendation')).toContainText('1 month');
  await approver.page.getByRole('button', { name: 'Approve' }).click();
  await expect(approver.page.getByTestId('periods')).toContainText('Extended to');
  const [after] = await query<{ end_date: string }>(
    `select end_date::text from joining_probation_periods where employment_id = $1 order by created_at desc limit 1`,
    [job!.id],
  );
  expect(after!.end_date > before!.end_date).toBe(true);
  // The extension letter: its template is published (HR does that through the template approval); the worker makes the letter.
  expect((await makeDocuments()).letters).toBeGreaterThan(0);
  await approver.page.reload();
  await expect(approver.page.getByTestId('letter-row')).toHaveAttribute('data-status', 'ready');
  await expect(approver.page.getByTestId('letter-row')).toContainText('Probation extension letter');

  // Later: the manager recommends confirmation, HR approves it.
  await manager.page.reload();
  await expect(manager.page.getByTestId('review-form')).toBeVisible();
  await manager.page.getByRole('radio', { name: 'Confirm', exact: true }).check();
  await manager.page.getByTestId('review-reason').fill('Meets every goal.');
  await manager.page.getByTestId('send-review').click();
  await expect(manager.page.getByTestId('open-review')).toContainText('Confirm');
  await approver.page.reload();
  await approver.page.getByRole('button', { name: 'Approve' }).click();
  await expect(approver.page.getByTestId('confirmation-date')).toBeVisible();
  expect((await makeDocuments()).letters).toBeGreaterThan(0);
  await approver.page.reload();
  await expect(approver.page.getByTestId('letter-row')).toHaveCount(2);
  const [d] = await query<{ confirmation_date: string }>(
    `select confirmation_date::text from employment_details where employment_id = $1`,
    [job!.id],
  );
  expect(d!.confirmation_date).toBeTruthy();
  await manager.context.close();
  await approver.context.close();
});

test('conversion is refused while something stands in the way, and someone who did not join leaves the seat vacant', async ({
  browser,
  baseURL,
}) => {
  const env = readEnv();
  const hr = await open(browser, baseURL!, JNG_HR_STATE);
  await hr.page.goto(`/staff/joining/${env.joinings.refusal}`);
  await expect(hr.page.getByTestId('blockers')).toContainText(
    'The documents and details are not all verified yet.',
  );
  await expect(hr.page.getByTestId('prepare-conversion')).toBeDisabled();

  await hr.page.goto(`/staff/joining/${env.joinings.absent}`);
  await hr.page.getByTestId('record-actions').click();
  await hr.page.getByRole('menuitem', { name: 'Did not join' }).click();
  await hr.page.getByRole('dialog').getByLabel('Reason').fill('Took another job.');
  await hr.page.getByRole('dialog').getByRole('button', { name: 'Did not join' }).click();
  await expect(hr.page.getByText('This person did not join').first()).toBeVisible();
  await expect(hr.page.getByTestId('prepare-conversion')).toHaveCount(0);
  const [kase] = await query<{ status: string }>(
    `select c.status from onboarding_cases c join joinings j on j.case_id = c.id where j.id = $1`,
    [env.joinings.absent],
  );
  expect(kase!.status).toBe('cancelled');
  expect(
    await query(`select 1 from employments where person_id = $1`, [env.persons.absent]),
  ).toHaveLength(0);
  await hr.context.close();
  void typed;
});
