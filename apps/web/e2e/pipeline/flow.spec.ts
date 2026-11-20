import { expect, test } from '../auth/fixtures';
import { randomPhone } from '../auth/db';
import { latestOtp, otpCount } from '../auth/otp';
import { typeCode } from '../auth/flows';
import { resumePdf } from '../hiring/files';
import { axeBothThemes, ready, staffSession, visitor } from '../hiring/session';
import { DEMO_SLUG } from './env';
import {
  closePipelineDb,
  demoOpeningId,
  deliverQueuedMessages,
  enableExtraction,
  query,
  randomSuffix,
  restorePipelineData,
  runFakeExtraction,
} from './support';
import { cardOf, dragCard, keyboardMoveTo, stageColumn } from './ui';

/*
 * The whole pipeline story in one test: a candidate applies on the career page (on a phone) → the
 * card is on the opening's board → HR drags it through the stages (a second HR person who dragged
 * from an old view is refused, hired cannot be set from the board) → the resume's suggested fields
 * (fake extractor, no network) are reviewed and confirmed → a note mentions a colleague → a
 * templated message is sent and shows on the timeline with its delivery state → the candidate sees a
 * friendly status and nothing of HR's notes.
 */

test.describe.configure({ mode: 'serial' });

test.afterAll(async () => {
  await restorePipelineData();
  await closePipelineDb();
});

