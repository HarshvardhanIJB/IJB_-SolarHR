import { expect, test, type Page } from '@playwright/test';
import { closeHiringDb } from '../hiring/support';
import { staffSession } from '../hiring/session';
import {
  closeInterviewDb,
  createCandidateWithApplication,
  query,
  restoreInterviewData,
  scheduleDemoInterview,
} from './support';
import { TODAY } from './env';

/*
 * A scorecard filled in and submitted with the keyboard alone: from the list of interviews to the
 * confirmation, with no pointer. Rating groups take the arrow keys and Space, the recommendation
 * takes the arrow keys, buttons take Enter, and the confirmation dialog starts on Cancel.
 */

test.afterAll(async () => {
  await closeInterviewDb();
  await closeHiringDb();
});

async function tabUntil(page: Page, probe: () => Promise<boolean>, max = 150) {
  for (let i = 0; i < max; i += 1) {
    await page.keyboard.press('Tab');
    if (await probe()) return;
  }
  throw new Error('Tab never reached the control');
}
const focusedIn = (page: Page, selector: string) => async () =>
  page.evaluate((sel) => Boolean(document.activeElement?.closest(sel)), selector);

test('a panel member rates, recommends and submits a scorecard with the keyboard only', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(180_000);
  await restoreInterviewData();
  const person = await createCandidateWithApplication('Omkar Demo-Keyboard', '9000020003');
  const member = await staffSession(browser, baseURL!, 'Ishaan Demo-Panelist', 'interviewer');
  await member.page.clock.setFixedTime(new Date(TODAY));
  await scheduleDemoInterview(person.applicationId, [member.staff.id], '2030-03-14', '11:00');
  const page = member.page;

  await page.goto('/staff/hiring/my-interviews');
  await expect(page.getByTestId('my-interviews')).toContainText('Omkar');
  await tabUntil(page, () =>
    page.evaluate(
      () => (document.activeElement as HTMLElement | null)?.innerText?.includes('Omkar') ?? false,
    ),
  );
  await page.keyboard.press('Enter');
  const form = page.getByTestId('scorecard-form');
  await expect(form).toBeVisible();

  for (const name of [
    'Technical depth',
    'Problem solving',
    'Communication',
    'Safety and quality mindset',
    'Ownership',
  ]) {
    await tabUntil(
      page,
      focusedIn(
        page,
        `[role="group"][aria-label="${name}"], [aria-label="${name}"][role="radiogroup"]`,
      ),
    );
    // The rating is 4: move on three places (each key waits for the focus to arrive), then choose.
    for (const want of ['2', '3', '4']) {
      await page.keyboard.press('ArrowRight');
      await expect
        .poll(() =>
          page.evaluate(() => (document.activeElement as HTMLElement | null)?.textContent?.trim()),
        )
        .toBe(want);
    }
    await page.keyboard.press('Space');
    await expect(form.getByText('Exceeds expectations').first()).toBeVisible();
  }
  await tabUntil(page, focusedIn(page, '[role="radiogroup"][aria-label="Overall recommendation"]'));
  await page.keyboard.press('ArrowRight');
  await expect(form.getByRole('radio', { name: 'Hire', exact: true })).toBeFocused();
  await page.keyboard.press('Space');
  await expect(form.getByRole('radio', { name: 'Hire', exact: true })).toBeChecked();
  await tabUntil(page, async () =>
    page.evaluate(
      () =>
        (document.activeElement as HTMLElement | null)?.innerText?.trim() === 'Submit scorecard',
    ),
  );
  await page.keyboard.press('Enter');
  const confirm = page.getByRole('alertdialog');
  await expect(confirm).toBeVisible();
  // Focus starts on Cancel; Tab reaches the confirmation.
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('feedback-panel')).toBeVisible();
  const [card] = await query<{ status: string; recommendation: string }>(
    `select status, recommendation from interview_scorecards where interviewer_user_id = $1`,
    [member.staff.id],
  );
  expect(card).toEqual({ status: 'submitted', recommendation: 'hire' });
  await member.context.close();
});
