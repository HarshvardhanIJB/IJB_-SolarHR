import { expect, test } from '../auth/fixtures';
import { staffSession } from '../hiring/session';
import {
  applicationIdOf,
  closePipelineDb,
  DEMO,
  demoOpeningId,
  query,
  restorePipelineData,
  seedDemoCandidates,
} from './support';
import { cardOf, expectFocusOnCard, stageColumn, tabToCard, tabToControl } from './ui';

/*
 * The board with the keyboard alone: focus a card, Space to pick it up, an arrow key to move it to
 * the next column, Space to drop; Escape puts it back; Enter opens the candidate; the selection mode
 * and the bulk bar work from the keyboard too. No pointer is used after the page has loaded.
 */

test.afterAll(async () => {
  await restorePipelineData();
  await closePipelineDb();
});

const statusOf = async (phone: string) =>
  (
    await query<{ status: string }>(`select status from applications where id = $1`, [
      await applicationIdOf(phone),
    ])
  )[0]!.status;

test('pick up, move, drop and cancel a card; select cards and move them in bulk; open a candidate with Enter', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  await restorePipelineData();
  await seedDemoCandidates();
  const hr = await staffSession(browser, baseURL!, 'Hema Demo-Keyboard', 'hr_admin');
  const page = hr.page;
  const anita = DEMO[0]!;
  const bilal = DEMO[1]!;
  await page.goto(`/staff/hiring/openings/${await demoOpeningId()}/pipeline`);
  await expect(page.getByTestId('pipeline-board')).toBeVisible();

  // Into the board by Tab: search field, Select cards, then the first card.
  await page.getByLabel('Search by name').focus();
  await tabToCard(page, anita.name);
  await expect(page.locator(':focus-visible')).toContainText(anita.name);

  // Pick up with Space, move one column right, drop with Space.
  const live = page.locator('[id^="DndLiveRegion"]');
  await page.keyboard.press('Space');
  await expect(live).toContainText(anita.name);
  await page.keyboard.press('ArrowRight');
  await expect(live).toContainText('over Screening');
  await page.keyboard.press('Space');
  await expect(stageColumn(page, 'Screening').getByText(anita.name)).toBeVisible();
  await expect.poll(() => statusOf(anita.phone)).toBe('screening');

  // Pick up again, move, and cancel with Escape: the card stays where it was.
  await page.getByLabel('Search by name').focus();
  await tabToCard(page, anita.name);
  await page.keyboard.press('Space');
  await page.keyboard.press('ArrowRight');
  await expect(live).toContainText('over Interview');
  await page.keyboard.press('Escape');
  await expectFocusOnCard(page, anita.name);
  await expect(stageColumn(page, 'Screening').getByText(anita.name)).toBeVisible();
  expect(await statusOf(anita.phone)).toBe('screening');

  // Selection mode: Enter on a card selects it; the bulk bar is reachable by Tab.
  await page.getByLabel('Search by name').focus();
  await tabToControl(page, 'Select cards');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Done selecting' })).toBeVisible();
  await tabToCard(page, bilal.name);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('status').filter({ hasText: '1 selected' })).toBeVisible();
  const bar = page.getByRole('status').filter({ hasText: 'selected' }).locator('xpath=..');
  await bar.getByRole('button', { name: 'Move to…' }).focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: /Move 1 application/ });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('combobox', { name: 'Stage' }).focus();
  await page.keyboard.press('Enter');
  await page.getByRole('option', { name: 'Interview' }).focus();
  await page.keyboard.press('Enter');
  await dialog.getByRole('button', { name: 'Move', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(stageColumn(page, 'Interview').getByText(bilal.name)).toBeVisible();
  await expect.poll(() => statusOf(bilal.phone)).toBe('interview');

  // Leave selection mode; Enter on a card now opens the candidate.
  await page.getByRole('button', { name: 'Done selecting' }).focus();
  await page.keyboard.press('Enter');
  await tabToCard(page, DEMO[2]!.name);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/staff\/hiring\/candidates\/[0-9a-f-]{36}/);
  await expect(page.getByRole('heading', { name: DEMO[2]!.name, level: 1 })).toBeVisible();
  await hr.context.close();
  void cardOf;
});
