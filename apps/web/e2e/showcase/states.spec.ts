import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { rowsEntered } from '../shared/rows';
import { open, type Theme } from './helpers';

/**
 * WCAG AA in interactive states, not only at rest: hover, keyboard focus, pressed, selected,
 * highlighted, active/selected table rows, open overlays and disabled controls, in both themes.
 * Each check puts the component into the state and runs axe on the region around it.
 */

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

async function axe(page: Page, scope?: string) {
  await rowsEntered(page);
  let builder = new AxeBuilder({ page }).withTags(TAGS);
  if (scope) builder = builder.include(scope);
  const results = await builder.analyze();
  return results.violations.map(
    (v) =>
      `${v.id} (${v.impact}): ${v.nodes
        .slice(0, 4)
        .map((n) => `${n.target.join(' ')} ${n.html.slice(0, 120)} ${n.any[0]?.message ?? ''}`)
        .join(' | ')}`,
  );
}

async function expectClean(page: Page, scope?: string) {
  // Let entry fades (150–200 ms) finish so colours are measured at rest in the new state.
  await page.waitForTimeout(250);
  const v = await axe(page, scope);
  expect(v, v.join('\n')).toEqual([]);
}

/** Hold the primary pointer down on an element while `fn` runs (pressed state). */
async function whilePressed(page: Page, target: Locator, fn: () => Promise<void>) {
  const box = await target.boundingBox();
  if (!box) throw new Error('no box');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(200);
  try {
    await fn();
  } finally {
    await page.mouse.up();
  }
}

