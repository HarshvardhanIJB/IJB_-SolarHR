import { expect, test } from '@playwright/test';
import { open } from './helpers';

const mod = process.platform === 'darwin' ? 'Meta' : 'Control';

test('command palette: ⌘K opens, type, Enter navigates', async ({ page }) => {
  await open(page, '/showcase');
  await page.keyboard.press(`${mod}+k`);
  const input = page.getByRole('combobox').or(page.getByPlaceholder(/Search people, candidates/));
  await expect(input.first()).toBeFocused();
  await page.keyboard.type('Payroll run');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/showcase\/screens\/payroll/);
});

test('shortcuts: "?" opens the shortcuts dialog and Esc closes it', async ({ page }) => {
  await open(page, '/showcase');
  await page.keyboard.press('Shift+?');
  await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('sequence shortcut "g h" goes home', async ({ page }) => {
  await open(page, '/showcase');
  await page.keyboard.press('g');
  await page.keyboard.press('h');
  await expect(page).toHaveURL(/\/showcase\/screens\/home/);
});

test('data table: J/K move, X selects, Enter opens the inspector, Esc closes', async ({ page }) => {
  await open(page, '/showcase/components/data');
  const firstRow = page.locator('tbody tr[data-row]').first();
  await firstRow.focus();
  await page.keyboard.press('j');
  await expect(page.locator('tbody tr[data-row]').nth(1)).toBeFocused();
  await page.keyboard.press('x');
  await expect(page.getByRole('toolbar', { name: 'Actions for selected rows' })).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('complementary', { name: 'Meera Raghavan' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('complementary', { name: 'Meera Raghavan' })).toHaveCount(0);
});

test('data table: filter chip narrows rows; sorting by header', async ({ page }) => {
  await open(page, '/showcase/components/data');
  const table = page.getByRole('table', { name: 'People' }).first();
  const before = await table.locator('tbody tr').count();
  await page
    .getByRole('button', { name: /Status/ })
    .first()
    .click();
  await page.getByRole('group', { name: 'Status' }).getByText('Probation').click();
  await page.keyboard.press('Escape');
  await expect.poll(() => table.locator('tbody tr').count()).toBeLessThan(before);
  await table.getByRole('button', { name: 'Name' }).click();
  await expect(table.getByRole('columnheader', { name: 'Name' })).toHaveAttribute(
    'aria-sort',
    'ascending',
  );
});

test('kanban: keyboard pick-up, move and drop', async ({ page }) => {
  await open(page, '/showcase/patterns/board');
  const applied = page.locator('section[aria-label="Applied"]');
  const card = applied.locator('[aria-roledescription="sortable"]').first();
  const name = await card.innerText();
  await card.focus();
  await page.keyboard.press('Space');
  await page.waitForTimeout(250);
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(400);
  await page.keyboard.press('Space');
  await page.waitForTimeout(400);
  await expect(page.locator('section[aria-label="Screening"]')).toContainText(
    name.split('\n')[0] ?? '',
  );
});

test('verification desk: A accepts, R rejects, focus moves to the next field', async ({ page }) => {
  await open(page, '/showcase/screens/verification');
  await page.locator('body').click({ position: { x: 5, y: 300 } });
  await page.keyboard.press('a');
  const fields = page.locator('li[data-field]');
  await expect(fields.nth(0)).toContainText('Accepted');
  await expect(fields.nth(1)).toHaveAttribute('aria-current', 'true');
  await page.keyboard.press('r');
  await expect(fields.nth(1)).toContainText('Rejected');
});

test('payroll: lock is a deliberate hold (keyboard Space held)', async ({ page }) => {
  await open(page, '/showcase/screens/payroll');
  for (let i = 0; i < 3; i++)
    await page
      .getByRole('button', { name: /Continue|Approve/ })
      .last()
      .click();
  const hold = page.getByRole('button', { name: /Hold to lock/ });
  await hold.focus();
  await page.keyboard.down(' ');
  await page.waitForTimeout(300);
  await page.keyboard.up(' ');
  await expect(page.getByRole('heading', { name: 'Payroll locked' })).toHaveCount(0);
  await page.keyboard.down(' ');
  await page.waitForTimeout(1500);
  await page.keyboard.up(' ');
  await expect(page.getByRole('heading', { name: 'Payroll locked' })).toBeVisible();
});

test('offer wizard: totals recalculate live when fixed pay changes', async ({ page }) => {
  await open(page, '/showcase/screens/offer');
  await page.getByRole('button', { name: 'Continue' }).click();
  const ctc = page.locator('dd').filter({ hasText: '₹' }).first();
  const before = await ctc.innerText();
  const fixed = page.getByRole('textbox', { name: 'Fixed pay' });
  await fixed.focus();
  await page.keyboard.press('Shift+ArrowUp');
  await page.keyboard.press('Shift+ArrowUp');
  await expect.poll(() => ctc.innerText()).not.toBe(before);
});

test('reduced motion: the stored preference and the media query are honoured', async ({ page }) => {
  await open(page, '/showcase/screens/home');
  const reduced = await page.evaluate(
    () => window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  );
  expect(reduced).toBe(true);
  // Skeleton shimmer is switched off under reduced motion.
  await open(page, '/showcase/components/feedback');
  const anim = await page
    .locator('.sh-skeleton')
    .first()
    .evaluate((el) => getComputedStyle(el, '::after').animationName);
  expect(anim).toBe('none');
});

test('theme: no flash — data-theme is set before first paint', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('solarhr-theme', 'dark'));
  await page.goto('/showcase', { waitUntil: 'commit' });
  await page.waitForSelector('body');
  expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('dark');
});

test('payslip has print styles: chrome hidden, document visible', async ({ page }) => {
  await open(page, '/showcase/screens/payslip');
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('aside[aria-label="Main navigation"]')).toBeHidden();
  await expect(page.locator('header[data-sh-chrome]')).toBeHidden();
  await expect(page.locator('[data-sh-page-header]')).toBeHidden();
  await expect(page.locator('[data-print-root]')).toBeVisible();
  await page.pdf({
    path: test.info().outputPath('payslip.pdf'),
    format: 'A4',
    printBackground: true,
  });
});

