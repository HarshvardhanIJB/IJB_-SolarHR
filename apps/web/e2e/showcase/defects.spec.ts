import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { rowsEntered } from '../shared/rows';
import { open, type Theme } from './helpers';

/** Regression tests for the six design-system defects reported after WP-03 (one test each). */

async function contrast(page: Page, scope: string) {
  await page.waitForTimeout(250);
  await rowsEntered(page);
  const r = await new AxeBuilder({ page }).withRules(['color-contrast']).include(scope).analyze();
  return r.violations.flatMap((v) =>
    v.nodes.map((n) => `${n.html.slice(0, 100)} ${n.any[0]?.message}`),
  );
}

type Box = { x: number; y: number; width: number; height: number };
const overlaps = (a: Box, b: Box, tolerance = 0.5) =>
  a.x < b.x + b.width - tolerance &&
  b.x < a.x + a.width - tolerance &&
  a.y < b.y + b.height - tolerance &&
  b.y < a.y + a.height - tolerance;

for (const theme of ['light', 'dark'] as Theme[]) {
  test(`1. selected Chip with a count meets AA (${theme})`, async ({ page }) => {
    await open(page, '/showcase/components/display', theme);
    const chip = page.getByTestId('chip-count-pune');
    await expect(chip).toHaveAttribute('aria-pressed', 'true');
    expect(await contrast(page, '[data-testid="chip-count-pune"]')).toEqual([]);
  });

  test(`2. primary button hover keeps its label at AA (${theme})`, async ({ page }) => {
    await open(page, '/showcase/components/actions', theme);
    const b = page.getByRole('button', { name: 'Save offer', exact: true });
    await b.hover();
    expect(await contrast(page, 'section[aria-labelledby="sp-button"]')).toEqual([]);
  });

  test(`3. status badge in a hovered, active or selected table row meets AA (${theme})`, async ({
    page,
  }) => {
    await open(page, '/showcase/components/data', theme);
    const scope = 'section[aria-labelledby="sp-data-table"]';
    const pooja = page.locator(`${scope} tbody tr[data-row]`).filter({ hasText: 'Pooja Nair' });
    await pooja.click(); // active row (inspector open)
    await expect(page.getByRole('complementary', { name: 'Pooja Nair' })).toBeVisible();
    await pooja.hover();
    expect(await contrast(page, `${scope} tbody`)).toEqual([]);
    await pooja.focus();
    await page.keyboard.press('x'); // selected
    await page.mouse.move(0, 0);
    expect(await contrast(page, `${scope} tbody`)).toEqual([]);
  });
}

test('4. RecordPage with long tab labels never widens the page at 360 px', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await open(page, '/showcase/patterns/record');
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
  const list = page.getByRole('tablist').first();
  // The labels are longer than the screen, so the tab list scrolls inside the page instead.
  const scrolls = await list.evaluate((el) => el.scrollWidth > el.clientWidth);
  expect(scrolls).toBe(true);
  await page.getByRole('tab', { name: 'Documents and verification' }).click();
  await expect(page.getByRole('tab', { name: 'Documents and verification' })).toBeInViewport();
});

test('5. canvas controls do not cover content at rest (org chart)', async ({ page }) => {
  await open(page, '/showcase/screens/org-chart');
  const frame = page.getByRole('group', { name: 'Organisation chart' });
  // The canvas still honours its starting zoom (initialZoom = 0.72 on this screen).
  await expect(page.getByText('72%', { exact: true })).toBeVisible();
  const frameBox = (await frame.boundingBox())!;
  // Every control sits in the bar above the viewport.
  for (const name of ['Zoom out', 'Zoom in', 'Fit to screen', 'Show overview map']) {
    const box = (await page.getByRole('button', { name }).boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(frameBox.y + 0.5);
  }
  const search = (await page
    .getByRole('combobox', { name: 'Find a person or position' })
    .boundingBox())!;
  expect(search.y + search.height).toBeLessThanOrEqual(frameBox.y + 0.5);
  // No overlay inside the viewport at rest: what is drawn at each seat's centre is the seat.
  const centresOk = await frame.evaluate((root) => {
    const r = root.getBoundingClientRect();
    const seatsEls = [
      ...root.querySelectorAll<HTMLElement>('section[aria-label] [class*="w-[212px]"]'),
    ];
    const visible = seatsEls.filter((el) => {
      const b = el.getBoundingClientRect();
      return b.left >= r.left && b.right <= r.right && b.top >= r.top && b.bottom <= r.bottom;
    });
    return {
      checked: visible.length,
      covered: visible.filter((el) => {
        const b = el.getBoundingClientRect();
        const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
        return !hit || !el.contains(hit);
      }).length,
    };
  });
  expect(centresOk.checked).toBeGreaterThan(5);
  expect(centresOk.covered).toBe(0);
  // The minimap is opt-in and opens from the bar.
  await page.getByRole('button', { name: 'Show overview map' }).click();
  await expect(page.getByRole('button', { name: 'Hide overview map' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
});

test('6. verification highlight never covers the field label', async ({ page }) => {
  await open(page, '/showcase/screens/verification');
  const highlight = page.locator('[data-viewer-highlight]');
  for (const key of ['name', 'dob', 'number', 'issuer']) {
    await page.locator(`li[data-field="${key}"] button`).first().click();
    await page.waitForTimeout(500);
    const h = (await highlight.boundingBox())!;
    const value = (await page.locator(`[data-doc-field="${key}"]`).boundingBox())!;
    // The highlight frames the value …
    expect(overlaps(h, value)).toBe(true);
    // … and stays clear of every label on the document.
    for (const label of await page.locator('[data-doc-label]').all()) {
      expect(overlaps(h, (await label.boundingBox())!), `highlight for ${key}`).toBe(false);
    }
  }
});
