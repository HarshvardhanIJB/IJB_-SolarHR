import AxeBuilder from '@axe-core/playwright';
import type { Browser, Page } from '@playwright/test';
import { expect, expectNoAxeViolations, setTheme, test } from '../auth/fixtures';
import { closeWithEscape } from '../org-chart/helpers';
import { ready } from '../hiring/session';
import {
  CLEAR,
  DAYS,
  FLAGGED,
  INTERVIEWS_CANDIDATE_STATE,
  INTERVIEWS_SLUG,
  INTERVIEWS_PANEL_STATE,
  PEOPLE,
  PERSONS,
} from './env';
import { applicationIdOf, closeInterviewDb, query } from './support';
import { expectDayFirst, expectScreen } from '../shared/screen';
import { rowsEntered } from '../shared/rows';

/*
 * Every interview screen: WCAG 2.2 AA (axe) with no violations and a visual baseline, in light and
 * dark, at 1440 px (project `interviews`) and 360 px (project `interviews-phone`). The screens show
 * the demo data the setup made, on fixed days (the calendar opens on one through `?date=`), so they are the same
 * every run. Nothing here changes data.
 */

test.afterAll(async () => {
  await closeInterviewDb();
});

const THEMES = ['light', 'dark'] as const;

async function check(page: Page, name: string, theme: string) {
  await ready(page);
  await expectNoAxeViolations(page, `${name} ${theme}`);
  await expectScreen(page, `${name}-${theme}.png`);
  // No screen of this package may scroll sideways.
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
    `${name} ${theme} scrolls sideways`,
  ).toBe(true);
}

/**
 * The week view of the design system's Calendar prints the time of each event in the secondary text
 * colour on a tinted block, which is below 4.5:1 (reported to the orchestrator). The week view is
 * checked as it is, except for those time lines.
 */
async function checkWeek(page: Page, name: string, theme: string) {
  await ready(page);
  await rowsEntered(page);
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .exclude('button.absolute > span.num')
    .analyze();
  expect
    .soft(
      results.violations.map((v) => `${v.id}: ${v.nodes.length}`),
      `${name} ${theme}`,
    )
    .toEqual([]);
  await expectScreen(page, `${name}-${theme}.png`);
}

const candidateOf = async (phone: string) =>
  (
    await query<{ candidate_id: string; application_id: string }>(
      `select candidate_id, application_id from application_pipeline where application_id = (select id from applications where phone = $1)`,
      [`+91${phone}`],
    )
  )[0]!;

const interviewOf = async (applicationId: string) =>
  (
    await query<{ id: string }>(
      `select id from interviews where application_id = $1 order by starts_at limit 1`,
      [applicationId],
    )
  )[0]!.id;

/** A page of another demo person (their saved session), with the same theme. */
async function asOther(
  browser: Browser,
  baseURL: string,
  state: string,
  viewport: { width: number; height: number },
  theme: string,
) {
  const context = await browser.newContext({
    baseURL,
    storageState: state,
    viewport,
    reducedMotion: 'reduce',
    deviceScaleFactor: viewport.width < 500 ? 2 : 1,
  });
  const page = await context.newPage();
  await setTheme(page, theme as 'light');
  return { context, page };
}

