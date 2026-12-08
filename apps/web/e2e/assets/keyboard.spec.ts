import type { Locator, Page } from '@playwright/test';
import { expect, test } from '../auth/fixtures';
import { closeAstDb, readEnv } from './support';

/*
 * Keyboard only: HR issues a kit and proposes a move without a mouse; every control is reached with
 * Tab and used with Enter, Space and the arrow keys.
 */

test.describe.configure({ mode: 'serial' });
test.afterAll(closeAstDb);

async function tabTo(page: Page, target: Locator, max = 150): Promise<void> {
  for (let i = 0; i <= max; i++) {
    if (await target.evaluate((el) => el === document.activeElement).catch(() => false)) return;
    await page.evaluate(
      () =>
        new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        ),
    );
    await page.keyboard.press('Tab');
  }
  throw new Error('The control cannot be reached with the keyboard');
}

test('HR issues a standard kit with the keyboard', async ({ page }) => {
  const env = readEnv();
  await page.goto(`/staff/assets/handovers/new?person=${env.persons.keyboard}`);
  await expect(page.getByTestId('handover-line')).toHaveCount(3);
  await expect(page.getByTestId('issue')).toBeEnabled();
  await tabTo(page, page.getByTestId('issue'));
  await page.keyboard.press('Enter');
  await expect(page.getByText('Issued and sent for signature')).toBeVisible();
});

test('HR proposes a redesignation with the keyboard', async ({ page }) => {
  const env = readEnv();
  await page.goto(`/staff/people/moves/new?person=${env.persons.keyboard}`);
  await expect(page.getByTestId('move-person')).toBeVisible();
  await tabTo(page, page.getByRole('radio', { name: 'Promotion' }));
  // The arrow moves along the group; Space chooses.
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Space');
  await expect(page.getByRole('radio', { name: 'Redesignation' })).toBeChecked();
  await tabTo(page, page.getByTestId('new-title'));
  await page.keyboard.type('Quality Specialist');
  await tabTo(page, page.getByTestId('move-reason'));
  await page.keyboard.type('Specialises in module testing');
  await tabTo(page, page.getByTestId('send-move'));
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('before-after')).toContainText('Quality Specialist');
});
