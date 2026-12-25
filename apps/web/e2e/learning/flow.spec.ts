import type { Browser, TestInfo } from '@playwright/test';
import { businessDate } from '@solarhr/core';
import { expect, hydrated, test, type Page } from '../auth/fixtures';
import { pickDate } from '../rules/helpers';
import { ASHA_STATE, BALA_STATE, HR_STATE, LEAD_STATE, PEOPLE, STORY } from './env';
import { readIds } from './support';

/*
 * The story once at each width, by a technician of its own (Asha at 1440, Bala at 360): a
 * certificate is added with its file and confirmed by the lead; an assignment becomes done when the
 * trainer marks the session attended; the tracking list shows it and exports; an assessment is taken
 * and passed. Then what went wrong is put right: the lead corrects that certificate, HR counts a
 * session attended before the training was given, and takes a mark off again.
 */

const PDF = Buffer.from('%PDF-1.4\n% an invented certificate\n');
const today = () => businessDate('Asia/Kolkata');
const yearsFrom = (years: number) => {
  const [y, m] = today().split('-');
  return `${Number(y) + years}-${m}-01`;
};

test.describe.configure({ mode: 'serial' });

/** Another person's screen, at the project's own width. */
const opener =
  (browser: Browser, baseURL: string, info: TestInfo) =>
  async (state: string): Promise<Page> => {
    const { viewport, deviceScaleFactor, hasTouch } = info.project.use;
    const context = await browser.newContext({
      baseURL,
      storageState: state,
      reducedMotion: 'reduce',
      ...(viewport ? { viewport } : {}),
      ...(deviceScaleFactor ? { deviceScaleFactor } : {}),
      ...(hasTouch ? { hasTouch } : {}),
    });
    const page = await context.newPage();
    const goto = page.goto.bind(page);
    page.goto = async (url, options) => {
      const response = await goto(url, options);
      await hydrated(page);
      return response;
    };
    return page;
  };

test('a certificate, a session, the tracking list and an assessment', async ({
  browser,
  baseURL,
}, info) => {
  test.setTimeout(300_000);
  const phone = info.project.name.includes('phone');
  const who = phone ? 'bala' : 'asha';
  const name = PEOPLE[who];
  const ids = readIds();
  const open = opener(browser, baseURL!, info);
  const learner = await open(phone ? BALA_STATE : ASHA_STATE);
  const lead = await open(LEAD_STATE);

  await test.step('add a certificate with its file', async () => {
    await learner.goto('/staff/learning');
    await learner.getByTestId('add-certificate').click();
    const sheet = learner.getByTestId('certification-sheet');
    await sheet.getByRole('combobox', { name: 'Certificate' }).click();
    await learner.getByRole('option', { name: 'Working at height' }).click();
    await sheet.getByTestId('certification-issuer').fill('Demo Safety Institute');
    await pickDate(learner, sheet.getByRole('button', { name: /Issued on/ }), yearsFrom(-1));
    await pickDate(learner, sheet.getByRole('button', { name: /Valid until/ }), yearsFrom(2));
    await learner.getByTestId('certification-save').click();
    const upload = learner.getByTestId('certificate-upload');
    await expect(upload).toBeVisible();
    await upload
      .locator('input[type="file"]')
      .first()
      .setInputFiles({ name: 'height.pdf', mimeType: 'application/pdf', buffer: PDF });
    await expect(learner.getByText('File added').first()).toBeVisible();
    await expect(
      learner.getByTestId('certification-row').getByText('Waiting to be confirmed'),
    ).toBeVisible();
  });

  await test.step('the lead confirms it', async () => {
    // What waits for the lead shows on their home.
    await lead.goto('/staff');
    await expect(lead.getByTestId('home-learning')).toContainText('to confirm');
    await lead.goto('/staff/learning/certifications');
    const row = lead.locator(`[data-testid="waiting-row"][data-person="${name}"]`);
    await expect(row.getByText('Working at height')).toBeVisible();
    await row.getByTestId('confirm-record').click();
    await expect(row).toHaveCount(0);
    await learner.goto('/staff/learning');
    await expect(
      learner.getByTestId('certification-row').locator('[data-state="valid"]'),
    ).toBeVisible();
  });

  await test.step('the assignment becomes done through the session', async () => {
    const card = learner.locator(
      `[data-testid="assignment-row"][data-training="${STORY.heightChecks}"]`,
    );
    await expect(card.getByText('Due by')).toBeVisible();
    await lead.goto(`/staff/learning/sessions/${ids.sessions[who]}`);
    const roster = lead.locator(`[data-testid="roster-row"][data-name="${name}"]`);
    await roster.getByTestId('mark-attended').click();
    await expect(roster.getByText('Attended', { exact: true }).first()).toBeVisible();
    await expect(lead.getByText('Attendance saved').first()).toBeVisible();
    await learner.goto('/staff/learning');
    await expect(learner.getByTestId('learning-done').getByText(STORY.heightChecks)).toBeVisible();
    await expect(card.locator('[data-state="done"]')).toBeVisible();
  });

  await test.step('the tracking list shows it and exports', async () => {
    await lead.goto('/staff/learning/tracking');
    const main = lead.locator('main#main');
    await expect(main.getByText(name).locator('visible=true').first()).toBeVisible();
    await expect(main.getByText(STORY.heightChecks).locator('visible=true').first()).toBeVisible();
    await expect(lead.getByTestId('count-done')).not.toHaveText('0');
    const download = lead.waitForEvent('download');
    await lead.getByTestId('tracking-export').click();
    expect((await download).suggestedFilename()).toBe(`training-team-${today()}.xlsx`);
  });

  await test.step('take the assessment and pass', async () => {
    await learner.goto(`/staff/learning/courses/${ids.trainings.ladder}`);
    await learner.getByTestId('assessment-start').click();
    const form = learner.getByTestId('assessment-form');
    await expect(form.getByText(STORY.question1)).toBeVisible();
    await form.getByRole('radio', { name: STORY.right1 }).click();
    await form.getByRole('checkbox', { name: STORY.right2a }).click();
    await form.getByRole('checkbox', { name: STORY.right2b }).click();
    await learner.getByTestId('assessment-submit').click();
    await expect(learner.getByTestId('assessment-result')).toContainText('Passed with 100%');
    await expect(learner.getByTestId('course-assignment')).toContainText('You finished this on');
    await expect(learner.getByTestId('assessment-certificate')).toBeVisible();
  });

  await learner.context().close();
  await lead.context().close();
});