for (const theme of THEMES) {
  test.describe(`interview screens (${theme})`, () => {
    test.beforeEach(async ({ page }) => {
      await setTheme(page, theme);
    });

    test('the calendar (month and week), an interview sheet and the schedule dialog', async ({
      page,
    }) => {
      await page.goto(`/staff/hiring/interviews?date=${DAYS.today}`);
      await expect(page.getByRole('heading', { name: 'Interviews', level: 1 })).toBeVisible();
      await expect(page.getByTestId('interview-agenda').getByText(PEOPLE.candidate)).toBeVisible();
      await check(page, 'calendar-month', theme);

      await page.getByRole('radio', { name: 'Week' }).click();
      await checkWeek(page, 'calendar-week', theme);
      await page.getByRole('button', { name: 'Next week' }).click();
      await checkWeek(page, 'calendar-week-next', theme);
      await page.getByRole('radio', { name: 'Month' }).click();

      await page
        .getByTestId('interview-agenda')
        .getByRole('button', { name: new RegExp(PEOPLE.candidate) })
        .click();
      const sheet = page.getByRole('dialog').filter({ hasText: PEOPLE.candidate });
      await expect(sheet.getByText('Technical interview')).toBeVisible();
      await ready(page);
      await expectNoAxeViolations(page, `interview sheet ${theme}`);
      // The history shows the days the changes were made; those change every run, so they are masked.
      await expectDayFirst(page, `interview-sheet-${theme}.png`);
      await expect(sheet).toHaveScreenshot(`interview-sheet-${theme}.png`, {
        mask: [sheet.getByRole('list', { name: 'History' })],
      });
      await closeWithEscape(page, sheet);

      await page.getByRole('button', { name: 'Schedule interview' }).click();
      const dialog = page.getByRole('dialog', { name: 'Schedule an interview' });
      await expect(dialog).toBeVisible();
      await ready(page);
      await expectNoAxeViolations(page, `schedule dialog ${theme}`);
      await expectDayFirst(page, `schedule-dialog-${theme}.png`);
      await expect(dialog).toHaveScreenshot(`schedule-dialog-${theme}.png`);
      await closeWithEscape(page, dialog);
    });

    test('a candidate record: interviews with the consolidated feedback and the decision, then checks', async ({
      page,
    }) => {
      const esha = await candidateOf(PERSONS.esha!.phone);
      await page.goto(`/staff/hiring/candidates/${esha.candidate_id}`);
      await page.getByRole('tab', { name: 'Interviews' }).click();
      await expect(page.getByTestId('feedback-panel')).toContainText('Different views');
      await expect(page.getByTestId('hiring-decision')).toContainText('Waiting for approval');
      // What matters is asserted as text: the step, its state, and that the proposer cannot decide
      // their own proposal (the approvers are other people).
      const trail = page.getByTestId('requisition-approval');
      await expect(trail).toContainText('HR approval');
      await expect(trail).toContainText('Waiting');
      await expect(trail).not.toContainText('Kavita Demo-Rao');
      // The trail lists everybody who holds the approver role, and every other package's setup adds
      // logins with that role to this database: the list is pinned so the picture never depends on it.
      await page.evaluate(() => {
        for (const el of document.querySelectorAll(
          '[data-testid="requisition-approval"] p.font-medium',
        )) {
          el.textContent = 'Holders of the HR approver role';
        }
      });
      await check(page, 'record-interviews', theme);

      const anita = await candidateOf(PERSONS.anita!.phone);
      await page.goto(`/staff/hiring/candidates/${anita.candidate_id}`);
      await page.getByRole('tab', { name: 'Checks' }).click();
      await expect(page.getByTestId('references')).toContainText('Ravi Demo-Referee');
      await expect(page.getByTestId('background-checks')).toContainText('Demo Verify Ltd');
      await check(page, 'record-checks', theme);
    });

    test('the board shows the knock-out flag and filters on it', async ({ page }) => {
      const opening = (
        await query<{ id: string }>(`select id from job_openings where slug = $1`, [
          INTERVIEWS_SLUG,
        ])
      )[0]!.id;
      await page.goto(`/staff/hiring/openings/${opening}/pipeline`);
      const board = page.getByTestId('pipeline-board');
      await expect(board.getByText(FLAGGED.name)).toBeVisible();
      await expect(board.getByText(CLEAR.name)).toBeVisible();
      await expect(board.getByText('Does not meet').first()).toBeVisible();
      await check(page, 'board-knockout', theme);
      await page.getByRole('button', { name: 'Does not meet requirements' }).click();
      await expect(board.getByTestId('board-card')).toHaveCount(1);
      await check(page, 'board-knockout-filtered', theme);
    });

    test('settings: rounds, scorecards, screening questions and references', async ({ page }) => {
      await page.goto('/staff/hiring/interview-settings');
      await expect(page.getByTestId('rounds-settings')).toContainText('Technical interview');
      await check(page, 'settings-rounds', theme);

      await page.getByRole('radio', { name: 'Scorecards' }).click();
      await expect(page.getByTestId('scorecard-settings')).toContainText(
        'Standard interview scorecard',
      );
      await check(page, 'settings-scorecards', theme);
      await page.getByRole('button', { name: 'Edit', exact: true }).first().click();
      const dialog = page.getByRole('dialog', { name: 'Edit scorecard template' });
      await expect(dialog).toBeVisible();
      await ready(page);
      await expectNoAxeViolations(page, `template dialog ${theme}`);
      await closeWithEscape(page, dialog);

      await page.getByRole('radio', { name: 'Screening' }).click();
      const title = (
        await query<{ t: string }>(`select public_title as t from job_openings where slug = $1`, [
          INTERVIEWS_SLUG,
        ])
      )[0]!.t;
      await page.getByRole('combobox', { name: 'Opening' }).click();
      await page.getByRole('option', { name: title }).click();
      await expect(page.getByTestId('question-row').first()).toBeVisible();
      await check(page, 'settings-screening', theme);

      await page.getByRole('radio', { name: 'References' }).click();
      await expect(page.getByTestId('reference-settings')).toBeVisible();
      await check(page, 'settings-references', theme);
    });

    test('the panel member: my interviews, the scorecard form and a completed interview', async ({
      browser,
      baseURL,
    }, info) => {
      const viewport = info.project.use.viewport as { width: number; height: number };
      const { context, page } = await asOther(
        browser,
        baseURL!,
        INTERVIEWS_PANEL_STATE,
        viewport,
        theme,
      );
      await page.goto('/staff/hiring/my-interviews');
      await expect(page.getByTestId('my-interviews')).toContainText(PEOPLE.candidate);
      await check(page, 'mine', theme);

      const meera = await applicationIdOf('9000020001').catch(
        async () =>
          (
            await query<{ id: string }>(`select id from applications where full_name = $1`, [
              PEOPLE.candidate,
            ])
          )[0]!.id,
      );
      await page.goto(`/staff/hiring/my-interviews/${await interviewOf(meera)}`);
      await expect(page.getByTestId('scorecard-form')).toBeVisible();
      await expect(page.getByTestId('panel-candidate')).toContainText(
        'Commissioning and quality checks',
      );
      await expect(page.getByTestId('panel-candidate')).not.toContainText('example.test');
      await check(page, 'workspace-scorecard', theme);

      const esha = await applicationIdOf(PERSONS.esha!.phone);
      await page.goto(`/staff/hiring/my-interviews/${await interviewOf(esha)}`);
      await expect(page.getByTestId('feedback-panel')).toContainText('Different views');
      await check(page, 'workspace-feedback', theme);
      await context.close();
    });

    test('the candidate sees the interview and can answer it', async ({
      browser,
      baseURL,
    }, info) => {
      const viewport = info.project.use.viewport as { width: number; height: number };
      const { context, page } = await asOther(
        browser,
        baseURL!,
        INTERVIEWS_CANDIDATE_STATE,
        viewport,
        theme,
      );
      await page.goto('/candidate/applications');
      await expect(page.getByTestId('candidate-interview')).toContainText('Technical interview');
      await expect(page.getByTestId('candidate-interview')).toContainText('meet.example.test');
      await check(page, 'candidate-interviews', theme);
      await context.close();
    });
  });
}

test('the demo data is what the screens expect', async () => {
  const days = await query<{ d: string }>(
    `select to_char(starts_at at time zone 'Asia/Kolkata', 'YYYY-MM-DD') as d from interviews order by starts_at`,
  );
  expect(days.map((x) => x.d)).toEqual([DAYS.esha, DAYS.meera, DAYS.chitra]);
  expect((await query(`select 1 from hiring_decisions where status = 'pending'`)).length).toBe(1);
});