test('pipeline: moving a card onto Offer opens the offer wizard for that candidate', async ({
  page,
}) => {
  await open(page, '/showcase/screens/pipeline');
  const card = page
    .locator('section[aria-label="Interview"] [aria-roledescription="sortable"]')
    .first();
  const name = await card.locator('p').first().innerText();
  await card.focus();
  await page.keyboard.press('Space');
  await page.waitForTimeout(250);
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(400);
  await page.keyboard.press('Space');
  const dialog = page.getByRole('dialog', { name: new RegExp(`Make an offer to ${name}`) });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Open offer wizard' }).click();
  await expect(page).toHaveURL(/\/showcase\/screens\/offer\?candidate=/);
  await expect(page.getByRole('heading', { level: 1 })).toContainText(name);
});

// The shared MoneyInput selects its text a frame after taking the focus. Two of them passed through
// and left between two frames, as fast Tab presses do on a busy page, must not call the focus back.
test('money fields: one left before the next frame stays left', async ({ page }) => {
  await open(page, '/showcase/components/inputs');
  const next = page.getByRole('switch').first();
  const stops = await Promise.all(
    [
      page.getByRole('textbox', { name: 'Annual CTC' }),
      page.getByRole('textbox', { name: 'Joining bonus' }),
      next,
    ].map((stop) => stop.elementHandle()),
  );
  // In one script, so that no frame can be drawn between the three moves.
  await page.evaluate((all) => all.forEach((el) => (el as HTMLElement).focus()), stops);
  // A field that calls the focus back does it on the next frame.
  await page.evaluate(
    () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
  );
  await expect(next).toBeFocused();
});
