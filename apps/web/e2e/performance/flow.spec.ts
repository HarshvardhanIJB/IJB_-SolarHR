import { expect, test, type Browser, type Page } from '@playwright/test';
import {
  CYCLE_NAMES,
  GOAL_TITLES,
  PEOPLE,
  PERF_ASHA_STATE,
  PERF_BALA_STATE,
  PERF_EXEC_STATE,
  PERF_HR_STATE,
  PERF_LEAD_STATE,
  STORY,
  SUFFIX,
} from './env';
import { open, session, tabTo } from './helpers';
import { addLonePeerAnswer, closePerformanceDb, readIds } from './support';

/*
 * The release story of the brief, told on screen with different people, then the other things a person
 * does in these screens. HR changes one rating in calibration with a reason; an HR executive can follow
 * the cycle but not release it; before the release a second employee reads only the locked sentence;
 * HR releases the annual cycle from its record by typing its name; Asha opens "My review" and reads her
 * final rating, her manager's words and her peers' feedback without their names, and acknowledges it;
 * the other cycle, still open, stays locked for the second employee. Then Asha adds a goal and checks
 * in on another, writes a self review that autosaves and is submitted, a peer writes the feedback he
 * was asked for, the lead approves one nominated peer and declines the other with a reason, and one
 * form and one dialog are used with the keyboard only. The checks run one after another: each changes
 * the data the next one reads.
 */
test.describe.configure({ mode: 'serial' });

test.afterAll(async () => {
  await closePerformanceDb();
});

/** Runs `work` as one signed-in person in a browser of their own, and closes it afterwards. */
async function asPerson<R>(
  browser: Browser,
  baseURL: string,
  state: string,
  work: (page: Page) => Promise<R>,
): Promise<R> {
  const { context, page } = await session(browser, baseURL, state);
  try {
    return await work(page);
  } finally {
    await context.close();
  }
}

/** Everything the page says beside its rating scales, which list every step by name. */
const textBesideTheScales = (page: Page) =>
  page.locator('body').evaluate((body) => {
    const copy = body.cloneNode(true) as HTMLElement;
    copy
      .querySelectorAll('[data-testid$="-steps"], script, style')
      .forEach((node) => node.remove());
    return copy.textContent ?? '';
  });

const TOO_FEW =
  'Too few peers answered to keep them anonymous (at least 3 are needed), so their answers are not shown to you.';

const LOCKED = /Your manager.s review and your rating are shared when HR releases the cycle/;
const RAISE = 'Covered the night shift through the whole monsoon';
const ASHA_NOTE = 'Thank you, noted.';
const NEW_ANSWER = 'Led the rooftop crew through the monsoon without a lost day.';
const PEER_ANSWER = 'Shares what he knows with the whole crew.';

test('an HR executive follows the cycle but cannot release it', async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const ids = readIds();
  await asPerson(browser, baseURL!, PERF_EXEC_STATE, async (page) => {
    await open(page, `/staff/performance/cycles/${ids.cycles.annual}`);
    await expect(page.getByTestId('cycle-record')).toHaveAttribute('data-status', 'calibration');
    await expect(page.getByTestId('open-calibration')).toBeVisible();
    await expect(
      page.getByText('Only people with the right to release can release the results.'),
    ).toBeVisible();
    await expect(page.getByTestId('release-cycle')).toHaveCount(0);
  });
});

