import type { Page } from '@playwright/test';
import { expect, expectNoAxeViolations, setTheme, test } from '../auth/fixtures';
import { closeWithEscape } from '../org-chart/helpers';
import { ready } from '../hiring/session';
import { applicationIdOf, closePipelineDb, DEMO, demoOpeningId, query } from './support';
import { expectDayFirst, expectScreen } from '../shared/screen';

/*
 * Every pipeline screen: WCAG 2.2 AA (axe) with no violations and a visual baseline, in light and
 * dark, at 1440 px (project `pipeline`) and 360 px (project `pipeline-phone`). The screens show the
 * demo data the setup made, so they are the same every run. Nothing here changes data.
 */

test.afterAll(async () => {
  await closePipelineDb();
});

const THEMES = ['light', 'dark'] as const;

async function check(page: Page, name: string, theme: string) {
  await ready(page);
  await expectNoAxeViolations(page, `${name} ${theme}`);
  await expectScreen(page, `${name}-${theme}.png`);
}

const candidateOf = async (phone: string) =>
  (
    await query<{ candidate_id: string; application_id: string }>(
      `select candidate_id, application_id from application_pipeline where application_id = (select id from applications where phone = $1)`,
      [`+91${phone}`],
    )
  )[0]!;

for (const theme of THEMES) {
  test.describe(`pipeline screens (${theme})`, () => {
    test.beforeEach(async ({ page }) => {
      await setTheme(page, theme);
    });

    test('the board, a selection with its bulk bar, and the reject dialog', async ({ page }) => {
      await page.goto(`/staff/hiring/openings/${await demoOpeningId()}/pipeline`);
      const board = page.getByTestId('pipeline-board');
      await expect(board.getByText('Anita Demo-Rao')).toBeVisible();
      await expect(board.getByTestId('board-card')).toHaveCount(DEMO.length);
      await check(page, 'board', theme);

      await page.getByRole('button', { name: 'Select cards' }).click();
      await board.getByText('Bilal Demo-Khan').click();
      await board.getByText('Dev Demo-Patel').click();
      await expect(page.getByRole('status').filter({ hasText: '2 selected' })).toBeVisible();
      await check(page, 'board-bulk', theme);

      await page.getByRole('button', { name: 'Reject…' }).click();
      const dialog = page.getByRole('dialog', { name: /Reject 2 applications/ });
      await expect(dialog).toBeVisible();
      await ready(page);
      await expectNoAxeViolations(page, `reject dialog ${theme}`);
      await expectDayFirst(page, `reject-dialog-${theme}.png`);
      await expect(dialog).toHaveScreenshot(`reject-dialog-${theme}.png`);
      await closeWithEscape(page, dialog);
    });

    test('the candidates list', async ({ page }) => {
      await page.goto('/staff/hiring/candidates');
      await expect(page.getByText('Anita Demo-Rao').locator('visible=true').first()).toBeVisible();
      await check(page, 'candidates', theme);
    });

    test('a candidate record: overview, resume with suggestions, notes, message preview', async ({
      page,
    }) => {
      const anita = await candidateOf(DEMO[0]!.phone);
      await page.goto(`/staff/hiring/candidates/${anita.candidate_id}`);
      await expect(page.getByRole('heading', { name: 'Anita Demo-Rao', level: 1 })).toBeVisible();
      await check(page, 'candidate-overview', theme);

      await page.getByRole('tab', { name: 'Resume' }).click();
      await expect(page.getByTestId('extraction-fields')).toContainText(
        'Demo Institute of Technology',
      );
      await check(page, 'candidate-resume-suggestions', theme);

      const chitra = await candidateOf(DEMO[2]!.phone);
      await page.goto(`/staff/hiring/candidates/${chitra.candidate_id}`);
      await expect(page.getByRole('heading', { name: 'Chitra Demo-Nair', level: 1 })).toBeVisible();
      await page.getByRole('tab', { name: 'Notes' }).click();
      await expect(page.getByTestId('notes-list')).toContainText('Strong on commissioning');
      await check(page, 'candidate-notes', theme);

      await page.getByRole('button', { name: 'Message', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Send a message' });
      await dialog.getByRole('combobox', { name: 'Template' }).click();
      await page.getByRole('option', { name: /Application received/ }).click();
      await expect(dialog.getByTestId('message-preview')).toContainText('Dear Chitra,');
      await ready(page);
      await expectNoAxeViolations(page, `message dialog ${theme}`);
      await expectDayFirst(page, `message-dialog-${theme}.png`);
      await expect(dialog).toHaveScreenshot(`message-dialog-${theme}.png`);
      await closeWithEscape(page, dialog);
    });

    test('the talent pool, with a search applied', async ({ page }) => {
      await page.goto('/staff/hiring/talent-pool');
      await expect(page.getByText('Anita Demo-Rao').locator('visible=true').first()).toBeVisible();
      await check(page, 'talent-pool', theme);
      await page.getByLabel('Location').fill('Pune');
      await page
        .getByRole('search', { name: 'Search the talent pool' })
        .getByRole('button', { name: 'Search' })
        .click();
      await expect(page.getByText('Chitra Demo-Nair')).toHaveCount(0);
      await expect(page.getByText('Anita Demo-Rao').locator('visible=true').first()).toBeVisible();
      await check(page, 'talent-pool-filtered', theme);
    });

    test('the talent pool shows it is loading while a search is on its way', async ({ page }) => {
      await page.goto('/staff/hiring/talent-pool');
      const anita = page.getByText('Anita Demo-Rao').locator('visible=true').first();
      await expect(anita).toBeVisible();
      let answer!: () => void;
      const held = new Promise<void>((resolve) => (answer = resolve));
      await page.route(/pipeline\.pool\.search/, async (route) => {
        await held;
        await route.continue();
      });
      await page.getByLabel('Location').fill('Pune');
      await page
        .getByRole('search', { name: 'Search the talent pool' })
        .getByRole('button', { name: 'Search' })
        .click();
      // The rows of the search before are gone, and placeholders stand in for the new ones.
      await expect(page.getByText('Chitra Demo-Nair')).toHaveCount(0);
      await expect(page.locator('main .sh-skeleton').first()).toBeVisible();
      answer();
      await expect(anita).toBeVisible();
      await expect(page.locator('main .sh-skeleton')).toHaveCount(0);
    });

    test('settings: a list that could not be loaded says so and loads on a retry', async ({
      page,
    }) => {
      await page.goto('/staff/hiring/pipeline-settings');
      await expect(page.getByTestId('stage-set').first()).toBeVisible();
      for (const [tab, procedure, list, emptyText] of [
        ['Rejection reasons', 'reasons', 'reasons-list', 'No reasons yet'],
        ['Tags', 'tags', 'tags-list', 'No tags yet'],
      ] as const) {
        const requests = new RegExp(`pipeline\\.settings\\.${procedure}\\.list`);
        await page.route(requests, (route) => route.abort());
        await page.getByRole('tab', { name: tab }).click();
        const failed = page.getByRole('alert').filter({ hasText: 'This could not be loaded' });
        await expect(failed).toBeVisible();
        await expect(page.getByText(emptyText)).toHaveCount(0);
        await ready(page);
        await expectNoAxeViolations(page, `${tab} not loaded ${theme}`);

        await page.unroute(requests);
        await failed.getByRole('button', { name: 'Try again' }).click();
        await expect(page.getByTestId(list)).toBeVisible();
        await expect(failed).toHaveCount(0);
      }
    });

    test('settings: candidate status never offers defaults to save when the saved labels did not load', async ({
      page,
    }) => {
      await page.goto('/staff/hiring/pipeline-settings');
      await expect(page.getByTestId('stage-set').first()).toBeVisible();
      const requests = /pipeline\.settings\.statusMap\.get/;
      await page.route(requests, (route) => route.abort());
      await page.getByRole('tab', { name: 'Candidate status' }).click();
      const panel = page.getByRole('tabpanel');
      const failed = panel.getByRole('alert').filter({ hasText: 'This could not be loaded' });
      await expect(failed).toBeVisible();
      // No labels shown as if they were saved, and nothing to save.
      await expect(page.getByTestId('status-map')).toHaveCount(0);
      const save = panel.getByRole('button', { name: 'Save', exact: true });
      await expect(save).toBeDisabled();
      await ready(page);
      await expectNoAxeViolations(page, `candidate status not loaded ${theme}`);

      // The retry gets the organisation's labels: the server's real answer with one label that is not
      // the default, so the form is seen to show what was saved rather than its own defaults.
      await page.unroute(requests);
      await page.route(requests, async (route) => {
        const response = await route.fetch();
        const body = (await response.json()) as { result: { data: Record<string, string> } }[];
        const procedures = new URL(route.request().url()).pathname
          .replace(/^.*\/api\/trpc\//, '')
          .split(',');
        body[procedures.indexOf('pipeline.settings.statusMap.get')]!.result.data.on_hold =
          'inReview';
        await route.fulfill({ response, json: body });
      });
      await failed.getByRole('button', { name: 'Try again' }).click();
      await expect(page.getByTestId('status-map')).toBeVisible();
      await expect(failed).toHaveCount(0);
      await expect(panel.getByRole('combobox', { name: 'Show On hold as' })).toHaveText(
        'In review',
      );
      await expect(panel.getByRole('combobox', { name: 'Show New as' })).toHaveText('Received');
      await expect(save).toBeEnabled();
      await page.unroute(requests);
    });

    test('settings: stage sets, reasons, messages, candidate status, resume reading', async ({
      page,
    }) => {
      await page.goto('/staff/hiring/pipeline-settings');
      await expect(page.getByTestId('stage-set').first()).toBeVisible();
      await check(page, 'settings-stages', theme);
      await page.getByRole('button', { name: 'Edit', exact: true }).first().click();
      await expect(page.getByTestId('stage-row').first()).toBeVisible();
      await ready(page);
      await expectNoAxeViolations(page, `stage set sheet ${theme}`);
      await closeWithEscape(page, page.getByRole('dialog'));
      for (const [tab, shot, probe] of [
        ['Rejection reasons', 'settings-reasons', 'reasons-list'],
        ['Tags', 'settings-tags', 'tags-list'],
        ['Message templates', 'settings-messages', 'message-templates'],
        ['Candidate status', 'settings-status', 'status-map'],
      ] as const) {
        await page.getByRole('tab', { name: tab }).click();
        await expect(page.getByTestId(probe)).toBeVisible();
        await check(page, shot, theme);
      }
      await page.getByRole('tab', { name: 'Resume reading and retention' }).click();
      await expect(page.getByRole('switch', { name: 'Read resumes automatically' })).toBeVisible();
      await check(page, 'settings-extraction', theme);
    });
  });
}

test('the demo data is what the screens expect', async () => {
  expect(await applicationIdOf(DEMO[0]!.phone)).toMatch(/^[0-9a-f-]{36}$/);
});
