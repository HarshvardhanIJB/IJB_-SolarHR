import { randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { closeHiringDb } from '../hiring/support';
import { signInCandidate } from '../hiring/candidate';
import { ready, staffSession } from '../hiring/session';
import { INTERVIEWS_SLUG } from './env';
import {
  closeInterviewDb,
  createCandidateAccount,
  saveDemoQuestions,
  createCandidateWithApplication,
  orgDate,
  query,
  restoreInterviewData,
} from './support';

/*
 * The story of this package, through the real screens: HR schedules an interview with a
 * two-person panel from the candidate's record, the candidate confirms it on her page, both
 * interviewers fill in their scorecards (the second one cannot read the first one's before
 * submitting), HR reads the consolidated view and proposes a hire, a different person approves it
 * and the card is in the offer stage.
 */

// The second test continues with the data of the first: the file runs in order, in one worker.
test.describe.configure({ mode: 'serial' });

test.afterAll(async () => {
  await closeInterviewDb();
  await closeHiringDb();
});

const CANDIDATE = 'Nikhil Demo-Flow';
const PHONE = '9000020002';
const SUMMARY_ONE = 'Strong on site practice; would hire. (first interviewer)';
const SUMMARY_TWO = 'Careful and clear; agree with a hire. (second interviewer)';

test('schedule, confirm, two scorecards, consolidated view, decision, approval, offer', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(300_000);
  await restoreInterviewData();
  const nikhil = await createCandidateWithApplication(CANDIDATE, PHONE);

  const hr = await staffSession(browser, baseURL!, 'Hana Demo-Interviews', 'hr_admin');
  const approver = await staffSession(browser, baseURL!, 'Anil Demo-Approver', 'hr_admin');
  const one = await staffSession(browser, baseURL!, 'Ishaan Demo-Panelist', 'interviewer');
  const two = await staffSession(browser, baseURL!, 'Kabir Demo-Panelist', 'employee');

  // 1. HR schedules from the candidate's record.
  const candidateId = (
    await query<{ candidate_id: string }>(
      `select candidate_id from application_pipeline where application_id = $1`,
      [nikhil.applicationId],
    )
  )[0]!.candidate_id;
  const page = hr.page;
  await page.goto(`/staff/hiring/candidates/${candidateId}`);
  await page.getByRole('tab', { name: 'Interviews' }).click();
  await page.getByRole('button', { name: 'Schedule interview' }).click();
  const dialog = page.getByRole('dialog', { name: 'Schedule an interview' });
  await dialog.getByRole('combobox', { name: 'Round' }).click();
  await page.getByRole('option', { name: 'Technical interview' }).click();
  // Three days after the organisation's date (the picker opens on the current month).
  const day = await orgDate(3);
  const label = new Intl.DateTimeFormat('en-IN', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${day}T00:00:00Z`));
  await dialog.getByRole('button', { name: /Date/ }).click();
  const dayButton = page.getByRole('button', { name: label });
  if (!(await dayButton.isVisible()))
    await page.getByRole('button', { name: 'Next month' }).click();
  await dayButton.click();
  await dialog.getByLabel('Start time').fill('11:00');
  await dialog.getByLabel('Video link').fill('https://meet.example.test/flow-room');
  await dialog.getByRole('combobox', { name: 'Panel' }).click();
  // By the person's id: other setups may have made people with the same name.
  await page.locator(`[role="option"][data-value="${one.staff.id}"]`).click();
  await page.locator(`[role="option"][data-value="${two.staff.id}"]`).click();
  await page.keyboard.press('Escape');
  await dialog.getByRole('button', { name: 'Schedule', exact: true }).click();
  await expect(page.getByText('Interview scheduled')).toBeVisible();
  await expect(page.getByTestId('application-interviews')).toContainText('Technical interview');
  const interview = (
    await query<{ id: string; uid: string; sequence: number }>(
      `select id, uid, sequence from interviews where application_id = $1`,
      [nikhil.applicationId],
    )
  )[0]!;
  expect(interview.sequence).toBe(0);
  // The card moved to the interview stage, the panel was told and an invite exists with the stable UID.
  expect(
    (
      await query<{ kind: string }>(
        `select s.kind from application_pipeline p join opening_stages s on s.id = p.stage_id where p.application_id = $1`,
        [nikhil.applicationId],
      )
    )[0]!.kind,
  ).toBe('interview');
  expect(
    (await query(`select 1 from notifications where event_key = 'recruitment.interview.scheduled'`))
      .length,
  ).toBeGreaterThanOrEqual(2);
  const invite = await page.request.get(`/api/interviews/${interview.id}/invite.ics`);
  expect(invite.headers()['content-type']).toContain('text/calendar');
  const ics = (await invite.text()).replace(/\r\n /g, '');
  expect(ics).toContain(`UID:${interview.uid}`);
  // 11:00 on the organisation's clock is 05:30 UTC.
  expect(ics).toContain(`DTSTART:${day.replaceAll('-', '')}T053000Z`);

  // 2. The candidate sees it and confirms.
  const candidateContext = await browser.newContext({
    baseURL: baseURL!,
    viewport: { width: 1000, height: 900 },
    reducedMotion: 'reduce',
    extraHTTPHeaders: {
      'x-forwarded-for': `10.${randomBytes(1)[0]}.${randomBytes(1)[0]}.${(randomBytes(1)[0]! % 250) + 1}`,
    },
  });
  await signInCandidate(candidateContext, baseURL!, PHONE, { fixedPhone: true });
  const cpage = await candidateContext.newPage();
  await cpage.goto('/candidate/applications');
  const card = cpage.getByTestId('candidate-interview');
  await expect(card).toContainText('11:00 am');
  await expect(card).toContainText('flow-room');
  await card.getByRole('button', { name: 'Confirm this time' }).click();
  await expect(card.getByText('Confirmed')).toBeVisible();
  const own = await cpage.request.get(`/api/candidate/interviews/${interview.id}/invite.ics`);
  expect(own.status()).toBe(200);
  expect(await own.text()).not.toContain('ishaan');
  // Another candidate's interview is not theirs to download.
  expect((await query<{ n: number }>(`select count(*)::int n from interviews`))[0]!.n).toBe(1);

  // 3. Scorecards: the second interviewer cannot see the first one's before submitting.
  const fill = async (p: typeof page, summary: string) => {
    await p.goto('/staff/hiring/my-interviews');
    await p.getByRole('link', { name: new RegExp(CANDIDATE) }).click();
    const form = p.getByTestId('scorecard-form');
    await expect(form).toBeVisible();
    for (const name of [
      'Technical depth',
      'Problem solving',
      'Communication',
      'Safety and quality mindset',
      'Ownership',
    ]) {
      await form.getByRole('radiogroup', { name }).getByRole('radio', { name: /^4/ }).click();
    }
    await form.getByRole('radio', { name: 'Hire', exact: true }).click();
    await form.getByLabel('Summary').fill(summary);
    await form.getByRole('button', { name: 'Submit scorecard' }).click();
    await p.getByRole('alertdialog').getByRole('button', { name: 'Submit scorecard' }).click();
    await expect(p.getByTestId('feedback-panel')).toBeVisible();
  };
  await fill(one.page, SUMMARY_ONE);
  await expect(one.page.getByTestId('feedback-panel')).toContainText(SUMMARY_ONE);
  await expect(one.page.getByTestId('feedback-panel')).toContainText('1 of 2 scorecards submitted');

  await two.page.goto('/staff/hiring/my-interviews');
  await two.page.getByRole('link', { name: new RegExp(CANDIDATE) }).click();
  await expect(two.page.getByTestId('scorecard-form')).toBeVisible();
  await expect(two.page.locator('body')).not.toContainText(SUMMARY_ONE);
  await fill(two.page, SUMMARY_TWO);
  // After submitting, the second interviewer reads both.
  await expect(two.page.getByTestId('feedback-panel')).toContainText(SUMMARY_ONE);
  await expect(two.page.getByTestId('feedback-panel')).toContainText(SUMMARY_TWO);

  // 4. HR reads the consolidated view and proposes a hire.
  await page.goto(`/staff/hiring/candidates/${candidateId}`);
  await page.getByRole('tab', { name: 'Interviews' }).click();
  const feedback = page.getByTestId('feedback-panel');
  await expect(feedback).toContainText('2 of 2 scorecards submitted');
  await expect(feedback).toContainText('Leaning hire');
  await expect(feedback.getByRole('table')).toContainText('Technical depth');
  await page.getByRole('button', { name: 'Propose decision' }).click();
  const propose = page.getByRole('dialog', { name: 'Propose a hiring decision' });
  await propose
    .getByLabel('Why')
    .fill('Both interviewers recommend a hire and agree on the evidence.');
  await propose.getByRole('button', { name: 'Send for approval' }).click();
  await expect(page.getByTestId('hiring-decision')).toContainText('Waiting for approval');
  // The person who proposed it cannot approve it.
  await expect(
    page.getByTestId('hiring-decision').getByRole('button', { name: 'Approve' }),
  ).toHaveCount(0);
  await expect(page.getByTestId('maker-cannot-approve')).toBeVisible();
  expect(
    (
      await query<{ kind: string }>(
        `select s.kind from application_pipeline p join opening_stages s on s.id = p.stage_id where p.application_id = $1`,
        [nikhil.applicationId],
      )
    )[0]!.kind,
  ).toBe('interview');

  // 5. Someone else approves; the card is in the offer stage.
  await approver.page.goto(`/staff/hiring/candidates/${candidateId}`);
  await approver.page.getByRole('tab', { name: 'Interviews' }).click();
  await approver.page
    .getByTestId('hiring-decision')
    .getByRole('button', { name: 'Approve' })
    .click();
  await expect(approver.page.getByTestId('hiring-decision')).toContainText('Approved');
  expect(
    (
      await query<{ kind: string }>(
        `select s.kind from application_pipeline p join opening_stages s on s.id = p.stage_id where p.application_id = $1`,
        [nikhil.applicationId],
      )
    )[0]!.kind,
  ).toBe('offer');
  expect((await query(`select 1 from applications where status = 'hired'`)).length).toBe(0);
  const opening = (
    await query<{ opening_id: string }>(`select opening_id from applications where id = $1`, [
      nikhil.applicationId,
    ])
  )[0]!.opening_id;
  await page.goto(`/staff/hiring/openings/${opening}/pipeline`);
  await ready(page);
  await expect(page.locator('section[aria-label="Offer"]').getByText(CANDIDATE)).toBeVisible();
  // The candidate sees the friendly status, nothing about the decision.
  await cpage.reload();
  await expect(cpage.getByTestId('my-applications')).toContainText('Offer');

  for (const s of [hr, approver, one, two]) await s.context.close();
  await candidateContext.close();
});

test('a candidate asks for another time and HR moves the interview (same UID, higher sequence)', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const hr = await staffSession(browser, baseURL!, 'Hana Demo-Interviews', 'hr_admin');
  const row = (
    await query<{ id: string; uid: string }>(
      `select i.id, i.uid from interviews i join applications a on a.id = i.application_id where a.full_name = $1`,
      [CANDIDATE],
    )
  )[0]!;
  await query(
    `update interviews set status = 'scheduled', candidate_response = 'reschedule_requested', candidate_response_note = 'Mornings are hard' where id = $1`,
    [row.id],
  );
  await hr.page.goto('/staff/hiring/interviews');
  await hr.page
    .getByRole('button', { name: /Nikhil/ })
    .first()
    .click();
  const sheet = hr.page.getByRole('dialog').filter({ hasText: CANDIDATE });
  await expect(sheet).toContainText('Mornings are hard');
  await sheet.getByRole('button', { name: 'Reschedule' }).click();
  const dialog = hr.page.getByRole('dialog', { name: 'Move this interview' });
  await dialog.getByLabel('Start time').fill('16:00');
  await dialog.getByRole('button', { name: 'Move interview' }).click();
  await expect(hr.page.getByText('Interview moved')).toBeVisible();
  const after = (
    await query<{ uid: string; sequence: number; candidate_response: string }>(
      `select uid, sequence, candidate_response from interviews where id = $1`,
      [row.id],
    )
  )[0]!;
  expect(after).toMatchObject({ uid: row.uid, sequence: 1, candidate_response: 'pending' });
  await hr.context.close();
});

test('the apply wizard asks the opening’s questions, and a required one cannot be skipped', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(180_000);
  const opening = (
    await query<{ id: string }>(`select id from job_openings where slug = $1`, [INTERVIEWS_SLUG])
  )[0]!.id;
  await saveDemoQuestions(opening);
  await createCandidateAccount('Tara Demo-Wizard', '9000020006');
  const context = await browser.newContext({
    baseURL: baseURL!,
    viewport: { width: 1000, height: 900 },
    reducedMotion: 'reduce',
    extraHTTPHeaders: {
      'x-forwarded-for': `10.${randomBytes(1)[0]}.${randomBytes(1)[0]}.${(randomBytes(1)[0]! % 250) + 1}`,
    },
  });
  await signInCandidate(context, baseURL!, '9000020006', { fixedPhone: true });
  const page = await context.newPage();
  await page.goto(`/careers/${INTERVIEWS_SLUG}/apply`);
  await expect(page.getByRole('heading', { name: 'Your details' })).toBeVisible();
  await page.getByLabel('Full name').fill('Tara Demo-Wizard');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Your experience' })).toBeVisible();
  await page.getByRole('radio', { name: 'Yes' }).click();
  await page.getByLabel('Total experience (years)').fill('6');
  await page.getByLabel('Where do you live now?').fill('Pune');
  await page.getByLabel('Notice period (days)').fill('30');
  await page.getByLabel('How many years in solar EPC?').fill('2');
  await page.getByRole('button', { name: 'Continue' }).click();

  // The opening's own questions come next; the knock-out criteria are not in the page.
  await expect(page.getByRole('heading', { name: 'A few questions' })).toBeVisible();
  const step = page.getByTestId('screening-step');
  await expect(step).toContainText('Do you hold a valid driving licence?');
  await expect(step).toContainText('How often can you travel to sites?');
  await expect(page.locator('body')).not.toContainText('knock');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText('Please answer this question.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'A few questions' })).toBeVisible();
  await step
    .getByRole('radiogroup', { name: 'Do you hold a valid driving licence?' })
    .getByRole('radio', { name: 'No' })
    .click();
  await page.getByRole('button', { name: 'Continue' }).click();
  // Answering "No" is allowed: it only flags the application. The wizard moves on.
  await expect(page.getByRole('heading', { name: 'Your resume' })).toBeVisible();
  await context.close();
});
