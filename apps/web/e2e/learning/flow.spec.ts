import { businessDate } from '@solarhr/core';
import { expect, hydrated, test, type Page } from '../auth/fixtures';
import { pickDate } from '../rules/helpers';
import { ASHA_STATE, BALA_STATE, LEAD_STATE, PEOPLE, STORY } from './env';
import { readIds } from './support';

/*
 * The story once at each width, by a technician of its own (Asha at 1440, Bala at 360): a
 * certificate is added with its file and confirmed by the lead; an assignment becomes done when the
 * trainer marks the session attended; the tracking list shows it and exports; an assessment is taken
 * and passed.
 */

const PDF = Buffer.from('%PDF-1.4\n% an invented certificate\n');
const today = () => businessDate('Asia/Kolkata');
const yearsFrom = (years: number) => {
  const [y, m] = today().split('-');
  return `${Number(y) + years}-${m}-01`;
};

test.describe.configure({ mode: 'serial' });

test('a certificate, a session, the tracking list and an assessment', async ({
  browser,
  baseURL,
}, info) => {
  test.setTimeout(300_000);
  const phone = info.project.name.includes('phone');
  const who = phone ? 'bala' : 'asha';
  const name = PEOPLE[who];
  const ids = readIds();
  const open = async (state: string): Promise<Page> => {
    // The project's own width, so the other person's screen is the same size.
    const { viewport, deviceScaleFactor, hasTouch } = info.project.use;
    const context = await browser.newContext({
      baseURL: baseURL!,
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
