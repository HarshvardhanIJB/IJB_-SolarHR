import { expect, test, type Page } from '@playwright/test';
import { hydrated } from '../auth/fixtures';
import { MANAGER_STATE } from './env';
import { closeAllHomeDbs, createMoreWork } from './support';
import { skipToContent } from '../shared/skip-link';

/*
 * The inbox with the keyboard alone: move between requests (arrow keys, J and K), open one with
 * Enter, approve it with a comment, open the next, send it back with a comment. Only key presses are
 * used from the moment the page has loaded. The setup's work for the manager was decided by the story,
 * so this test makes two more leave requests from the same employee first.
 */

test.use({
  storageState: MANAGER_STATE,
  viewport: { width: 1440, height: 900 },
  reducedMotion: 'reduce',
});

test.beforeAll(async () => {
  await createMoreWork();
});
test.afterAll(async () => {
  await closeAllHomeDbs();
});

const focused = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    return {
      testId: el?.getAttribute('data-testid') ?? null,
      row: el?.hasAttribute('data-row-open') ?? false,
      text: (el?.innerText ?? '').slice(0, 80),
    };
  });

/** Presses Tab until the wanted element has focus (at most `max` presses). */
async function tabTo(
  page: Page,
  wanted: (state: Awaited<ReturnType<typeof focused>>) => boolean,
  max = 30,
) {
  for (let i = 0; i < max; i++) {
    if (wanted(await focused(page))) return;
    await page.keyboard.press('Tab');
  }
  throw new Error(`The element did not take focus within ${max} presses of Tab`);
}

test('moves, opens, approves with a comment and sends back, with the keyboard alone', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.goto('/staff/approvals');
  await hydrated(page);
  const rows = page.getByTestId('inbox-row');
  await expect(rows).toHaveCount(2);

  // The skip link is the first stop: it moves past the navigation to the page itself.
  await skipToContent(page);
  await tabTo(page, (f) => f.row);
  const first = (await focused(page)).text;
  await page.keyboard.press('ArrowDown');
  const second = (await focused(page)).text;
  expect(second).not.toBe(first);
  await page.keyboard.press('k');
  expect((await focused(page)).text).toBe(first);
  await page.keyboard.press('j');
  expect((await focused(page)).text).toBe(second);
  await page.keyboard.press('ArrowUp');
  expect((await focused(page)).text).toBe(first);

  // Open the first and approve it with a comment.
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('request-detail')).toBeVisible();
  await tabTo(page, (f) => f.testId === 'decision-comment');
  await page.keyboard.type('Approved from the keyboard.');
  await page.keyboard.press('Tab');
  expect((await focused(page)).testId).toBe('decision-approve');
  await page.keyboard.press('Enter');
  await expect(rows).toHaveCount(1);

  // Focus is on the next request, not back at the top of the page: send it back with a comment.
  await expect.poll(async () => (await focused(page)).row).toBe(true);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('request-detail')).toBeVisible();
  await tabTo(page, (f) => f.testId === 'decision-send-back');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('decision-comment')).toBeFocused();
  await expect(page.getByTestId('decision-confirm')).toBeDisabled();
  await page.keyboard.type('Please say which days are covered.');
  await tabTo(page, (f) => f.testId === 'decision-confirm', 4);
  await page.keyboard.press('Enter');
  await expect(rows).toHaveCount(0);
  await expect(page.getByText('Nothing is waiting for you')).toBeVisible();
});
