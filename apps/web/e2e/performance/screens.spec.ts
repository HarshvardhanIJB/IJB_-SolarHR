import { expect, expectNoAxeViolations, setTheme, settle, test, type Page } from '../auth/fixtures';
import {
  CYCLE_NAMES,
  GOAL_TITLES,
  PEOPLE,
  PERF_ASHA_STATE,
  PERF_BALA_STATE,
  PERF_HR_STATE,
  PERF_LEAD_STATE,
  STORY,
} from './env';
import { expectNoRawKeys, expectNoSidewaysScroll } from './helpers';
import { DATE_TEXT, expectScreen } from '../shared/screen';
import { closePerformanceDb, readIds, type StoryIds } from './support';

/*
 * Every goals, reviews and feedback screen in light and dark, at the project's width (1440 and 360):
 * WCAG 2.2 AA with no violations, no raw translation key or code on screen, no sideways page scroll at
 * 360 px, and the words and structure of the screen asserted from the invented story (no pictures are
 * compared). The data is this package's own invented team, its goals and its two cycles (an annual one
 * in calibration and a half-year one still open), made by the setup project; the server's clock is
 * fixed on Monday 3 May 2027, 10:00 in India, so nothing here depends on the day the tests run. The two
 * widths run side by side, so these checks only read: every change on screen is in flow.spec.ts.
 */

test.afterAll(async () => {
  await closePerformanceDb();
});

interface Context {
  page: Page;
  ids: StoryIds;
  phone: boolean;
}

interface Screen {
  name: string;
  state: string;
  path: (ids: StoryIds) => string;
  check: (context: Context) => Promise<void>;
}

const heading = (page: Page, name: string | RegExp) =>
  page.getByRole('heading', { name, exact: typeof name === 'string' }).first();

/** The row of a table or list that carries this data-id (the visible copy: tables and cards both exist). */
const visibleRow = (page: Page, testId: string, id: string) =>
  page.locator(`[data-testid="${testId}"][data-id="${id}"]:visible`);