test('a certificate corrected, early attendance counted and a mark taken off', async ({
  browser,
  baseURL,
}, info) => {
  test.setTimeout(300_000);
  const who = info.project.name.includes('phone') ? 'bala' : 'asha';
  const ids = readIds();
  const open = opener(browser, baseURL!, info);
  const lead = await open(LEAD_STATE);
  const hr = await open(HR_STATE);
  const record = `/staff/learning/people/${ids.persons[who]}`;
  const session = `/staff/learning/sessions/${ids.held[who]}`;
  const year = (date: string) => date.slice(0, 4);

  await test.step('correct the certificate that was confirmed', async () => {
    await lead.goto(record);
    const rows = lead.locator('[data-testid="certification-row"][data-name="Working at height"]');
    await rows.getByRole('button', { name: 'Correct', exact: true }).click();
    const sheet = lead.getByTestId('correction-sheet');
    await expect(lead.getByRole('heading', { name: 'Correct Working at height' })).toBeVisible();
    await expect(sheet).toContainText(
      'This replaces the record, keeps its file and counts at once.',
    );
    await pickDate(lead, sheet.getByRole('button', { name: /Valid until/ }), yearsFrom(1));
    await sheet
      .getByRole('textbox', { name: /What was wrong/ })
      .fill('The paper says a year less.');
    await lead.getByRole('button', { name: 'Save correction' }).click();
    await expect(lead.getByText('Corrected', { exact: true }).first()).toBeVisible();
    await expect(rows).toHaveCount(2);
    const current = rows.filter({ has: lead.locator('[data-state="valid"]') });
    await expect(current).toContainText(new RegExp(`valid until 1 \\w+ ${year(yearsFrom(1))}`));
    const old = rows.filter({ has: lead.locator('[data-status="corrected"]') });
    await expect(old).toContainText('Corrected');
    await expect(old).toContainText(new RegExp(`valid until 1 \\w+ ${year(yearsFrom(2))}`));
  });

  const card = hr.locator(`[data-testid="assignment-row"][data-training="${STORY.gate}"]`);
  const roster = (page: Page) =>
    page.locator(`[data-testid="roster-row"][data-name="${PEOPLE[who]}"]`);
  const notCounted = 'Not counted: the training was assigned after this session.';

  await test.step('the trainer marks a session held before the training was given', async () => {
    await lead.goto(session);
    await roster(lead).getByTestId('mark-attended').click();
    await expect(roster(lead).getByText(notCounted)).toBeVisible();
    // Counting it is the training administrator's, not the trainer's.
    await expect(roster(lead).getByRole('button', { name: 'Count it' })).toHaveCount(0);
  });

  await test.step('HR counts it on the record', async () => {
    await hr.goto(record);
    await expect(card).toContainText(
      /Came to a session on .+, before this was assigned\. Not counted yet\./,
    );
    await card.getByRole('button', { name: 'Count it' }).click();
    await expect(hr.getByText('Counted', { exact: true }).first()).toBeVisible();
    await expect(card.locator('[data-state="done"]')).toBeVisible();
    await expect(card.getByRole('button', { name: 'Count it' })).toHaveCount(0);
  });

  await test.step('the mark is taken off, and what it completed is open again', async () => {
    await hr.goto(session);
    await roster(hr).getByRole('button', { name: 'Clear mark' }).click();
    await expect(hr.getByText('Attendance saved').first()).toBeVisible();
    await expect(roster(hr).getByRole('button', { name: 'Clear mark' })).toHaveCount(0);
    await hr.goto(record);
    await expect(card).toContainText('Due by');
    await expect(card.locator('[data-state="done"]')).toHaveCount(0);
  });

  await test.step('marked again, HR counts it on the session', async () => {
    await hr.goto(session);
    await roster(hr).getByTestId('mark-attended').click();
    await expect(roster(hr).getByText(notCounted)).toBeVisible();
    await roster(hr).getByRole('button', { name: 'Count it' }).click();
    await expect(hr.getByText('Counted', { exact: true }).first()).toBeVisible();
    await expect(roster(hr).getByText(notCounted)).toHaveCount(0);
  });

  await lead.context().close();
  await hr.context().close();
});
