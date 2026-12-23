import { expect, type Locator, type Page } from '@playwright/test';

/** Opens the chart (or one of its sibling pages) and waits until it is drawn. */
export async function openChart(
  page: Page,
  options: { view?: 'chart' | 'outline'; asOf?: string; empty?: boolean } = {},
) {
  const params = new URLSearchParams();
  if (options.view) params.set('view', options.view);
  if (options.asOf) params.set('asOf', options.asOf);
  const query = params.toString();
  await page.goto(`/staff/organisation/chart${query ? `?${query}` : ''}`);
  if (options.empty) await page.getByTestId('chart-empty').waitFor();
  else if (options.view === 'outline') await page.getByTestId('org-outline').waitFor();
  else await page.getByTestId('org-chart-canvas').waitFor();
  await page.getByRole('radio', { name: 'Chart' }).waitFor();
  await ready(page);
}

/** The page is hydrated, its requests are done and fonts are loaded (no fixed waits). */
export async function ready(page: Page) {
  await page.locator('html[data-hydrated]').waitFor({ state: 'attached' });
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => document.fonts.ready);
}

/**
 * A table or list has stopped moving: its rows fade in one after another (a spring with a stagger),
 * and a colour read half-way through the fade is a blend with the page, not the colour the screen
 * settles on. Waits until no finite animation runs and every element the motion library fades has
 * reached full opacity (no fixed waits).
 */
export async function rowsSettled(page: Page) {
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const running = document
            .getAnimations()
            .filter(
              (a) => a.playState === 'running' && a.effect?.getTiming().iterations !== Infinity,
            ).length;
          const fading = [...document.querySelectorAll<HTMLElement>('[style*="opacity"]')].filter(
            (el) => getComputedStyle(el).opacity !== '1',
          ).length;
          return running + fading;
        }),
      { message: 'rows are still fading in', timeout: 15_000 },
    )
    .toBe(0);
}

export const canvasOf = (page: Page) => page.getByTestId('org-chart-canvas');

/** A seat card by holder name or title. */
export const seatCard = (page: Page, name: string | RegExp) => page.getByRole('treeitem', { name });

/** Finds a seat with the search field: the chart pans and zooms to it and focuses it. */
export async function searchSeat(page: Page, text: string, pick: string | RegExp = text) {
  await page.getByRole('combobox', { name: 'Find a position or person' }).click();
  await page.keyboard.type(text);
  await page.getByRole('option', { name: pick }).first().click();
  await expect(page.getByRole('listbox')).toHaveCount(0);
}

/** Page-coordinate rectangles intersect. */
export function overlaps(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
) {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

/**
 * Nothing covers a seat card at rest: at the centre of every card inside the chart area, the
 * element on top is that card (not the search, zoom or minimap controls), and the controls sit
 * outside the pan area.
 */
export async function expectControlsClear(page: Page) {
  const viewport = (await page.getByTestId('org-chart-viewport').boundingBox())!;
  const toolbar = (await page.getByTestId('org-chart-toolbar').boundingBox())!;
  expect(overlaps(viewport, toolbar), 'controls overlap the chart area').toBe(false);
  const covered = await page.evaluate(() => {
    const area = document
      .querySelector('[data-testid="org-chart-viewport"]')!
      .getBoundingClientRect();
    const bad: string[] = [];
    for (const card of document.querySelectorAll<HTMLElement>('[role="treeitem"][data-seat-id]')) {
      const r = card.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      if (cx < area.left || cx > area.right || cy < area.top || cy > area.bottom) continue;
      const top = document.elementFromPoint(cx, cy);
      if (!top || !card.contains(top))
        bad.push(`${card.getAttribute('aria-label') ?? ''} <- ${top?.outerHTML.slice(0, 200)}`);
    }
    return bad;
  });
  expect(covered, 'seat cards covered by something').toEqual([]);
}

/**
 * Escape closes a sheet. The first press can go to the tooltip of the focused Close button
 * (a tooltip is the top layer), so press again if the sheet is still there.
 */
export async function closeWithEscape(page: Page, dialog: Locator) {
  await page.keyboard.press('Escape');
  if (await dialog.isVisible()) await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
}

/** The zoom readout once the view has stopped moving (same value on two frames in a row). */
export async function stableZoom(page: Page): Promise<string> {
  const readout = page.getByTestId('zoom-level');
  let value = '';
  await expect
    .poll(async () => {
      value = (await readout.textContent()) ?? '';
      await page.evaluate(
        () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
      );
      return value === (await readout.textContent());
    })
    .toBe(true);
  return value;
}
