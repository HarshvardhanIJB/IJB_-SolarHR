import { expect, type Page } from '@playwright/test';

/**
 * Rows of the shared table fade in one after another, and a colour read half-way through is a blend
 * with the page. Waits until every row on screen has reached full strength (rows the layout hides,
 * the other width's copy, are not waited for).
 */
export async function rowsEntered(page: Page) {
  await expect
    .poll(
      () =>
        page.evaluate(
          () =>
            [...document.querySelectorAll('[data-row-enter]')].filter(
              (el) => el.getClientRects().length > 0 && getComputedStyle(el).opacity !== '1',
            ).length,
        ),
      { message: 'rows are still fading in', timeout: 15_000 },
    )
    .toBe(0);
}
