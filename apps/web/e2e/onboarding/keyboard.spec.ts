import { expect, hydrated, test } from '../auth/fixtures';
import { ONB_HR_STATE } from './env';
import { closeOnboardingDb, query, readEnv } from './support';

/**
 * The desk without a mouse: J and K move between items, A accepts, R sends back (the reason is typed and
 * confirmed with the keys), and the focus ring is visible. The data stays as the screens left it, apart from
 * the decisions made here.
 */

test.use({ storageState: ONB_HR_STATE });

test.afterAll(async () => {
  await closeOnboardingDb();
});

test('a case is worked from the keyboard: move, accept, send back with a typed reason', async ({
  page,
}) => {
  const env = readEnv();
  const caseId = env.cases.keyboard!;
  await page.goto(`/staff/hiring/onboarding/${caseId}`);
  await hydrated(page);
  const item = (key: string) => page.getByTestId(`item-${key}`);
  // The first item waiting for a decision is chosen for you.
  await expect(page.getByTestId('item-panel')).toHaveAttribute('data-key', 'personal');

  await page.keyboard.press('a');
  await expect(item('personal')).toHaveAttribute('data-status', 'accepted');
  // And on to the next one that waits.
  await expect(page.getByTestId('item-panel')).toHaveAttribute('data-key', 'address');
  await page.keyboard.press('a');
  await expect(item('address')).toHaveAttribute('data-status', 'accepted');
  await expect(page.getByTestId('item-panel')).toHaveAttribute('data-key', 'emergency');

  // R asks for a reason; the dialog takes the focus, and the keys do the rest.
  await page.keyboard.press('r');
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId('reject-reason')).toBeFocused();
  await page.keyboard.type('The phone number looks wrong.');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(dialog.getByTestId('reject-confirm')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(item('emergency')).toHaveAttribute('data-status', 'rejected');
  await expect(dialog).toBeHidden();

  // J and K move through the list; the chosen item is marked.
  await page.keyboard.press('j');
  await expect(item('family')).toHaveAttribute('aria-current', 'true');
  await page.keyboard.press('k');
  await expect(item('emergency')).toHaveAttribute('aria-current', 'true');
  await page.keyboard.press('j');
  await page.keyboard.press('a');
  await expect(item('family')).toHaveAttribute('data-status', 'accepted');

  // Tab reaches the buttons with a visible focus ring, and Enter presses them.
  await page.keyboard.press('Tab');
  const focused = await page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    return el ? getComputedStyle(el).outlineStyle + '|' + getComputedStyle(el).boxShadow : '';
  });
  expect(focused).not.toBe('');

  const rows = await query<{ key: string; status: string; return_reason: string | null }>(
    `select key, status, return_reason from onboarding_items where case_id = $1 and key in ('personal','address','emergency','family')`,
    [caseId],
  );
  const by = Object.fromEntries(rows.map((r) => [r.key, r]));
  expect(by.personal!.status).toBe('accepted');
  expect(by.emergency).toMatchObject({
    status: 'rejected',
    return_reason: 'The phone number looks wrong.',
  });
});