const screens: Screen[] = [
  {
    name: 'goals-mine',
    state: PERF_ASHA_STATE,
    path: () => '/staff/performance/goals',
    check: async ({ page, ids }) => {
      await expect(heading(page, 'Goals')).toBeVisible();
      await expect(page.getByRole('tab', { name: /^My goals/ })).toBeVisible();
      await expect(page.getByRole('tab', { name: /^Company alignment/ })).toBeVisible();
      // Asha has no team: the team tab is not offered.
      await expect(page.getByRole('tab', { name: /^Team goals/ })).toHaveCount(0);
      await expect(page.getByTestId('new-goal')).toBeVisible();
      await expect(page.getByTestId('goal-row')).toHaveCount(2);
      await expect(page.getByTestId('weight-used')).toHaveText('90 of 100 weight used');
      await expect(page.getByTestId('weight-overall')).toHaveText('50% done overall');
      await expect(page.getByText('10 weight left to give to a new goal.')).toBeVisible();

      const first = page.locator(`[data-testid="goal-row"][data-goal-id="${ids.goals.ashaA}"]`);
      await expect(first.getByTestId('goal-title')).toHaveText(GOAL_TITLES.ashaA);
      await expect(first).toContainText(`Aligned to ${GOAL_TITLES.department}`);
      await expect(first.getByTestId('goal-weight')).toHaveText('Weight 60');
      // The cycle's lock date (31 Jan 2027) has passed, and the goal is late.
      await expect(first.getByTestId('goal-locked')).toHaveText('Locked');
      await expect(first.getByTestId('goal-confidence')).toHaveText('At risk');
      await expect(first).toContainText('6 of 12');
      await expect(first.getByTestId('goal-due')).toContainText('Due 31 Mar 2027');
      await expect(first.getByTestId('goal-due')).toContainText('Overdue');

      const second = page.locator(`[data-testid="goal-row"][data-goal-id="${ids.goals.ashaB}"]`);
      await expect(second.getByTestId('goal-title')).toHaveText(GOAL_TITLES.ashaB);
      await expect(second.getByTestId('goal-confidence')).toHaveText('On track');
      await expect(second).toContainText('1 of 2');
      await expect(second.getByTestId('goal-weight')).toHaveText('Weight 30');
    },
  },
  {
    name: 'goals-company',
    state: PERF_ASHA_STATE,
    path: () => '/staff/performance/goals?tab=company',
    check: async ({ page, phone }) => {
      await expect(page.getByRole('tab', { name: /^Company alignment/ })).toHaveAttribute(
        'aria-selected',
        'true',
      );
      const tree = page.getByTestId('alignment-tree');
      await expect(tree).toBeVisible();
      await expect(
        page.getByText(/^Company goals, the department goals aligned to them/),
      ).toBeVisible();
      await expect(
        page.locator('[data-testid="tree-node"][data-level="company"]').first(),
      ).toBeVisible();
      await expect(tree.getByRole('link', { name: GOAL_TITLES.company })).toBeVisible();
      await expect(tree.getByRole('link', { name: GOAL_TITLES.department })).toBeVisible();
      // On a phone the department goals start closed; on a wide screen Asha's own goals show under them.
      if (!phone) {
        await expect(tree.getByRole('link', { name: GOAL_TITLES.ashaA })).toBeVisible();
        await expect(tree.getByRole('link', { name: GOAL_TITLES.ashaB })).toBeVisible();
      }
      // Nobody else's personal goal is in her tree.
      await expect(tree.getByText(GOAL_TITLES.balaA)).toHaveCount(0);
      await expect(tree.getByText('Goals aligned below: 50% done').first()).toBeVisible();
    },
  },
  {
    name: 'goals-team',
    state: PERF_LEAD_STATE,
    path: () => '/staff/performance/goals?tab=team',
    check: async ({ page, ids }) => {
      await expect(page.getByRole('tab', { name: /^Team goals/ })).toHaveAttribute(
        'aria-selected',
        'true',
      );
      await expect(page.getByTestId('team-group')).toHaveCount(2);
      await expect(
        page.locator(`[data-testid="team-group"][data-person-id="${ids.persons.asha}"]`),
      ).toContainText(PEOPLE.asha);
      await expect(
        page.locator(`[data-testid="team-group"][data-person-id="${ids.persons.bala}"]`),
      ).toContainText(PEOPLE.bala);
      await expect(page.getByText(GOAL_TITLES.ashaA)).toBeVisible();
      await expect(page.getByText(GOAL_TITLES.balaA)).toBeVisible();
      await expect(page.getByText('2 goals').first()).toBeVisible();
      await expect(page.getByTestId('team-person')).toBeVisible();
    },
  },
  {
    name: 'goal-record',
    state: PERF_ASHA_STATE,
    path: (ids) => `/staff/performance/goals/${ids.goals.ashaA}`,
    check: async ({ page }) => {
      await expect(heading(page, GOAL_TITLES.ashaA)).toBeVisible();
      await expect(page.getByTestId('goal-record').getByTestId('goal-locked')).toHaveText('Locked');
      for (const name of [/^Check-ins/, /^Alignment/, /^Changes/, /^Edit/]) {
        await expect(page.getByRole('tab', { name })).toBeVisible();
      }
      await expect(page.getByTestId('goal-current')).toHaveText('6');
      await expect(page.getByText(/The lock date of this goal/)).toBeVisible();
      await expect(page.getByTestId('checkin-form')).toBeVisible();
      // A check-in is history: the screen says it is never edited or deleted.
      await expect(page.getByTestId('checkin-append-only')).toHaveText(
        'A check-in is never edited or deleted. To correct one, add a new check-in.',
      );
      await expect(page.getByTestId('checkin-item')).toHaveCount(2);
      const list = page.getByTestId('checkin-list');
      await expect(list).toContainText('Reached 3 (25% done)');
      await expect(list).toContainText('Reached 6 (50% done)');
      await expect(list).toContainText('Three done');
      await expect(list).toContainText('Site 7 waits for the grid connection');

      await page.getByRole('tab', { name: /^Alignment/ }).click();
      await expect(page.getByTestId('alignment-parent')).toContainText(GOAL_TITLES.department);
      await expect(page.getByText('No goal you can see is aligned to this one yet.')).toBeVisible();
      await page.getByRole('tab', { name: /^Changes/ }).click();
      await expect(page.getByTestId('goal-changes')).toContainText(
        'No change has been made to this goal after its lock date.',
      );
      await expect(page.getByTestId('goal-changes')).toContainText(
        'The lock date has passed: a change you make now goes to your manager for agreement',
      );
    },
  },
  {
    name: 'my-review',
    state: PERF_ASHA_STATE,
    path: () => '/staff/performance/reviews/mine',
    check: async ({ page, ids }) => {
      await expect(heading(page, 'My review')).toBeVisible();
      await expect(page.getByText(CYCLE_NAMES.annual).first()).toBeVisible();
      await expect(page.getByTestId('cycle-status')).toHaveAttribute('data-status', 'calibration');
      await expect(page.getByTestId('cycle-status')).toHaveText('In calibration');
      await expect(page.getByText('Now: Calibration')).toBeVisible();
      // Two cycles: a switch between them.
      await expect(page.getByTestId('cycle-switch')).toBeVisible();
      await expect(page.getByTestId(`cycle-switch-${ids.cycles.annual}`)).toContainText(
        CYCLE_NAMES.annual,
      );
      await expect(page.getByTestId(`cycle-switch-${ids.cycles.half}`)).toContainText(
        CYCLE_NAMES.half,
      );
      const dates = page.getByTestId('stage-dates');
      await expect(dates).toContainText('Self review due');
      await expect(dates).toContainText('10 Apr 2027');
      await expect(dates).toContainText('Release planned');
      await expect(dates).toContainText('14 May 2027');
      // Her manager did not change during the cycle.
      await expect(page.getByTestId('manager-changed')).toHaveCount(0);
      await expect(page.getByTestId('review-excluded')).toHaveCount(0);

      // The self review was submitted and can no longer be changed.
      await expect(page.getByTestId('self-submitted')).toHaveText(
        /^Submitted on \d{1,2} \w{3} \d{4}\. It can no longer be changed\.$/,
      );
      await expect(page.getByTestId('self-editor')).toHaveCount(0);
      await expect(page.getByTestId('self-answer-self_achievements')).toContainText(
        STORY.selfAchievements.asha,
      );

      // Peers: Bala, Chetan and Hari approved, Dev declined with the reason; nominations are closed.
      await expect(page.getByTestId('nomination')).toHaveCount(4);
      const approved = page.locator('[data-testid="nomination"][data-status="approved"]');
      await expect(approved).toHaveCount(3);
      await expect(approved.first()).toContainText('Approved');
      await expect(approved.filter({ hasText: PEOPLE.bala })).toHaveCount(1);
      const declined = page.locator('[data-testid="nomination"][data-status="declined"]');
      await expect(declined).toContainText(PEOPLE.dev);
      await expect(declined).toContainText('Declined');
      await expect(declined).toContainText(`Your manager declined: ${STORY.declineReason}`);
      await expect(page.getByTestId('nominations-closed')).toHaveText('Nominations are closed.');

      // Before release: the locked card, no rating, nothing the manager, the peers or HR wrote.
      const locked = page.getByTestId('result-locked');
      await expect(locked).toBeVisible();
      await expect(locked).toContainText(
        /Your manager.s review and your rating are shared when HR releases the cycle/,
      );
      await expect(locked).toContainText('HR plans to release the cycle on 14 May 2027.');
      await expect(page.getByTestId('result')).toHaveCount(0);
      await expect(page.getByTestId('final-rating')).toHaveCount(0);
      await expect(page.getByText(STORY.managerSummary.asha)).toHaveCount(0);
      await expect(page.getByText(STORY.peerStrengths)).toHaveCount(0);
      await expect(page.getByText(STORY.calibrationReason)).toHaveCount(0);
    },
  },
  {
    name: 'my-review-second-employee',
    state: PERF_BALA_STATE,
    path: () => '/staff/performance/reviews/mine',
    check: async ({ page }) => {
      await expect(heading(page, 'My review')).toBeVisible();
      await expect(page.getByTestId('cycle-status')).toHaveAttribute('data-status', 'calibration');
      await expect(page.getByTestId('self-submitted')).toBeVisible();
      await expect(page.getByTestId('nominations-empty')).toHaveText(
        'You have not nominated anyone yet.',
      );
      // His review is still unreleased: the locked sentence and no rating.
      await expect(page.getByTestId('result-locked')).toContainText(
        /Your manager.s review and your rating are shared when HR releases the cycle/,
      );
      await expect(page.getByTestId('final-rating')).toHaveCount(0);
      await expect(page.getByText(STORY.managerSummary.bala)).toHaveCount(0);
    },
  },
  {
    name: 'peer-requests',
    state: PERF_BALA_STATE,
    path: () => '/staff/performance/reviews/peers',
    check: async ({ page }) => {
      await expect(heading(page, 'Peer feedback')).toBeVisible();
      await expect(page.getByText('Feedback colleagues have asked you to write.')).toBeVisible();
      // Only the open cycle's approved request: the annual cycle is closed to peers.
      const request = page.getByTestId('peer-request');
      await expect(request).toHaveCount(1);
      await expect(request).toHaveAttribute('data-status', 'todo');
      await expect(request).toContainText(`Feedback about ${PEOPLE.chetan}`);
      await expect(request).toContainText(CYCLE_NAMES.half);
      await expect(request).toContainText('due 14 May 2027');
      await expect(page.getByTestId('peer-status')).toHaveText('To do');
      await expect(page.getByTestId('peer-visibility')).toContainText(
        'Your name is not shown to the person.',
      );
      await expect(page.getByTestId('peer-visibility')).toContainText(
        'They read it only after HR releases the cycle.',
      );
      await expect(page.getByTestId('peer-answer-peer_strengths')).toBeVisible();
      await expect(page.getByTestId('submit-peer')).toHaveText('Submit feedback');
    },
  },
  {
    name: 'peer-requests-none',
    state: PERF_ASHA_STATE,
    path: () => '/staff/performance/reviews/peers',
    check: async ({ page }) => {
      await expect(heading(page, 'Peer feedback')).toBeVisible();
      await expect(page.getByTestId('peer-empty')).toContainText(
        'Nobody has asked you for feedback',
      );
      await expect(page.getByTestId('peer-request')).toHaveCount(0);
    },
  },
  {
    name: 'team-reviews',
    state: PERF_LEAD_STATE,
    path: () => '/staff/performance/team',
    check: async ({ page, ids }) => {
      await expect(heading(page, 'Team reviews')).toBeVisible();
      await expect(page.getByText(CYCLE_NAMES.annual).first()).toBeVisible();
      await expect(page.getByTestId('cycle-status')).toHaveText('In calibration');
      await expect(page.getByText('Manager reviews due 24 Apr 2027')).toBeVisible();

      // The people of her line, none of herself, each one she writes the review of.
      const rows = page.locator('[data-testid="team-row"]:visible');
      await expect(rows).toHaveCount(3);
      for (const key of ['asha', 'bala', 'chetan'] as const) {
        const row = visibleRow(page, 'team-row', ids.reviews.annual[key]);
        await expect(row).toContainText(PEOPLE[key]);
        await expect(row).toHaveAttribute('data-mine', 'true');
      }
      await expect(rows.filter({ hasText: PEOPLE.lead })).toHaveCount(0);

      // Filter chips, with how many each holds.
      const filters = page.getByTestId('team-filters');
      await expect(filters).toBeVisible();
      await expect(page.getByTestId('team-filter-all')).toContainText('All');
      await expect(page.getByTestId('team-filter-write')).toContainText('Waiting for me to write');
      await expect(page.getByTestId('team-filter-approve')).toContainText('Peers to approve');
      await expect(page.getByTestId('team-filter-done')).toContainText('Done');
      await page.getByTestId('team-filter-write').click();
      // The cycle is in calibration: nothing waits for her any more.
      await expect(page.getByTestId('team-empty')).toContainText('No review matches this filter.');
      await page.getByTestId('team-filter-done').click();
      await expect(rows).toHaveCount(3);
    },
  },
  {
    name: 'manager-review-open-cycle',
    state: PERF_LEAD_STATE,
    path: (ids) => `/staff/performance/team/${ids.reviews.half.asha}`,
    check: async ({ page }) => {
      await expect(page.getByTestId('review-record')).toBeVisible();
      await expect(heading(page, PEOPLE.asha)).toBeVisible();
      await expect(page.getByTestId('cycle-status').first()).toHaveText('Open');
      await expect(page.getByTestId('record-banner-manager-changed')).toHaveCount(0);
      const aside = page.getByTestId('record-aside');
      await expect(aside).toContainText('Manager on the cut-off date');
      await expect(aside).toContainText(PEOPLE.lead);
      for (const name of [/^Their self review/, /^Goals/, /^Peers/, /^Your review/]) {
        await expect(page.getByRole('tab', { name })).toBeVisible();
      }
      await expect(page.getByRole('tab', { name: /^Calibration/ })).toHaveCount(0);
      await expect(page.getByTestId('record-self-missing')).toHaveText(
        `${PEOPLE.asha} has not submitted a self review yet.`,
      );

      // Peers: two waiting for her decision, each to approve or decline.
      await page.getByRole('tab', { name: /^Peers/ }).click();
      await expect(page.getByTestId('peers-summary')).toHaveText(
        '0 approved, 2 waiting for a decision, 0 written.',
      );
      await expect(
        page.getByText(`${PEOPLE.asha} will not see which peer wrote what. You and HR can.`),
      ).toBeVisible();
      await expect(
        page.getByText('At least 3 peers are needed, and up to 5 are allowed.'),
      ).toBeVisible();
      await expect(page.getByTestId('nomination')).toHaveCount(2);
      await expect(page.locator('[data-testid="nomination"][data-status="nominated"]')).toHaveCount(
        2,
      );
      await expect(page.getByTestId('approve-peer')).toHaveCount(2);
      await expect(page.getByTestId('decline-peer')).toHaveCount(2);
      await expect(
        page.getByRole('button', { name: `Approve ${PEOPLE.bala} as a peer` }),
      ).toBeVisible();
      await expect(
        page.getByRole('button', { name: `Decline ${PEOPLE.dev} as a peer` }),
      ).toBeVisible();
      await expect(page.getByTestId('peer-answers-none')).toHaveText(
        'No peer has written feedback yet.',
      );

      // Her own review of Asha: the form, ready to write.
      await page.getByRole('tab', { name: /^Your review/ }).click();
      await expect(page.getByTestId('manager-editor')).toContainText(
        `Write your review of ${PEOPLE.asha}. Your drafts are saved as you write.`,
      );
      await expect(page.getByTestId('submit-manager')).toHaveText('Submit review');
      await expect(page.getByTestId('manager-answer-manager_summary')).toBeVisible();
    },
  },
  {
    name: 'manager-review-calibrated',
    state: PERF_LEAD_STATE,
    path: (ids) => `/staff/performance/team/${ids.reviews.annual.asha}`,
    check: async ({ page }) => {
      await expect(page.getByTestId('review-record')).toBeVisible();
      await expect(heading(page, PEOPLE.asha)).toBeVisible();
      await expect(page.getByTestId('cycle-status').first()).toHaveText('In calibration');
      await expect(page.getByTestId('record-self')).toBeVisible();
      await expect(page.getByTestId('self-answer-self_achievements')).toContainText(
        STORY.selfAchievements.asha,
      );

      // Peers: the one who wrote is named to the manager; the declined one carries the reason.
      await page.getByRole('tab', { name: /^Peers/ }).click();
      await expect(page.getByTestId('peers-summary')).toHaveText(
        '3 approved, 0 waiting for a decision, 3 written.',
      );
      await expect(page.getByTestId('approve-peer')).toHaveCount(0);
      await expect(page.getByTestId('decline-peer')).toHaveCount(0);
      await expect(page.getByTestId('peer-answer')).toHaveCount(3);
      // The people who write the review know who wrote what.
      expect((await page.getByTestId('peer-author').allTextContents()).sort()).toEqual(
        [PEOPLE.bala, PEOPLE.chetan, PEOPLE.head].sort(),
      );
      await expect(page.getByTestId('peer-answers')).toContainText(STORY.peerStrengths);
      await expect(
        page.locator('[data-testid="nomination"][data-status="declined"]'),
      ).toContainText(`Declined: ${STORY.declineReason}`);

      // Her review was submitted; HR changed the rating in calibration and the trail says so.
      await page.getByRole('tab', { name: /^Your review/ }).click();
      await expect(page.getByTestId('manager-submitted')).toContainText('Submitted on');
      await expect(page.getByTestId('manager-answer-manager_summary')).toContainText(
        STORY.managerSummary.asha,
      );
      await expect(page.getByTestId('final-rating')).toHaveText(
        'Rating after calibration: 3 · Meets',
      );
      await page.getByRole('tab', { name: /^Calibration/ }).click();
      const trail = page.getByTestId('calibration-trail');
      await expect(trail).toContainText('Rating moved from 4 · Exceeds to 3 · Meets');
      await expect(trail).toContainText(`Reason: ${STORY.calibrationReason}`);
      await expect(trail).toContainText(PEOPLE.hr);
      await expect(trail).toContainText('Rating now: 3 · Meets');
    },
  },
  {
    name: 'calibration-hr',
    state: PERF_HR_STATE,
    path: () => '/staff/performance/calibration',
    check: async ({ page, ids }) => {
      await expect(heading(page, 'Calibration')).toBeVisible();
      await expect(page.getByText(CYCLE_NAMES.annual).first()).toBeVisible();
      await expect(page.getByTestId('cycle-status').first()).toHaveText('In calibration');
      await expect(page.getByTestId('calibration-cycle')).toContainText(CYCLE_NAMES.annual);
      await expect(page.getByTestId('calibration-notice')).toHaveCount(0);
      await expect(page.getByTestId('calibration-own-line')).toHaveCount(0);

      // Six people are in the cycle (the director is left out), each with a rating, one of them changed.
      const people = page.getByTestId('tile-people');
      await expect(people).toContainText('People');
      await expect(people).toContainText('6');
      await expect(page.getByTestId('tile-rated')).toContainText('With a rating');
      await expect(page.getByTestId('tile-rated')).toContainText('of 6');
      await expect(page.getByTestId('tile-changed')).toContainText('Changed in calibration');
      await expect(page.getByTestId('tile-changed')).toContainText('1');
      await expect(page.getByTestId('tile-waiting')).toContainText('Waiting for a manager rating');
      await expect(page.getByTestId('tile-waiting')).toContainText('0');

      // HR sees the distribution, with names, and by department.
      await expect(page.getByTestId('distribution')).toBeVisible();
      await expect(page.getByTestId('distribution-suppressed')).toHaveCount(0);
      const buckets = page.getByTestId('distribution-buckets');
      await expect(buckets.getByText('Meets: 4 (66%)')).toBeVisible();
      await expect(buckets.getByText('Exceeds: 1 (16%)')).toBeVisible();
      await expect(buckets.getByText('Outstanding: 1 (16%)')).toBeVisible();
      await expect(page.getByText('Names are shown to HR only.')).toHaveCount(0);
      await expect(page.getByTestId('by-department')).toBeVisible();
      await expect(page.getByTestId('department-row')).toHaveCount(1);
      await expect(page.getByTestId('department-row')).toContainText('6 people');

      // The table: everyone with a rating; Asha's was moved from Exceeds to Meets, with a history.
      await expect(page.locator('[data-testid="calibration-rows-row"]:visible')).toHaveCount(6);
      for (const key of ['asha', 'bala', 'chetan', 'dev', 'head', 'lead'] as const) {
        await expect(
          visibleRow(page, 'calibration-rows-row', ids.reviews.annual[key]),
        ).toContainText(PEOPLE[key]);
      }
      const asha = visibleRow(page, 'calibration-rows-row', ids.reviews.annual.asha);
      await expect(asha).toContainText('Exceeds');
      await expect(asha).toContainText('Meets');
      await expect(asha.getByTestId('rating-history')).toBeVisible();
      await expect(asha.getByTestId('change-rating')).toBeVisible();
      await expect(page.locator('[data-testid="rating-history"]:visible')).toHaveCount(1);
      await expect(page.locator('[data-testid="change-rating"]:visible')).toHaveCount(6);
      await expect(page.getByRole('link', { name: 'Open the cycle record' })).toHaveAttribute(
        'href',
        `/staff/performance/cycles/${ids.cycles.annual}`,
      );
    },
  },
  {
    name: 'calibration-own-line',
    state: PERF_LEAD_STATE,
    path: () => '/staff/performance/calibration',
    check: async ({ page }) => {
      await expect(heading(page, 'Calibration')).toBeVisible();
      await expect(page.getByTestId('calibration-own-line')).toContainText(
        'You see only your own line. Names in the distribution are shown to HR only.',
      );
      // Her line is three people: no distribution is drawn, and she cannot change a rating.
      await expect(page.getByTestId('tile-people')).toContainText('3');
      await expect(page.getByTestId('distribution-suppressed')).toContainText(
        'The group is smaller than five people, so the distribution is not shown.',
      );
      await expect(page.getByTestId('distribution')).toHaveCount(0);
      await expect(page.getByTestId('by-department')).toHaveCount(0);
      await expect(page.locator('[data-testid="calibration-rows-row"]:visible')).toHaveCount(3);
      await expect(page.getByTestId('change-rating')).toHaveCount(0);
      await expect(page.getByTestId('calibration-cycle')).toHaveCount(0);
    },
  },
  {
    name: 'cycles-list',
    state: PERF_HR_STATE,
    path: () => '/staff/performance/cycles',
    check: async ({ page, ids }) => {
      await expect(heading(page, 'Review cycles')).toBeVisible();
      await expect(page.getByTestId('new-cycle')).toHaveText('New cycle');
      await expect(page.locator('[data-testid="cycle-row"]:visible')).toHaveCount(2);
      const body = page.locator('body');
      await expect(body).toContainText(CYCLE_NAMES.annual);
      await expect(body).toContainText(CYCLE_NAMES.half);
      await expect(body).toContainText('Self 6 · Manager 6 of 6');
      await expect(body).toContainText('Self 0 · Manager 0 of 6');
      await expect(body).toContainText('14 May 2027');
      await expect(body).toContainText('4 Jun 2027');
      await expect(
        page.locator('[data-testid="cycle-status"][data-status="calibration"]:visible'),
      ).toHaveCount(1);
      await expect(
        page.locator('[data-testid="cycle-status"][data-status="open"]:visible'),
      ).toHaveCount(1);
      await expect(visibleRow(page, 'cycle-row', ids.cycles.annual)).toContainText(
        CYCLE_NAMES.annual,
      );
    },
  },
  {
    name: 'cycle-record',
    state: PERF_HR_STATE,
    path: (ids) => `/staff/performance/cycles/${ids.cycles.annual}`,
    check: async ({ page, ids }) => {
      await expect(page.getByTestId('cycle-record')).toHaveAttribute('data-status', 'calibration');
      await expect(heading(page, CYCLE_NAMES.annual)).toBeVisible();
      await expect(page.getByText('1 Apr 2026 to 31 Mar 2027')).toBeVisible();
      await expect(page.getByTestId('cycle-stage')).toHaveText('Now: Calibration');
      await expect(page.getByTestId('open-calibration')).toHaveText('Open calibration');
      await expect(page.getByTestId('release-cycle')).toHaveText('Release results');
      await expect(page.getByTestId('open-cycle')).toHaveCount(0);
      await expect(page.getByTestId('start-calibration')).toHaveCount(0);
      await expect(page.getByTestId('cycle-facts')).toContainText('30 Sep 2026');
      for (const id of ['tab-progress', 'tab-population', 'tab-templates', 'tab-dates']) {
        await expect(page.getByTestId(id)).toBeVisible();
      }

      // Progress: all six reviews written and submitted, nothing released yet; the director is left out.
      await expect(page.getByTestId('tile-people')).toContainText('6');
      await expect(page.getByTestId('tile-people')).toContainText('1 person excluded');
      await expect(page.getByTestId('tile-self')).toContainText('of 6');
      await expect(page.getByTestId('tile-manager')).toContainText('of 6');
      await expect(page.getByTestId('tile-released')).toContainText('0');
      await expect(page.getByTestId('tile-acknowledged')).toContainText('0');
      await expect(page.getByTestId('tile-no-manager')).toContainText('0');
      const stages = page.getByTestId('stage-timeline');
      await expect(stages).toContainText('Cut-off date: the people and their managers are fixed');
      await expect(stages).toContainText('Goals lock');
      await expect(stages).toContainText('The dates say this is the current stage.');

      // Population: nobody joined or left since the cut-off; the director is excluded.
      await page.getByTestId('tab-population').click();
      await expect(page.getByTestId('members-tab')).toBeVisible();
      await expect(page.getByTestId('drift-none')).toHaveText(
        'Nobody has joined or left since the cut-off date.',
      );
      await expect(page.locator('[data-testid="members-row"]:visible')).toHaveCount(7);
      await expect(visibleRow(page, 'members-row', ids.reviews.annual.director)).toContainText(
        'Excluded',
      );
      await expect(visibleRow(page, 'members-row', ids.reviews.annual.asha)).toContainText(
        'In the cycle',
      );

      // Templates: the starter template, frozen now that the cycle is open.
      await page.getByTestId('tab-templates').click();
      await expect(page.getByTestId('templates-tab')).toContainText(
        'The templates are fixed now that the cycle is open.',
      );
      await expect(page.getByTestId('template-card')).toHaveCount(1);
      await expect(page.getByTestId('template-card')).toHaveAttribute('data-name', 'Everyone');

      // Dates: the fixed ones cannot move any more.
      await page.getByTestId('tab-dates').click();
      await expect(page.getByTestId('dates-tab')).toContainText(
        'The population and the cut-off date are fixed',
      );
    },
  },
  {
    name: 'feedback',
    state: PERF_BALA_STATE,
    path: () => '/staff/performance/feedback',
    check: async ({ page, ids }) => {
      await expect(heading(page, 'My feedback')).toBeVisible();
      await expect(page.getByText('Praise and suggestions between colleagues.')).toBeVisible();
      await expect(page.getByTestId('feedback-give')).toHaveText('Give feedback');
      await expect(page.getByTestId('feedback-privacy-text')).toContainText(
        'Nobody in HR can read it.',
      );
      // Received: Asha's praise, with her name as a link to her record.
      await expect(page.getByRole('tab', { name: /^Received/ })).toHaveAttribute(
        'aria-selected',
        'true',
      );
      const received = page.getByTestId('feedback-tab-received').getByTestId('feedback-item');
      await expect(received).toHaveCount(1);
      await expect(received).toContainText(STORY.praise);
      await expect(received).toContainText('Praise');
      await expect(received.getByRole('link', { name: PEOPLE.asha })).toHaveAttribute(
        'href',
        `/staff/performance/people/${ids.persons.asha}`,
      );
      // Given: his own words to Asha, kept between the two of them.
      await page.getByRole('tab', { name: /^Given/ }).click();
      const given = page.getByTestId('feedback-tab-given').getByTestId('feedback-item');
      await expect(given).toHaveCount(1);
      await expect(given).toContainText(STORY.kindWords);
      await expect(given.getByTestId('feedback-item-shared')).toContainText(
        `Only ${PEOPLE.asha} and you can read this`,
      );
    },
  },
  {
    name: 'one-on-ones',
    state: PERF_LEAD_STATE,
    path: () => '/staff/performance/one-on-ones',
    check: async ({ page }) => {
      await expect(heading(page, '1:1 notes')).toBeVisible();
      await expect(page.getByTestId('one-on-ones-new')).toHaveText('New 1:1');
      await expect(page.getByTestId('meeting-card')).toHaveCount(1);
      await expect(page.getByTestId('meeting-topic')).toHaveText(STORY.meetingTopic);
      await expect(page.getByTestId('meeting-people')).toContainText(PEOPLE.lead);
      await expect(page.getByTestId('meeting-people')).toContainText('(manager)');
      await expect(page.getByTestId('meeting-people')).toContainText(PEOPLE.asha);
      await expect(page.getByText('Held on 28 Apr 2027')).toBeVisible();
      // The shared note and her own private one; Asha's private note is not hers to read.
      await expect(page.getByTestId('meeting-note')).toHaveCount(2);
      const shared = page.locator('[data-testid="meeting-note"][data-kind="shared"]');
      await expect(shared).toContainText(STORY.sharedNote);
      await expect(shared).toContainText('Shared with both of you');
      const own = page.locator('[data-testid="meeting-note"][data-kind="private"]');
      await expect(own).toContainText(STORY.privateNote);
      await expect(own).toContainText('Only you can read this');
      await expect(page.getByText(STORY.ownNote)).toHaveCount(0);
    },
  },
];

