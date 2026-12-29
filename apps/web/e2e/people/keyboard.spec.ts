import { expect, test, type Page } from '../auth/fixtures';
import { EMPLOYEE_STATE, HR_STATE } from './env';
import { skipToContent } from '../shared/skip-link';

test.use({ storageState: HR_STATE });

/** Presses Tab until the focused element matches `test`, at most `max` times. */
async function tabTo(page: Page, matches: (label: string) => boolean, max = 60) {
  for (let i = 0; i < max; i += 1) {
    await page.keyboard.press('Tab');
    const label = await page.evaluate(() => {
      const el = document.activeElement;
      return `${el?.getAttribute('aria-label') ?? ''}|${el?.textContent?.trim() ?? ''}|${el?.getAttribute('role') ?? el?.tagName.toLowerCase() ?? ''}`;
    });
    if (matches(label)) return;
  }
  throw new Error('focus never reached the target');
}

/**
 * Keyboard only: find a person with the command palette, move to the Identifiers tab with the
 * arrow keys, reveal a masked value with a reason, and see it. No mouse after the first page load.
 */
test('keyboard: find a person with the palette and reveal a value with a reason', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto('/staff/people');
  await expect(page.getByRole('heading', { name: 'Directory' })).toBeVisible();

  await page.keyboard.press('ControlOrMeta+k');
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.type('Vikram');
  await expect(
    page.getByRole('group', { name: 'People' }).getByRole('option', { name: /Vikram Demo-Bose/ }),
  ).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/staff\/people\/[0-9a-f-]{36}$/);
  await expect(
    page.getByRole('heading', { name: 'Vikram Demo-Bose', exact: true }).first(),
  ).toBeVisible();

  // Wait until the record has finished loading (the completeness card arrives last).
  await expect(page.getByText('Record completeness')).toBeVisible();
  // Past the navigation by the skip link, as a keyboard user does (its entries grow with every
  // package), then into the tab list and right to Identifiers (Enter selects the focused tab).
  await skipToContent(page);
  await tabTo(page, (label) => label.endsWith('|tab'));
  // Radix moves focus on the next tick, so each arrow waits for focus to arrive.
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'Job', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'Identifiers', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('tab', { name: 'Identifiers', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByTestId('masked-pan')).toBeVisible();

  await tabTo(page, (label) => /Reveal.*PAN/.test(label) && label.endsWith('|button'));
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toBeVisible();
  await tabTo(page, (label) => label.endsWith('|textarea'));
  await page.keyboard.type('Checking the PAN for a Form 16 query');
  await tabTo(page, (label) => label.startsWith('|Reveal') && label.endsWith('|button'));
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('revealed-value')).toHaveText(/^[A-Z]{5}\d{4}[A-Z]$/);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByTestId('masked-pan')).toBeVisible();
});

/**
 * The person's file in the records vault, by keyboard only: find the person, open their file, ask
 * for an export with a reason, and look at the legal-hold dialog and leave it again.
 */
test('keyboard: open a person’s file, ask for an export and leave the hold dialog', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto('/staff/vault');
  await expect(page.getByRole('heading', { name: 'Records vault', exact: true })).toBeVisible();

  await skipToContent(page);
  await tabTo(page, (label) => label.endsWith('|input'));
  await page.keyboard.type('Isha Demo');
  await expect(page.getByTestId('vault-found').getByRole('link')).toHaveText([
    'Isha Demo-Banerjee',
  ]);
  await tabTo(page, (label) => label.includes('|Isha Demo-Banerjee|'));
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/staff\/vault\/people\/[0-9a-f-]{36}$/);
  await expect(page.getByTestId('checklist')).toBeVisible();

  // The link just pressed is gone, and the browser's next Tab starts from where it was, not from the
  // top. The skip link is the first Tab of a page as loaded, so load this one by its address.
  await page.reload();
  await expect(page.getByTestId('checklist')).toBeVisible();
  await skipToContent(page);
  await tabTo(page, (label) => label.startsWith('|Ask for an export|'));
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toBeVisible();
  await tabTo(page, (label) => label.endsWith('|textarea'));
  await page.keyboard.type('Checking the file before the audit');
  await tabTo(page, (label) => label.startsWith('|Ask for approval|'));
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText('Sent for approval.').first()).toBeVisible();

  await tabTo(page, (label) => label.startsWith('|Place a hold|'));
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test.describe('the records vault without the right to see files', () => {
  test.use({ storageState: EMPLOYEE_STATE });

  test('is refused in words when opened by its address, with no entry in the menu', async ({
    page,
  }) => {
    await page.goto('/staff/vault');
    await expect(page.getByText("You don't have access to this")).toBeVisible();
    await expect(page.getByTestId('vault-find')).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Records vault' })).toHaveCount(0);
  });
});