test('HR changes a rating in calibration with a reason and the history keeps it', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const ids = readIds();
  await asPerson(browser, baseURL!, PERF_HR_STATE, async (page) => {
    await open(page, '/staff/performance/calibration');
    const dev = page.locator(
      `[data-testid="calibration-rows-row"][data-id="${ids.reviews.annual.dev}"]:visible`,
    );
    await expect(dev).toContainText(PEOPLE.dev);
    await expect(page.getByTestId('tile-changed')).toContainText('1');
    await dev.getByTestId('change-rating').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText(`Change the rating of ${PEOPLE.dev}`);
    // Without a rating and a reason the button stays off.
    await expect(page.getByTestId('adjust-dialog-confirm')).toBeDisabled();
    await dialog.getByRole('combobox').click();
    await page.getByRole('option', { name: /^4 · Exceeds/ }).click();
    await page.getByTestId('adjust-dialog-reason').fill(RAISE);
    await expect(page.getByTestId('adjust-dialog-confirm')).toBeEnabled();
    await page.getByTestId('adjust-dialog-confirm').click();
    await expect(page.getByRole('dialog')).toHaveCount(0);

    // Two ratings are changed now; Dev's says Exceeds and has a history of its own.
    await expect(page.getByTestId('tile-changed')).toContainText('2');
    await expect(dev).toContainText('Exceeds');
    await expect(page.locator('[data-testid="rating-history"]:visible')).toHaveCount(2);
    await dev.getByTestId('rating-history').click();
    const history = page.getByTestId('history-sheet');
    await expect(history).toContainText('Meets to Exceeds');
    await expect(history).toContainText(RAISE);
    await expect(history).toContainText(PEOPLE.hr);
  });
});

test('before the release the second employee reads only the locked sentence', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  await asPerson(browser, baseURL!, PERF_BALA_STATE, async (page) => {
    await open(page, '/staff/performance/reviews/mine');
    await expect(page.getByTestId('cycle-status')).toHaveAttribute('data-status', 'calibration');
    const locked = page.getByTestId('result-locked');
    await expect(locked).toBeVisible();
    await expect(locked).toContainText(LOCKED);
    await expect(locked).toContainText('HR plans to release the cycle on 14 May 2027.');
    await expect(page.getByTestId('result')).toHaveCount(0);
    await expect(page.getByTestId('final-rating')).toHaveCount(0);
    await expect(page.getByText(STORY.managerSummary.bala)).toHaveCount(0);
  });
});

test('HR releases the cycle from its record by typing its name', async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const ids = readIds();
  await addLonePeerAnswer(ids);
  await asPerson(browser, baseURL!, PERF_HR_STATE, async (page) => {
    await open(page, `/staff/performance/cycles/${ids.cycles.annual}`);
    await expect(page.getByTestId('cycle-record')).toHaveAttribute('data-status', 'calibration');
    await page.getByTestId('release-cycle').click();
    const dialog = page.getByTestId('release-dialog');
    await expect(dialog).toBeVisible();
    await expect(page.getByRole('dialog')).toContainText(
      `Release the results of ${CYCLE_NAMES.annual}?`,
    );
    await expect(page.getByRole('dialog')).toContainText('This reaches 6 people.');
    await expect(dialog).toContainText('It cannot be undone.');
    await expect(dialog).toContainText(
      'People then see their final rating and must acknowledge it.',
    );
    await expect(page.getByTestId('release-confirm')).toBeDisabled();
    // A near miss does not release.
    await page.getByTestId('release-name').fill(CYCLE_NAMES.annual.slice(0, -1));
    await expect(page.getByTestId('release-confirm')).toBeDisabled();
    await page.getByTestId('release-name').fill(CYCLE_NAMES.annual);
    await expect(page.getByTestId('release-confirm')).toBeEnabled();
    await page.getByTestId('release-confirm').click();

    await expect(page.getByTestId('cycle-record')).toHaveAttribute('data-status', 'released');
    await expect(page.getByTestId('tile-released')).toContainText('6');
    await expect(page.getByTestId('release-cycle')).toHaveCount(0);
    await expect(page.getByTestId('close-cycle')).toBeVisible();
  });
});