test.describe.configure({ mode: 'parallel' });

for (const theme of ['light', 'dark'] as const) {
  for (const screen of screens) {
    test.describe(`${screen.name} (${theme})`, () => {
      test.use({ storageState: screen.state });
      test('has the right words, no accessibility violations, no raw key and no sideways scroll', async ({
        page,
      }, info) => {
        const phone = info.project.name.endsWith('phone');
        test.setTimeout(120_000);
        const ids = readIds();
        await setTheme(page, theme);
        await page.goto(screen.path(ids));
        await screen.check({ page, ids, phone });
        await settle(page);
        // The dev server's own issue badge is not part of the product.
        await page.addStyleTag({ content: 'nextjs-portal { display: none !important; }' });
        const name = `${screen.name} ${theme} ${info.project.name}`;
        await expectNoAxeViolations(page, name);
        await expectNoRawKeys(page, name);
        if (phone) await expectNoSidewaysScroll(page, name);
        // Feedback, notes and history carry the day they were written, on the database's own clock.
        await expectScreen(page, `${screen.name}-${theme}.png`, { fixedText: DATE_TEXT });
      });
    });
  }
}

/*
 * Dialogs and sheets that open on a screen, read only: they open, say what they promise, and close
 * again with Escape. Nothing is saved.
 */
