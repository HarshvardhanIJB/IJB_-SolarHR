import { randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { closeHiringDb } from '../hiring/support';
import { signInCandidate } from '../hiring/candidate';
import { ready, staffSession } from '../hiring/session';
import {
  closeInterviewDb,
  createCandidateWithApplication,
  query,
  restoreInterviewData,
  scheduleDemoInterview,
} from './support';

/*
 * Access on the real screens and routes: a panel member sees the candidate's profile but no phone
 * or e-mail; someone who is not on the panel gets nothing; calendar invites are only for the
 * panel, HR in scope and the candidate herself; the settings are for HR administrators.
 */

/** Its own client address, so the sign-ins here share no rate-limit bucket with anything else. */
const address = () => {
  const [a, b, c] = randomBytes(3);
  return `10.${a}.${b}.${(c! % 250) + 1}`;
};

test.afterAll(async () => {
  await closeInterviewDb();
  await closeHiringDb();
});

test('panel-only access, masked contact details and the invite routes', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  await restoreInterviewData();
  const person = await createCandidateWithApplication('Pooja Demo-Safety', '9000020004');
  const other = await createCandidateWithApplication('Qasim Demo-Safety', '9000020005');
  const onPanel = await staffSession(browser, baseURL!, 'Ishaan Demo-Panelist', 'interviewer');
  const notOnPanel = await staffSession(browser, baseURL!, 'Kabir Demo-Panelist', 'employee');
  const executive = await staffSession(browser, baseURL!, 'Hari Demo-Executive', 'hr_executive');
  const interviewId = await scheduleDemoInterview(
    person.applicationId,
    [onPanel.staff.id],
    '2030-03-14',
    '11:00',
  );
  const otherInterview = await scheduleDemoInterview(
    other.applicationId,
    [notOnPanel.staff.id],
    '2030-03-15',
    '11:00',
  );
  const { phone, email } = (
    await query<{ phone: string; email: string }>(
      `select phone, email from applications where id = $1`,
      [person.applicationId],
    )
  )[0]!;

  // The panel member reads the profile; the page never carries the phone or the e-mail.
  const mine = onPanel.page;
  await mine.goto(`/staff/hiring/my-interviews/${interviewId}`);
  await expect(mine.getByTestId('panel-candidate')).toContainText(
    'Commissioning and quality checks',
  );
  await ready(mine);
  const html = await mine.content();
  expect(html).not.toContain(phone);
  expect(html).not.toContain(phone.slice(3));
  expect(html).not.toContain(email);
  // The candidate record (HR's screen) is not open to them.
  const candidateId = (
    await query<{ candidate_id: string }>(
      `select candidate_id from application_pipeline where application_id = $1`,
      [person.applicationId],
    )
  )[0]!.candidate_id;
  await mine.goto(`/staff/hiring/candidates/${candidateId}`);
  await expect(mine.getByText(/have access to this/)).toBeVisible();
  await mine.goto('/staff/hiring/interviews');
  await expect(mine.getByText(/have access to this/)).toBeVisible();

  // Someone who is not on this panel gets nothing, and neither the page nor the invite is theirs.
  await notOnPanel.page.goto(`/staff/hiring/my-interviews/${interviewId}`);
  await expect(notOnPanel.page.getByText(/have access to this/)).toBeVisible();
  expect(
    (await notOnPanel.page.request.get(`/api/interviews/${interviewId}/invite.ics`)).status(),
  ).toBe(404);
  expect(
    (await onPanel.page.request.get(`/api/interviews/${interviewId}/invite.ics`)).status(),
  ).toBe(200);
  expect(
    (await onPanel.page.request.get(`/api/interviews/${otherInterview}/invite.ics`)).status(),
  ).toBe(404);
  expect((await onPanel.page.request.get(`/api/interviews/not-an-id/invite.ics`)).status()).toBe(
    404,
  );
  const anonymous = await browser.newContext({
    baseURL: baseURL!,
    extraHTTPHeaders: { 'x-forwarded-for': address() },
  });
  expect((await anonymous.request.get(`/api/interviews/${interviewId}/invite.ics`)).status()).toBe(
    401,
  );
  await anonymous.close();

  // The candidate may download her own invite and nobody else's; staff are refused on the candidate route.
  const context = await browser.newContext({
    baseURL: baseURL!,
    extraHTTPHeaders: { 'x-forwarded-for': address() },
  });
  await signInCandidate(context, baseURL!, '9000020004', { fixedPhone: true });
  expect(
    (await context.request.get(`/api/candidate/interviews/${interviewId}/invite.ics`)).status(),
  ).toBe(200);
  expect(
    (await context.request.get(`/api/candidate/interviews/${otherInterview}/invite.ics`)).status(),
  ).toBe(404);
  expect((await context.request.get(`/api/interviews/${interviewId}/invite.ics`)).status()).toBe(
    403,
  );
  expect(
    (
      await onPanel.page.request.get(`/api/candidate/interviews/${interviewId}/invite.ics`)
    ).status(),
  ).toBe(403);
  await context.close();

  // The settings are for HR administrators: an HR executive works with interviews but does not see them.
  await executive.page.goto('/staff/hiring/interview-settings');
  await expect(executive.page.getByText(/have access to this/)).toBeVisible();
  await executive.page.goto('/staff/hiring/interviews');
  await expect(executive.page.getByRole('heading', { name: 'Interviews', level: 1 })).toBeVisible();

  for (const s of [onPanel, notOnPanel, executive]) await s.context.close();
});