test('Asha reads her result, her manager’s words and her peers’ words without names, and acknowledges it', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  await asPerson(browser, baseURL!, PERF_ASHA_STATE, async (page) => {
    await open(page, '/staff/performance/reviews/mine');
    await expect(page.getByTestId('cycle-status')).toHaveAttribute('data-status', 'released');
    await expect(page.getByTestId('result-locked')).toHaveCount(0);
    const result = page.getByTestId('result');
    await expect(result).toBeVisible();
    // One rating: the one that stands after calibration (Meets), not the manager's own (Exceeds).
    await expect(page.getByTestId('final-rating')).toHaveText(/^3\s*·\s*Meets$/);
    await expect(page.locator('[data-testid="result-rating"] [aria-current="step"]')).toContainText(
      'Meets',
    );
    await expect(result).toContainText('Released on');
    await expect(page.getByTestId('manager-answer-manager_summary')).toContainText(
      STORY.managerSummary.asha,
    );
    // The manager's own label (Exceeds) is nowhere on the page: the scale names it as a step, and only
    // there.
    const beside = await textBesideTheScales(page);
    expect(beside).toContain(STORY.managerSummary.asha);
    expect(beside).not.toContain('Exceeds');
    // Peers: anonymous on this template.
    await expect(result).toContainText('The peers are anonymous.');
    await expect(page.getByTestId('peer-answer')).toHaveCount(3);
    await expect(page.getByTestId('peer-author')).toHaveText([
      'A colleague',
      'A colleague',
      'A colleague',
    ]);
    await expect(page.getByTestId('peers-too-few')).toHaveCount(0);
    for (const words of [STORY.peerStrengths, ...Object.values(STORY.morePeerStrengths)])
      await expect(page.getByTestId('peer-answers')).toContainText(words);
    for (const peer of [PEOPLE.bala, PEOPLE.chetan, PEOPLE.head])
      await expect(result).not.toContainText(peer.replace(` ${SUFFIX}`, ''));
    await expect(result).not.toContainText(STORY.calibrationReason);
    await expect(page.getByTestId('amendments')).toHaveCount(0);

    // She acknowledges it, with a note, once.
    await expect(page.getByTestId('acknowledge-form')).toBeVisible();
    await page.getByTestId('acknowledge-note').fill(ASHA_NOTE);
    await page.getByTestId('acknowledge').click();
    const acknowledged = page.getByTestId('acknowledged');
    await expect(acknowledged).toContainText('You acknowledged this review');
    await expect(acknowledged).toContainText(ASHA_NOTE);
    await expect(page.getByTestId('acknowledge-form')).toHaveCount(0);
  });
});

test('the second employee reads his released result, and the open half-year review stays locked', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const ids = readIds();
  await asPerson(browser, baseURL!, PERF_BALA_STATE, async (page) => {
    await open(page, '/staff/performance/reviews/mine');
    await expect(page.getByTestId('cycle-status')).toHaveAttribute('data-status', 'released');
    await expect(page.getByTestId('final-rating')).toHaveText(/^3\s*·\s*Meets$/);
    await expect(page.getByTestId('manager-answer-manager_summary')).toContainText(
      STORY.managerSummary.bala,
    );
    // One colleague wrote about him: too few to stay anonymous, so he reads that and no answer.
    await expect(page.getByTestId('peers-too-few')).toContainText(TOO_FEW);
    await expect(page.getByTestId('peer-answer')).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText(STORY.lonePeerStrengths);
    await expect(page.getByTestId('result')).not.toContainText(
      PEOPLE.dev.replace(` ${SUFFIX}`, ''),
    );

    // The other cycle is still open: no rating, no words of anyone, only the locked sentence.
    await page.getByTestId(`cycle-switch-${ids.cycles.half}`).click();
    await expect(page.getByTestId('cycle-status')).toHaveAttribute('data-status', 'open');
    const locked = page.getByTestId('result-locked');
    await expect(locked).toBeVisible();
    await expect(locked).toContainText(LOCKED);
    await expect(locked).toContainText('HR plans to release the cycle on 4 Jun 2027.');
    await expect(page.getByTestId('result')).toHaveCount(0);
    await expect(page.getByTestId('final-rating')).toHaveCount(0);
  });
});

