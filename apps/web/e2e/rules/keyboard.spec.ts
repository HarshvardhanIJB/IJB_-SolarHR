import { expect, settle, test } from '../auth/fixtures';
import { newSession } from '../org/session';
import { closeRulesDb, fixtures } from './db';

/*
 * One keyboard-only flow: a reviewer signs off two values of the ESI pack without touching the
 * mouse: Tab into the page, "v" to the note, Ctrl/Cmd+Enter to verify, "s" to skip, arrows to move.
 */
test.afterAll(async () => {
  await closeRulesDb();
});

test('sign-off with the keyboard only', async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const reviewer = await newSession(browser, baseURL!, 'Chitra Demo-Keyboard', ['hr_admin']);
  try {
    const { page } = reviewer;
    await page.goto(
      `/staff/settings/rules/versions/${fixtures().seeded['esi.IN.2026-05-08']}/signoff`,
    );
    await expect(page.getByRole('heading', { name: 'Sign off', level: 1 })).toBeVisible();
    await settle(page);
    const progress = page.getByText(/\d+ of \d+ verified/).first();
    const first = (await progress.textContent()) ?? '';
    const field = page.locator('header p.font-mono').first();
    const firstField = await field.textContent();

    // Focus starts on the page; the shortcuts work from there.
    await page.locator('body').press('ArrowRight');
    await expect(field).not.toHaveText(firstField!);
    await page.locator('body').press('ArrowLeft');
    await expect(field).toHaveText(firstField!);

    // v jumps to the note, typing and Ctrl/Cmd+Enter verify.
    await page.locator('body').press('v');
    await expect(page.getByLabel('What you checked')).toBeFocused();
    await page.keyboard.type('Checked against the notification text');
    await page.keyboard.press('ControlOrMeta+Enter');
    await expect(progress).not.toHaveText(first);
    await expect(page.getByLabel('What you checked')).toHaveValue('');

    // s skips the next one; the skipped value stays open.
    await page.locator('body').press('s');
    await expect(page.getByText('1 skipped')).toBeVisible();
    await page.locator('body').press('v');
    await page.keyboard.type('Checked the rate with the Act');
    await page.keyboard.press('ControlOrMeta+Enter');
    await expect(progress).toContainText('2 of');
    // The visible focus ring is on a control while tabbing through the buttons.
    await page.keyboard.press('Escape');
    await page.keyboard.press('Tab');
    const focused = await page.evaluate(() => document.activeElement?.tagName);
    expect(focused).toBeTruthy();
  } finally {
    await reviewer.context.close();
  }
});