test.describe('the new goal sheet', () => {
  test.use({ storageState: PERF_ASHA_STATE });
  test('opens with its fields and the weight left, explains what is missing and closes with Escape', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.goto('/staff/performance/goals');
    await expect(page.getByTestId('new-goal')).toBeVisible();
    await page.getByTestId('new-goal').click();
    const sheet = page.getByRole('dialog');
    await expect(sheet).toBeVisible();
    await expect(
      sheet.getByText('A goal has a measure, a weight and a due date. Check in on it as you go.'),
    ).toBeVisible();
    const form = sheet.getByTestId('goal-form');
    await expect(form).toBeVisible();
    await expect(form.getByTestId('goal-start-input')).toHaveValue('0');
    await expect(form.getByTestId('goal-target-input')).toHaveValue('');
    await expect(form.getByTestId('goal-parent-input')).toBeVisible();
    await expect(form.getByTestId('goal-due-input')).toBeVisible();
    await expect(
      form.getByText('A whole number from 1 to 100. You have 10 weight left among your goals.'),
    ).toBeVisible();
    await expect(form.getByTestId('goal-save')).toHaveText('Add goal');
    await expect(form.getByTestId('goal-cancel')).toHaveText('Cancel');
    // Saved empty, the form says what is missing in the server's own words and sends nothing.
    await form.getByTestId('goal-save').click();
    await expect(form.getByText('Name the goal in 3 to 200 characters.')).toBeVisible();
    await expect(form.getByText('The weight is a whole number from 1 to 100.')).toBeVisible();
    await expect(form.getByText('The due date must be a real date.')).toBeVisible();
    await expect(
      form.getByText('Type a whole number. For an amount, type rupees such as 250000 or 1200.50.'),
    ).toBeVisible();
    // A dialog ignores Escape for a few milliseconds after it mounts: the key is pressed again until it is gone.
    await expect(async () => {
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 1000 });
    }).toPass();
    await expect(page.getByTestId('goal-row')).toHaveCount(2);
  });
});

test.describe('the calibration history and the rating dialog', () => {
  test.use({ storageState: PERF_HR_STATE });
  test('show who changed a rating and why, and ask for a reason before changing one', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const ids = readIds();
    await page.goto('/staff/performance/calibration');
    const asha = visibleRow(page, 'calibration-rows-row', ids.reviews.annual.asha);
    await expect(asha).toBeVisible();
    await asha.getByTestId('rating-history').click();
    const history = page.getByTestId('history-sheet');
    await expect(history).toBeVisible();
    await expect(history).toContainText('Exceeds to Meets');
    await expect(history).toContainText(STORY.calibrationReason);
    await expect(history).toContainText(PEOPLE.hr);
    await expect(async () => {
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 1000 });
    }).toPass();

    const bala = visibleRow(page, 'calibration-rows-row', ids.reviews.annual.bala);
    await bala.getByTestId('change-rating').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText(`Change the rating of ${PEOPLE.bala}`);
    await expect(dialog).toContainText(
      'This is recorded with your name and the reason. The person sees only the final rating after release.',
    );
    // Without a reason of five characters the button stays off.
    await expect(page.getByTestId('adjust-dialog-confirm')).toBeDisabled();
    await expect(async () => {
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 1000 });
    }).toPass();
  });
});