test('Asha adds a goal on screen and checks in on another', async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const ids = readIds();
  await asPerson(browser, baseURL!, PERF_ASHA_STATE, async (page) => {
    await open(page, '/staff/performance/goals');
    await expect(page.getByTestId('goal-row')).toHaveCount(2);
    await page.getByTestId('new-goal').click();
    const form = page.getByRole('dialog').getByTestId('goal-form');
    await expect(form).toBeVisible();
    await form.getByTestId('goal-title-input').fill(GOAL_TITLES.ashaNew);
    await form.getByTestId('goal-target-input').fill('100');
    await form.getByTestId('goal-weight-input').fill('10');
    await form.getByTestId('goal-due-input').getByRole('button').click();
    await page.locator('[data-date="2027-05-31"]').click();
    await expect(form.locator('[data-date-value="2027-05-31"]')).toBeAttached();
    await form.getByTestId('goal-save').click();
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await expect(page.getByTestId('goal-row')).toHaveCount(3);
    const added = page.getByTestId('goal-row').filter({ hasText: GOAL_TITLES.ashaNew });
    await expect(added).toHaveCount(1);
    await expect(added.getByTestId('goal-weight')).toHaveText('Weight 10');
    await expect(added.getByTestId('goal-due')).toContainText('Due 31 May 2027');
    // It belongs to no cycle yet, so the old lock date does not touch it.
    await expect(added.getByTestId('goal-locked')).toHaveCount(0);

    // A check-in on the second goal: the value, the note, and it joins the history.
    await open(page, `/staff/performance/goals/${ids.goals.ashaB}`);
    await expect(page.getByTestId('checkin-item')).toHaveCount(1);
    await page.getByTestId('checkin-value').fill('2');
    await page.getByTestId('checkin-note').fill('Both technicians passed their site test.');
    await page.getByTestId('checkin-save').click();
    await expect(page.getByTestId('checkin-item')).toHaveCount(2);
    await expect(page.getByTestId('goal-current')).toHaveText('2');
    const list = page.getByTestId('checkin-list');
    await expect(list).toContainText('Reached 2 (100% done)');
    await expect(list).toContainText('Both technicians passed their site test.');
    await expect(page.getByTestId('checkin-append-only')).toBeVisible();
  });
});

test('Asha writes her self review for the open cycle: it autosaves and is submitted', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const ids = readIds();
  await asPerson(browser, baseURL!, PERF_ASHA_STATE, async (page) => {
    const toHalfYear = async () => {
      await open(page, '/staff/performance/reviews/mine');
      await page.getByTestId(`cycle-switch-${ids.cycles.half}`).click();
      await expect(page.getByTestId('cycle-status')).toHaveAttribute('data-status', 'open');
      await expect(page.getByTestId('self-editor')).toBeVisible();
    };
    await toHalfYear();
    // Submitting before the required answer is written says what is missing and sends nothing.
    await page.getByTestId('submit-self').click();
    await expect(page.getByText('Answer this before you submit.')).toBeVisible();
    await expect(page.getByRole('alertdialog')).toHaveCount(0);

    await page.getByTestId('self-answer-self_achievements').fill(NEW_ANSWER);
    await expect(page.getByTestId('self-autosave')).toContainText('Saved');
    // The draft is kept: after a reload it is still there.
    await toHalfYear();
    await expect(page.getByTestId('self-answer-self_achievements')).toHaveValue(NEW_ANSWER);

    await page.getByTestId('submit-self').click();
    const confirm = page.getByRole('alertdialog');
    await expect(confirm).toContainText('Submit your self review?');
    await confirm.getByRole('button', { name: 'Submit', exact: true }).click();
    await expect(page.getByTestId('self-submitted')).toContainText('It can no longer be changed.');
    await expect(page.getByTestId('self-editor')).toHaveCount(0);
    await expect(page.getByTestId('self-answer-self_achievements')).toContainText(NEW_ANSWER);
  });
});

test('a peer writes the feedback he was asked for: it autosaves and is submitted', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  await asPerson(browser, baseURL!, PERF_BALA_STATE, async (page) => {
    await open(page, '/staff/performance/reviews/peers');
    const request = page.getByTestId('peer-request');
    await expect(request).toHaveCount(1);
    await expect(request).toContainText(`Feedback about ${PEOPLE.chetan}`);
    await page.getByTestId('peer-answer-peer_strengths').fill(PEER_ANSWER);
    await expect(page.getByTestId('peer-autosave')).toContainText('Saved');
    await page.getByTestId('submit-peer').click();
    const confirm = page.getByRole('alertdialog');
    await expect(confirm).toContainText(`Submit your feedback about ${PEOPLE.chetan}?`);
    await expect(confirm).toContainText('Your name is not shown with it.');
    await confirm.getByRole('button', { name: 'Submit', exact: true }).click();
    await expect(request).toHaveAttribute('data-status', 'submitted');
    await expect(page.getByTestId('peer-status')).toHaveText('Submitted');
    await expect(page.getByTestId('peer-submitted')).toHaveText(
      'You submitted this feedback. It can no longer be changed.',
    );
  });
});

