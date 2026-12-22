import { randomBytes } from 'node:crypto';
import type { Browser, Locator, Page } from '@playwright/test';
import { expect, hydrated, test } from '../auth/fixtures';
import { closeOrgDb } from '../org/db';
import { JNG_HR_STATE, JNG_IT_STATE, JOINERS, jngCandidateState } from './env';
import { closeJoiningDb, query, readEnv } from './support';
import { skipToContent } from '../shared/skip-link';

/*
 * Keyboard only: no mouse. The owner of a task finishes it with a note, HR opens the actions menu and sets
 * the first day, and the joiner reads and signs a policy; every control is reached with Tab, Enter, Space
 * and the arrow keys, and a dialog gives the focus back where it came from.
 */

const KEY = JOINERS.keyboard!;

async function open(browser: Browser, baseURL: string, storageState: string) {
  const [a, b, c] = randomBytes(3);
  const context = await browser.newContext({
    baseURL,
    storageState,
    viewport: { width: 1440, height: 900 },
    reducedMotion: 'reduce',
    extraHTTPHeaders: { 'x-forwarded-for': `10.${a}.${b}.${(c! % 250) + 1}` },
  });
  const page = await context.newPage();
  const goto = page.goto.bind(page);
  page.goto = async (url, options) => {
    const response = await goto(url, options);
    await hydrated(page);
    return response;
  };
  return { context, page: page as Page };
}

/** Presses Tab until the target has the focus: proves it is in the tab order and says how far it is. */
async function tabTo(page: Page, target: Locator, max = 120): Promise<number> {
  if (await target.evaluate((el) => el === document.activeElement).catch(() => false)) return 0;
  for (let i = 1; i <= max; i++) {
    // Let the page settle (two frames) so a focus move that is still under way lands first.
    await page.evaluate(
      () =>
        new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        ),
    );
    await page.keyboard.press('Tab');
    if (await target.evaluate((el) => el === document.activeElement).catch(() => false)) return i;
  }
  throw new Error('The control cannot be reached with the keyboard');
}

test.afterAll(async () => {
  await closeJoiningDb();
  await closeOrgDb();
});

test('the owner of a task finishes it with the keyboard', async ({ browser, baseURL }) => {
  const env = readEnv();
  const { context, page } = await open(browser, baseURL!, JNG_IT_STATE);
  await page.goto('/staff/joining/tasks');
  const row = page
    .getByTestId('my-task')
    .filter({ hasText: KEY.name })
    .filter({ hasText: 'Issue a laptop' });
  const button = row.getByTestId('task-done');
  await expect(button).toBeVisible();
  await skipToContent(page);
  await tabTo(page, button);
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  // Tab to the note, type, then Tab to the confirm button and press Enter.
  await tabTo(page, dialog.getByLabel('Note'), 4);
  await page.keyboard.type('Laptop is ready.');
  await tabTo(page, dialog.getByRole('button', { name: 'Mark done' }), 6);
  await page.keyboard.press('Enter');
  await expect(row).toBeHidden();
  await expect(dialog).toBeHidden();
  const [task] = await query<{ status: string; note: string }>(
    `select status, note from joining_tasks where joining_id = $1 and key = 'laptop'`,
    [env.joinings.keyboard],
  );
  expect(task).toEqual({ status: 'done', note: 'Laptop is ready.' });
  await context.close();
});

test('HR reaches the actions menu and its dialogs with the keyboard', async ({
  browser,
  baseURL,
}) => {
  const env = readEnv();
  const { context, page } = await open(browser, baseURL!, JNG_HR_STATE);
  await page.goto(`/staff/joining/${env.joinings.keyboard}`);
  await skipToContent(page);
  await tabTo(page, page.getByTestId('record-actions'));
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menu')).toBeVisible();
  // The first item has the focus; the arrow keys move through the items and Enter chooses one.
  const items = page.getByRole('menuitem');
  await expect(items.first()).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(items.nth(1)).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(items.first()).toBeFocused();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('heading', { name: 'First day: place and time' })).toBeVisible();
  await expect(dialog.locator(':focus')).toHaveCount(1);
  // Tab stays inside the dialog and reaches its buttons.
  await tabTo(page, dialog.getByRole('button', { name: 'Cancel' }), 8);
  await page.keyboard.press('Enter');
  await expect(dialog).toBeHidden();
  await context.close();
});

test('the joiner reads and signs a policy with the keyboard', async ({ browser, baseURL }) => {
  const env = readEnv();
  const { context, page } = await open(browser, baseURL!, jngCandidateState('keyboard'));
  await page.goto('/candidate/welcome');
  const row = page.locator('[data-testid="policy-row"][data-key="code_of_conduct"]');
  await tabTo(page, row.getByTestId('open-policy'));
  await page.keyboard.press('Enter');
  await expect(row.getByTestId('sign-policy')).toBeEnabled();
  await tabTo(page, row.getByTestId('sign-policy'), 4);
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await tabTo(page, dialog.getByTestId('typed-name'), 6);
  await page.keyboard.type(KEY.name);
  await tabTo(page, dialog.getByRole('checkbox'), 4);
  await page.keyboard.press('Space');
  await tabTo(page, dialog.getByTestId('sign-submit'), 4);
  await page.keyboard.press('Enter');
  await expect(row).toHaveAttribute('data-status', 'signed');
  const [ack] = await query<{ status: string }>(
    `select a.status from joining_acknowledgements a join joining_policies p on p.id = a.policy_id where a.joining_id = $1 and p.key = 'code_of_conduct'`,
    [env.joinings.keyboard],
  );
  expect(ack!.status).toBe('signed');
  await context.close();
});