for (const theme of ['light', 'dark'] as Theme[]) {
  test.describe(`states (${theme})`, () => {
    test('buttons: hover, focus, pressed, disabled, loading', async ({ page }) => {
      await open(page, '/showcase/components/actions', theme);
      const scope = 'section[aria-labelledby="sp-button"]';
      const names = ['Save offer', 'Preview', 'Cancel', 'Withdraw', 'View policy', 'Continue'];
      for (const name of names) {
        const b = page.locator(scope).getByRole('button', { name, exact: true }).first();
        await b.hover();
        await page.waitForTimeout(200);
        await expectClean(page, scope);
        await whilePressed(page, b, () => expectClean(page, scope));
      }
      await page.mouse.move(0, 0);
      await page.locator(scope).getByRole('button', { name: 'Save offer' }).focus();
      await page.keyboard.press('Tab');
      await expectClean(page, scope);
      // Icon buttons with tooltip on hover and focus.
      const icon = page.getByRole('button', { name: 'Edit', exact: true }).first();
      await icon.hover();
      await page.waitForTimeout(700);
      await expectClean(page);
    });

    test('segmented control and menu: selected, hovered, highlighted items', async ({ page }) => {
      await open(page, '/showcase/components/actions', theme);
      await page.getByRole('radio', { name: 'Board' }).first().hover();
      await expectClean(page, 'section[aria-labelledby="sp-segmented-control"]');
      await page.getByRole('button', { name: 'Actions', exact: true }).click();
      await page.keyboard.press('ArrowDown');
      await expectClean(page, '[role="menu"]');
      // Destructive item highlighted.
      for (let i = 0; i < 8; i++) await page.keyboard.press('ArrowDown');
      await expectClean(page, '[role="menu"]');
      await page.keyboard.press('Escape');
    });

    test('chips: selected, selected with count, hover, focus', async ({ page }) => {
      await open(page, '/showcase/components/display', theme);
      const scope = 'section[aria-labelledby="sp-chip-and-tag"]';
      await expectClean(page, scope);
      const counted = page.getByTestId('chip-count-pune');
      await counted.hover();
      await expectClean(page, scope);
      await counted.focus();
      await expectClean(page, scope);
      await page.getByTestId('chip-count-site').click();
      await page.mouse.move(0, 0);
      await expectClean(page, scope);
      // Interactive card hover.
      await page.getByText('Interactive card', { exact: true }).hover();
      await expectClean(page, 'section[aria-labelledby="sp-card"]');
    });

    test('inputs: focus, invalid, checked, cards selected and hovered, disabled', async ({
      page,
    }) => {
      await open(page, '/showcase/components/inputs', theme);
      await page.getByLabel('Full name').focus();
      await expectClean(page, 'section[aria-labelledby="sp-text-fields"]');
      await page.getByLabel('Work email').focus();
      await expectClean(page, 'section[aria-labelledby="sp-text-fields"]');
      await page.getByRole('switch').first().focus();
      await expectClean(page, 'section[aria-labelledby="sp-toggle"]');
      await page.getByRole('checkbox', { name: 'Provident fund' }).focus();
      await expectClean(page, 'section[aria-labelledby="sp-checkbox"]');
      const card = page.getByText('Replacement', { exact: true });
      await card.hover();
      await expectClean(page, 'section[aria-labelledby="sp-radio"]');
      await card.click();
      await expectClean(page, 'section[aria-labelledby="sp-radio"]');
      await page.getByRole('slider').first().focus();
      await expectClean(page, 'section[aria-labelledby="sp-slider"]');
    });

    test('pickers: open lists with selected and highlighted options', async ({ page }) => {
      await open(page, '/showcase/components/pickers', theme);
      await page.getByRole('combobox', { name: 'Grade' }).first().click();
      await page.keyboard.press('ArrowDown');
      await expectClean(page, '[role="listbox"]');
      await page.keyboard.press('Escape');
      await page.getByRole('combobox', { name: 'Reporting manager' }).click();
      await page.keyboard.press('ArrowDown');
      await expectClean(page, '[cmdk-root]');
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: 'Joining date' }).click();
      await page.keyboard.press('ArrowRight');
      await expectClean(page, '[role="dialog"]');
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: 'Leave dates' }).click();
      await page.locator('[role="dialog"] [data-date="2026-11-26"]').first().hover();
      await expectClean(page, '[role="dialog"]');
    });

    test('data table: hovered, focused, active and selected rows with status badges', async ({
      page,
    }) => {
      await open(page, '/showcase/components/data', theme);
      const scope = 'section[aria-labelledby="sp-data-table"]';
      const rows = page.locator(`${scope} tbody tr[data-row]`);
      // Active row (inspector open) …
      await rows.nth(6).click();
      await page.keyboard.press('Escape');
      await rows.nth(6).click();
      await expect(page.getByRole('complementary', { name: 'Pooja Nair' })).toBeVisible();
      await expectClean(page, `${scope} tbody`);
      // … hovered row (Pooja Nair, a "Probation" badge) …
      await rows.nth(6).hover();
      await expectClean(page, `${scope} tbody`);
      await page.getByRole('button', { name: 'Close' }).last().click();
      await rows.nth(7).hover();
      await expectClean(page, `${scope} tbody`);
      // … keyboard-focused and selected rows.
      await rows.nth(1).focus();
      await page.keyboard.press('x');
      await page.keyboard.press('j');
      await page.keyboard.press('x');
      await page.mouse.move(0, 0);
      await expectClean(page, `${scope} tbody`);
      await expectClean(page, '[role="toolbar"]');
      // Header sort buttons and filter chip popover.
      await page.locator(scope).getByRole('button', { name: 'Name', exact: true }).hover();
      await expectClean(page, `${scope} thead`);
      await page
        .locator(scope)
        .getByRole('button', { name: 'Status', exact: true })
        .first()
        .click();
      await page.getByRole('group', { name: 'Status' }).getByText('Probation').click();
      await expectClean(page, scope);
    });

    test('navigation: tabs, stepper, command palette highlight', async ({ page }) => {
      await open(page, '/showcase/components/navigation', theme);
      await page.getByRole('tab', { name: /Documents/ }).hover();
      await expectClean(page, 'section[aria-labelledby="sp-tabs"]');
      await page.getByRole('tab', { name: /Documents/ }).click();
      await page.waitForTimeout(300);
      await expectClean(page, 'section[aria-labelledby="sp-tabs"]');
      await page
        .getByRole('button', { name: /Inputs/ })
        .first()
        .hover();
      await expectClean(page, 'section[aria-labelledby="sp-stepper"]');
      await page.getByRole('button', { name: 'Open palette' }).click();
      await page.keyboard.type('pay');
      await page.keyboard.press('ArrowDown');
      await expectClean(page, '[role="dialog"]');
    });

    test('shell: sidebar hover and current item, notifications, profile menu', async ({ page }) => {
      await open(page, '/showcase/screens/home', theme);
      await page.getByRole('link', { name: 'Payroll run' }).hover();
      await expectClean(page, 'aside[aria-label="Main navigation"]');
      await page.getByRole('button', { name: /Notifications/ }).click();
      await page.getByRole('link', { name: /Offer accepted/ }).hover();
      await expectClean(page, '[role="dialog"]');
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: /Account menu/ }).click();
      await page.keyboard.press('ArrowDown');
      await expectClean(page, '[role="menu"]');
    });

    test('boards: kanban card hover, calendar focus, org seat hover', async ({ page }) => {
      await open(page, '/showcase/components/boards', theme);
      await page.locator('[aria-roledescription="sortable"]').first().hover();
      await expectClean(page, 'section[aria-labelledby="sp-kanban"]');
      await page.locator('[role="gridcell"][tabindex="0"]').focus();
      await expectClean(page, 'section[aria-labelledby="sp-calendar"]');
      await page
        .getByRole('button', { name: /Rajat Verma/ })
        .first()
        .hover();
      await expectClean(page, 'section[aria-labelledby="sp-org-chart-seat"]');
    });

    test('feedback: toasts and banners', async ({ page }) => {
      await open(page, '/showcase/components/feedback', theme);
      await page.getByRole('button', { name: 'With undo' }).click();
      await page.getByRole('button', { name: 'Error', exact: true }).click();
      await page.waitForTimeout(400);
      await expectClean(page, 'section[aria-label="Notifications"]');
    });
  });
}