test('apply → board → drag through the stages → confirm resume fields → note → message on the timeline', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(540_000);
  await restorePipelineData();
  await enableExtraction();
  const openingId = await demoOpeningId();
  // Earlier runs left people with similar names: this run's colleague has a name of its own.
  const colleague = `Hari Demo-${randomSuffix()}`;
  const hr = await staffSession(browser, baseURL!, 'Hema Demo-Recruiter', 'hr_admin');
  const other = await staffSession(browser, baseURL!, colleague, 'hr_executive');
  const boardUrl = `/staff/hiring/openings/${openingId}/pipeline`;

  // ── 1. The candidate applies on the career page, on a phone ───────────────────────────────────
  const guest = await visitor(browser, baseURL!);
  const page = guest.page;
  await page.goto(`/careers/${DEMO_SLUG}`);
  await ready(page);
  await page.getByRole('link', { name: 'Apply now' }).click();
  await expect(page).toHaveURL(/\/candidate\/sign-in\?next=/, { timeout: 60_000 });
  const phone = randomPhone();
  const before = await otpCount(phone, 'verify');
  await page.getByLabel('Mobile number').fill(phone.slice(3));
  await page.getByRole('button', { name: 'Send code' }).click();
  await expect(page.getByRole('heading', { name: 'Enter your code' })).toBeVisible();
  await typeCode(page, await latestOtp(phone, 'verify', before));
  await expect(page).toHaveURL(new RegExp(`/careers/${DEMO_SLUG}/apply$`), { timeout: 90_000 });
  await ready(page);
  await page.getByLabel('Full name').fill('Meera Demo-Applicant');
  await page.getByLabel('E-mail').fill('meera.applicant@example.test');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Total experience (years)').fill('7');
  await page.getByLabel('Where do you live now?').fill('Pune');
  await page.getByLabel('Notice period (days)').fill('30');
  await page.getByRole('radio', { name: 'Yes' }).click();
  await page.getByLabel('How many years in solar EPC?').fill('3');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('input[type="file"]').setInputFiles({
    name: 'meera-resume.pdf',
    mimeType: 'application/pdf',
    buffer: resumePdf(),
  });
  await expect(page.getByText('Uploaded')).toBeVisible();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('checkbox', { name: 'I agree' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByTestId('submit-application').click();
  await expect(page.getByTestId('application-confirmed')).toBeVisible();
  const reference = (await page.getByTestId('application-number').textContent())!;

  // The pipeline placed it, and the resume waits to be read (the switch is on and a key exists).
  const [placed] = await query<{ application_id: string; candidate_id: string }>(
    `select p.application_id, p.candidate_id from application_pipeline p join applications a on a.id = p.application_id where a.number = $1`,
    [reference],
  );
  expect(placed).toBeDefined();
  const [queued] = await query<{ status: string }>(
    `select status from resume_extractions where application_id = $1`,
    [placed!.application_id],
  );
  expect(queued!.status).toBe('queued');

  // ── 2. The card is on the opening's board, in the first stage ─────────────────────────────────
  await other.page.goto(boardUrl); // a second HR person loads the board now: this view will go stale
  await expect(cardOf(other.page, 'Meera Demo-Applicant')).toBeVisible();
  await hr.page.goto(boardUrl);
  const card = cardOf(hr.page, 'Meera Demo-Applicant');
  await expect(
    stageColumn(hr.page, 'New')
      .getByTestId('board-card')
      .filter({ hasText: 'Meera Demo-Applicant' }),
  ).toBeVisible();
  await expect(card).toContainText(reference);
  await axeBothThemes(hr.page, 'board with the new card');

  // ── 3. Dragged to Screening; the second person's stale drag is refused ───────────────────────
  await dragCard(hr.page, card, stageColumn(hr.page, 'Screening').locator('ul'));
  await expect(stageColumn(hr.page, 'Screening').getByText('Meera Demo-Applicant')).toBeVisible();
  await expect
    .poll(
      async () =>
        (
          await query<{ status: string }>(`select status from applications where id = $1`, [
            placed!.application_id,
          ])
        )[0]!.status,
    )
    .toBe('screening');
  await dragCard(
    other.page,
    cardOf(other.page, 'Meera Demo-Applicant'),
    stageColumn(other.page, 'Interview').locator('ul'),
  );
  await expect(other.page.getByText('Someone else moved this card first').first()).toBeVisible();
  await expect(
    stageColumn(other.page, 'Screening').getByText('Meera Demo-Applicant'),
  ).toBeVisible();
  expect(
    (
      await query<{ status: string }>(`select status from applications where id = $1`, [
        placed!.application_id,
      ])
    )[0]!.status,
  ).toBe('screening');
  const history = await query(
    `select to_kind from application_stage_events where application_id = $1 order by created_at`,
    [placed!.application_id],
  );
  expect(history.map((h) => h.to_kind)).toEqual(['new', 'screening']);

  // Hired cannot be set from the board (moved with the keyboard: the far column autoscrolls under a mouse drag).
  await keyboardMoveTo(hr.page, 'Meera Demo-Applicant', 'Hired');
  await expect(hr.page.getByText('Hired is set when the person joins').first()).toBeVisible();
  await expect(stageColumn(hr.page, 'Screening').getByText('Meera Demo-Applicant')).toBeVisible();

  // Then to Interview.
  await dragCard(
    hr.page,
    cardOf(hr.page, 'Meera Demo-Applicant'),
    stageColumn(hr.page, 'Interview').locator('ul'),
  );
  await expect(stageColumn(hr.page, 'Interview').getByText('Meera Demo-Applicant')).toBeVisible();
  await expect
    .poll(
      async () =>
        (
          await query<{ status: string }>(`select status from applications where id = $1`, [
            placed!.application_id,
          ])
        )[0]!.status,
    )
    .toBe('interview');
  const audits = await query(
    `select 1 from audit_log where action = 'recruitment.application.stage_change' and entity_id = $1`,
    [placed!.application_id],
  );
  expect(audits.length).toBe(2);

  // ── 4. Resume fields: nothing reaches the profile until a person decides ─────────────────────
  expect((await runFakeExtraction()).done).toBe(1);
  const profileBefore = await query<{ skills: string[]; location: string | null }>(
    `select skills, location from candidates where id = $1`,
    [placed!.candidate_id],
  );
  expect(profileBefore[0]!.skills).toEqual([]);
  await cardOf(hr.page, 'Meera Demo-Applicant').click();
  await expect(hr.page).toHaveURL(new RegExp(`/staff/hiring/candidates/${placed!.candidate_id}`));
  await hr.page.getByRole('tab', { name: 'Resume' }).click();
  const fields = hr.page.getByTestId('extraction-fields');
  await expect(fields).toContainText('AutoCAD', { timeout: 30_000 });
  const field = (key: string) => fields.locator(`[data-field="${key}"]`);
  await field('skills').getByRole('radio', { name: 'Accept' }).click();
  await field('totalYears').getByRole('radio', { name: 'Edit' }).click();
  await field('totalYears').getByRole('textbox').fill('7.5');
  await field('location').getByRole('radio', { name: 'Reject' }).click();
  await hr.page.getByRole('button', { name: 'Confirm 3 fields' }).click();
  await expect(hr.page.getByText('2 fields added to the profile').first()).toBeVisible();
  const confirmed = await query<{
    skills: string[];
    total_experience_years: string;
    location: string;
  }>(`select skills, total_experience_years, location from candidates where id = $1`, [
    placed!.candidate_id,
  ]);
  expect(confirmed[0]!.skills).toEqual(['AutoCAD', 'PVsyst', 'Commissioning']);
  expect(Number(confirmed[0]!.total_experience_years)).toBe(7.5);
  expect(confirmed[0]!.location).toBe('Pune'); // the rejected suggestion changed nothing
  expect(
    (
      await query(
        `select 1 from audit_log where action = 'recruitment.extraction.confirm' and entity_id = $1`,
        [placed!.candidate_id],
      )
    ).length,
  ).toBe(1);
  await hr.page.getByRole('tab', { name: 'Overview' }).click();
  await expect(hr.page.getByText('AutoCAD, PVsyst, Commissioning')).toBeVisible();
  await axeBothThemes(hr.page, 'candidate overview with a confirmed profile');

  // ── 5. A note that mentions a colleague ───────────────────────────────────────────────────────
  await hr.page.getByRole('tab', { name: 'Notes' }).click();
  await hr.page.getByLabel('Write a note').fill('Good first call.');
  await hr.page.getByRole('combobox', { name: 'Mention someone' }).click();
  await hr.page.getByRole('option', { name: colleague }).click();
  await hr.page.getByRole('button', { name: 'Add note' }).click();
  await expect(hr.page.getByTestId('notes-list')).toContainText(`Good first call. @${colleague}`);
  const mention = await query<{ user_id: string }>(
    `select user_id from notifications where event_key = 'recruitment.candidate.mentioned'`,
  );
  expect(mention.map((m) => m.user_id)).toEqual([other.staff.id]);

  // ── 6. A templated message, previewed and sent; its delivery state is on the timeline ────────
  await hr.page.getByRole('button', { name: 'Message', exact: true }).click();
  const dialog = hr.page.getByRole('dialog', { name: 'Send a message' });
  await dialog.getByRole('combobox', { name: 'Template' }).click();
  await hr.page.getByRole('option', { name: /Application received/ }).click();
  await expect(dialog.getByTestId('message-preview')).toContainText('Dear Meera,');
  await dialog.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(hr.page.getByText('Message queued').first()).toBeVisible();
  const timeline = hr.page.getByTestId('candidate-timeline');
  await expect(timeline).toContainText('email queued');
  expect(await deliverQueuedMessages()).toBe(1);
  await hr.page.reload();
  await ready(hr.page);
  await expect(hr.page.getByTestId('candidate-timeline')).toContainText('email sent');
  await expect(hr.page.getByTestId('candidate-timeline')).toContainText(
    'Moved from Screening to Interview',
  );

  // ── 7. The candidate sees a friendly status, never notes or reasons ──────────────────────────
  await page.goto('/candidate/applications');
  await expect(page.getByTestId('my-applications')).toContainText(reference);
  await expect(page.getByTestId('my-applications')).toContainText('Interviewing');
  const text = await page.getByTestId('my-applications').innerText();
  expect(text).not.toMatch(/Good first call|Screening|Application received|AutoCAD/);

  for (const s of [hr, other, guest]) await s.context.close();
});
