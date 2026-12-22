import { expect, hydrated, test } from '../auth/fixtures';
import { closeOrgDb, removeGrade } from './db';
import { skipToContent } from '../shared/skip-link';

test.afterAll(async () => {
  // The grade this test adds has no pay band: it goes, so the compensation seed of a later group runs.
  await removeGrade('L11');
  await closeOrgDb();
});

/** Keyboard only: command palette to Grades, add a grade, see it in the table. No mouse. */
test('keyboard: jump to grades with the palette and add a grade', async ({ page }) => {
  await page.goto('/staff/organisation');
  await hydrated(page);
  await page.keyboard.press('ControlOrMeta+k');
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.type('Grades');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/staff\/settings\/grades$/);
  await expect(page.getByRole('heading', { name: 'Grades' })).toBeVisible();

  await expect(page.getByRole('button', { name: 'New grade' })).toBeVisible();
  // Tab to "New grade" from the skip link (focus moves through the page; the button is reachable).
  await skipToContent(page);
  let reached = false;
  for (let i = 0; i < 80 && !reached; i += 1) {
    await page.keyboard.press('Tab');
    reached = await page.evaluate(
      () => document.activeElement?.textContent?.trim() === 'New grade',
    );
  }
  expect(reached).toBe(true);
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  // The sheet puts focus on its Close button by itself: that alone shows no key hint.
  await expect(dialog.getByRole('button', { name: 'Close', exact: true })).toBeFocused();
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  // Tab reaches the first field; coming back to Close with the keyboard shows the hint.
  await page.keyboard.press('Tab');
  await expect(dialog.getByLabel('Code')).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(page.getByRole('tooltip')).toContainText('Esc');
  await page.keyboard.press('Tab');
  await expect(dialog.getByLabel('Code')).toBeFocused();
  await page.keyboard.type('L11');
  await page.keyboard.press('Tab');
  await page.keyboard.type('L11');
  await page.keyboard.press('Tab');
  await page.keyboard.type('11');
  await page.keyboard.press('Enter');
  await expect(page.getByText('Saved', { exact: true }).first()).toBeVisible();
  await expect(page.getByRole('row', { name: /L11/ })).toBeVisible();

  // The sheet closes when the grade is saved.
  await expect(dialog).toHaveCount(0);
});