test('the lead approves one nominated peer and declines the other with a reason', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const ids = readIds();
  await asPerson(browser, baseURL!, PERF_LEAD_STATE, async (page) => {
    await open(page, `/staff/performance/team/${ids.reviews.half.asha}`);
    await page.getByRole('tab', { name: /^Peers/ }).click();
    await expect(page.getByTestId('peers-summary')).toHaveText(
      '0 approved, 2 waiting for a decision, 0 written.',
    );
    const bala = page.getByTestId('nomination').filter({ hasText: PEOPLE.bala });
    const dev = page.getByTestId('nomination').filter({ hasText: PEOPLE.dev });

    await bala.getByTestId('approve-peer').click();
    await expect(bala).toHaveAttribute('data-status', 'approved');
    await expect(bala).toContainText('Approved');
    await expect(page.getByTestId('peers-summary')).toHaveText(
      '1 approved, 1 waiting for a decision, 0 written.',
    );

    // A decline needs a reason of at least five characters; the person reads it.
    await dev.getByTestId('decline-peer').click();
    await page.getByTestId('decline-reason').fill('no');
    await page.getByTestId('confirm-decline').click();
    await expect(page.getByText('Give a reason of at least 5 characters.')).toBeVisible();
    await expect(dev).toHaveAttribute('data-status', 'nominated');
    await page.getByTestId('decline-reason').fill(STORY.declineReason);
    await page.getByTestId('confirm-decline').click();
    await expect(dev).toHaveAttribute('data-status', 'declined');
    await expect(dev).toContainText(`Declined: ${STORY.declineReason}`);
    await expect(page.getByTestId('peers-summary')).toHaveText(
      '1 approved, 0 waiting for a decision, 0 written.',
    );
    await expect(page.getByTestId('approve-peer')).toHaveCount(0);
    await expect(page.getByTestId('decline-peer')).toHaveCount(0);
  });
});

test('a check-in is made with the keyboard only, and a sheet closes with Escape and gives the focus back', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const ids = readIds();
  await asPerson(browser, baseURL!, PERF_ASHA_STATE, async (page) => {
    await open(page, `/staff/performance/goals/${ids.goals.ashaA}`);
    await expect(page.getByTestId('checkin-item')).toHaveCount(2);

    // Value, how it is going, note, save: in that order, and Enter on the button saves.
    await tabTo(page, '[data-testid="checkin-value"]');
    await page.keyboard.press('Home');
    await page.keyboard.press('Shift+End');
    await page.keyboard.type('9');
    await page.keyboard.press('Tab');
    await expect(
      page.locator('[data-testid="checkin-confidence"] [role="combobox"]'),
    ).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByTestId('checkin-note')).toBeFocused();
    await page.keyboard.type('Site 7 is connected to the grid.');
    await page.keyboard.press('Tab');
    await expect(page.getByTestId('checkin-save')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('checkin-item')).toHaveCount(3);
    await expect(page.getByTestId('goal-current')).toHaveText('9');

    // The new goal sheet opens with Enter and closes with Escape; the focus returns to its button.
    await open(page, '/staff/performance/goals');
    await expect(page.getByTestId('goal-row')).toHaveCount(3);
    await tabTo(page, '[data-testid="new-goal"]');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.waitForFunction(() => !!document.activeElement?.closest('[role=dialog]'));
    // A dialog ignores Escape for a few milliseconds after it mounts: the key is pressed again until it is gone.
    await expect(async () => {
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 1000 });
    }).toPass();
    await expect(page.getByTestId('new-goal')).toBeFocused();
  });
});
