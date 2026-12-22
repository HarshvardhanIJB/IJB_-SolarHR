import { expect, test, type Page } from '@playwright/test';
import { open } from './helpers';

/*
 * A date forty years back in the design system's picker: by pointer and by keyboard through the
 * month and year of the calendar's heading, by typing it day first, and on a 360 px phone. The
 * specimen is a date of birth, so it opens thirty years before the showcase's today (19 Nov 2026).
 */

const field = (page: Page) => page.getByRole('button', { name: 'Date of birth' });
const popover = (page: Page) => page.getByRole('dialog', { name: 'Pick a date' });
const shown = (page: Page) => field(page).locator('[data-date-value]');
const focused = (page: Page) => page.locator(':focus');

async function tabBackTo(page: Page, label: string) {
  for (let i = 0; i < 10; i += 1) {
    if ((await focused(page).getAttribute('aria-label')) === label) return;
    await page.keyboard.press('Shift+Tab');
  }
  throw new Error(`Never reached ${label} with Shift+Tab`);
}

test.beforeEach(async ({ page }) => {
  await open(page, '/showcase/components/pickers');
});

test('pointer: year, month and day, four taps after opening', async ({ page }) => {
  await field(page).click();
  const dialog = popover(page);
  await expect(dialog.getByRole('grid')).toHaveAttribute('aria-label', 'November 1996');
  await dialog.getByRole('button', { name: '1996, choose year' }).click();
  const years = dialog.getByRole('group', { name: 'Years' });
  await expect(years.getByRole('button', { name: '1996' })).toBeInViewport();
  await years.getByRole('button', { name: '1986' }).click();
  await dialog.getByRole('button', { name: 'November, choose month' }).click();
  await dialog.getByRole('button', { name: 'March 1986' }).click();
  await dialog.locator('button[data-date="1986-03-14"]').click();
  await expect(shown(page)).toHaveText('14 Mar 1986');
});

test('keyboard: the day has focus, the year of the heading opens the years', async ({ page }) => {
  await field(page).focus();
  await page.keyboard.press('Enter');
  await expect(focused(page)).toHaveAttribute('data-date', '1996-11-19');
  await tabBackTo(page, '1996, choose year');
  await page.keyboard.press('Enter');
  await expect(focused(page)).toHaveText('1996');
  // Two rows up (eight years) and two to the left: 1986.
  for (const key of ['ArrowUp', 'ArrowUp', 'ArrowLeft', 'ArrowLeft'])
    await page.keyboard.press(key);
  await expect(focused(page)).toHaveText('1986');
  await page.keyboard.press('Enter');
  await expect(focused(page)).toHaveAttribute('data-date', '1986-11-19');
  await page.keyboard.press('Enter');
  await expect(shown(page)).toHaveText('19 Nov 1986');
  await expect(field(page)).toBeFocused();
});

test('typing day first on the closed field, and a date that does not exist', async ({ page }) => {
  await field(page).focus();
  await page.keyboard.type('14031986', { delay: 50 });
  const dialog = popover(page);
  const box = dialog.getByRole('textbox', { name: 'Type a date, day month year' });
  await expect(box).toHaveValue('14031986');
  await page.keyboard.press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(shown(page)).toHaveText('14 Mar 1986');

  await field(page).click();
  await box.fill('31/04/1986');
  await page.keyboard.press('Enter');
  await expect(dialog.getByRole('alert')).toHaveText(
    'Type the day, month and year, for example 05/10/2026.',
  );
  // Nothing was taken from the refused text.
  await page.keyboard.press('Escape');
  await expect(shown(page)).toHaveText('14 Mar 1986');
});

test('text that cannot be read is kept and said, and nothing is taken until it is whole', async ({
  page,
}) => {
  await field(page).click();
  const dialog = popover(page);
  const box = dialog.getByRole('textbox', { name: 'Type a date, day month year' });
  await box.fill('31/02/1986');
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('alert')).toContainText('Type the day, month and year');
  await expect(box).toHaveValue('31/02/1986');
  // The first click outside keeps the box open, so the text can be corrected.
  await box.fill('14/3/198');
  // The earlier warning is gone from the box before the click: a loaded machine renders late.
  await expect(box).toHaveAttribute('aria-invalid', 'false');
  await page.mouse.click(2, 2);
  await expect(dialog).toBeVisible();
  await expect(shown(page)).toHaveCount(0);
  await box.fill('14/3/1986');
  await page.keyboard.press('Enter');
  await expect(shown(page)).toHaveText('14 Mar 1986');
  // Enter on an empty box only closes.
  await field(page).click();
  await box.press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(shown(page)).toHaveText('14 Mar 1986');
});

test('after a month arrow the day Tab reaches is one that can be chosen', async ({ page }) => {
  // The joining date starts on 1 December and cannot be before 19 November.
  await page.getByRole('button', { name: 'Joining date' }).click();
  const dialog = popover(page);
  await dialog.getByRole('button', { name: 'Previous month' }).click();
  const day = dialog.locator('[data-date][tabindex="0"]');
  await expect(day).toHaveAttribute('data-date', '2026-11-19');
  await expect(day).toBeEnabled();
  // Arrow keys do not walk onto a day that cannot be chosen either.
  await day.focus();
  await page.keyboard.press('ArrowLeft');
  await expect(focused(page)).toHaveAttribute('data-date', '2026-11-19');
});

test.describe('on a 360 px phone', () => {
  test.use({ viewport: { width: 360, height: 780 }, hasTouch: true });

  test('the days, the years and the months fit the screen', async ({ page }) => {
    const fits = async () => {
      const box = (await popover(page).boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(360);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
    };
    await field(page).tap();
    const dialog = popover(page);
    await fits();
    await dialog.getByRole('button', { name: '1996, choose year' }).tap();
    await fits();
    await dialog.getByRole('button', { name: '1986' }).tap();
    await dialog.getByRole('button', { name: 'November, choose month' }).tap();
    await fits();
    await dialog.getByRole('button', { name: 'March 1986' }).tap();
    await dialog.locator('button[data-date="1986-03-14"]').tap();
    await expect(shown(page)).toHaveText('14 Mar 1986');
  });
});
