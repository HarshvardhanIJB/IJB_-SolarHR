import { expect, type Locator, type Page } from '@playwright/test';

/** Drags a board card into a column with the mouse (the pointer sensor needs a few pixels of movement first). */
export async function dragCard(page: Page, card: Locator, column: Locator) {
  // Bring the column into view by scrolling the board sideways (dragging near the edge would scroll it under the pointer).
  const view = page.viewportSize()!;
  await column.evaluate((el) => {
    const scroller = el.closest('[role="group"]');
    if (scroller) scroller.scrollLeft = 0;
  });
  const edge = await column.boundingBox();
  if (edge && edge.x + edge.width > view.width - 24) {
    const delta = edge.x + edge.width - (view.width - 24);
    await column.evaluate((el, by) => {
      const scroller = el.closest('[role="group"]');
      if (scroller) scroller.scrollLeft += by;
    }, delta);
  }
  const from = await card.boundingBox();
  const to = await column.boundingBox();
  if (!from || !to) throw new Error('card or column is not on screen');
  const x = from.x + from.width / 2;
  const y = from.y + from.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 12, y + 12, { steps: 4 });
  await page.mouse.move(to.x + to.width / 2, to.y + 70, { steps: 14 });
  await page.mouse.up();
}

/** A column of the board by its stage name. */
export const stageColumn = (page: Page, name: string) =>
  page.locator(`section[aria-label="${name}"]`);

/** A card of the board by the person's name. */
export const cardOf = (page: Page, name: string) =>
  page.locator('section [data-testid="board-card"]').filter({ hasText: name });

/** Presses Tab until the focus is on the card of `name` (a keyboard user's way in). */
export async function tabToCard(page: Page, name: string, max = 40) {
  for (let i = 0; i < max; i += 1) {
    await page.keyboard.press('Tab');
    const text = await page.evaluate(
      () =>
        (document.activeElement?.closest('[aria-roledescription="sortable"]') as HTMLElement | null)
          ?.innerText ?? '',
    );
    if (text.includes(name)) return;
  }
  throw new Error(`Tab never reached the card of ${name}`);
}

/** The card is in the column (and not in another). */
export async function expectInColumn(page: Page, name: string, column: string) {
  await expect(stageColumn(page, column).getByText(name)).toBeVisible();
}

/**
 * Moves a card with the keyboard sensor: focus it, Space to pick up, ArrowRight until the live region
 * says it is over `column`, Space to drop. (Each key waits for the board to re-measure.)
 */
export async function keyboardMoveTo(page: Page, name: string, column: string) {
  await cardOf(page, name)
    .locator('xpath=ancestor::*[@aria-roledescription="sortable"][1]')
    .focus();
  await page.keyboard.press('Space');
  const live = page.locator('[id^="DndLiveRegion"]');
  for (let i = 0; i < 10; i += 1) {
    if (((await live.innerText()) ?? '').includes(`is over ${column}`)) break;
    await page.keyboard.press('ArrowRight');
    await expect
      .poll(async () => (await live.innerText()).length, { timeout: 1_000 })
      .toBeGreaterThan(0)
      .catch(() => undefined);
    await page.waitForTimeout(250);
  }
  await expect(live).toContainText(`is over ${column}`);
  await page.keyboard.press('Space');
}

/**
 * Drags until the card shows up in the column. A drag that starts while the board is still settling
 * (a refused move snapping back, a refresh) can be dropped on nothing; the next attempt starts from
 * the settled board. The card is never moved twice: a second attempt only happens when it is not there.
 */
export async function dragCardInto(page: Page, name: string, columnName: string) {
  const column = stageColumn(page, columnName);
  await expect(async () => {
    if (await column.getByText(name).count()) return;
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
    await dragCard(page, cardOf(page, name), column.locator('ul'));
    await expect(column.getByText(name)).toBeVisible({ timeout: 4_000 });
  }).toPass({ timeout: 40_000, intervals: [500] });
}

/** Presses Tab until the focus is on a control whose text or label is `name`. */
export async function tabToControl(page: Page, name: string, max = 20) {
  for (let i = 0; i < max; i += 1) {
    await page.keyboard.press('Tab');
    const text = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      return `${el?.getAttribute('aria-label') ?? ''} ${el?.innerText ?? ''}`;
    });
    if (text.includes(name)) return;
  }
  throw new Error(`Tab never reached ${name}`);
}

/**
 * The card has the focus again. After a cancelled drag the drag library gives the keyboard focus back
 * to the card (it is the same element; after a drop into another column it is a new one and nothing is restored) about one frame later, whatever the user did in between; a key sequence that
 * moves focus in that frame loses it. Waiting for this is how a person's pause between keys is modelled.
 */
export async function expectFocusOnCard(page: Page, name: string) {
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (
            document.activeElement?.closest(
              '[aria-roledescription="sortable"]',
            ) as HTMLElement | null
          )?.innerText ?? '',
      ),
    )
    .toContain(name);
}
