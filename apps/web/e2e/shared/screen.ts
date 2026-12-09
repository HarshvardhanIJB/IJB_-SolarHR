import { expect, type Locator, type Page } from '@playwright/test';

/*
 * The one way a screen test saves a picture of a page.
 *
 * A picture of a whole page shows the shell around it (the sidebar, the top bar, the phone's tab bar), and
 * every new module changes the shell: all the pictures then go stale at once and only pass under the pixel
 * tolerance. So a screen's picture is its main content region (`<main id="main">`, which both shells
 * render), with the shell's own chrome (`data-sh-chrome`: sidebar, top bar, tab bar, portal header) hidden
 * while it is taken. The shell has its own small set of pictures per role (e2e/shell/shell.spec.ts).
 *
 *   await expectScreen(page, `${name}-${theme}.png`, { mask: [...] });
 *
 * With a dialog or side sheet open the picture is the window instead (a dialog is fixed to the window, and the
 * region's edge would cut its title bar off).
 *
 * Pages without `<main id="main">` (sign-in screens, the design showcase) fall back to the whole page.
 * `scope: 'page'` takes the whole page on purpose (the shell pictures do).
 *
 * `fixedText` makes text that changes with the day (a date, a clock time) the same length on every day
 * before the picture is taken, so a column or a line does not change width with it. It does not replace a
 * mask: mask what is meant to differ, fix the text where its length moves the layout.
 */

export interface FixedText {
  /** What to find in text (the `g` flag is added). */
  pattern: RegExp;
  /** What it is replaced with, in the same notation. */
  to: string;
}

/** The two notations of a date the screens print: "6 Dec 2026" and "Dec 6, 2026". */
export const DATE_TEXT: FixedText[] = [
  { pattern: /\b\d{1,2} [A-Z][a-z]{2} \d{4}\b/, to: '28 Mar 2026' },
  { pattern: /\b[A-Z][a-z]{2} \d{1,2}, \d{4}\b/, to: 'Mar 28, 2026' },
];

export interface ScreenOptions {
  /** Parts that legitimately differ from run to run. */
  mask?: Locator[];
  /** `main` (default): the content region. `page`: everything, shell included. */
  scope?: 'main' | 'page';
  /** Text to make the same length on every day (see above). */
  fixedText?: FixedText[];
  timeout?: number;
  /** For a page without a content region: the whole scrollable page (default) or only the window. */
  fullPage?: boolean;
  /** A difference is reported but the test goes on (the sign-in tour takes many pictures in one test). */
  soft?: boolean;
}

const HIDE_CHROME_ID = 'e2e-hide-chrome';

async function fixText(page: Page, rules: FixedText[]) {
  await page.evaluate(
    (list) => {
      const compiled = list.map((r) => [new RegExp(r.source, 'g'), r.to] as const);
      const root = document.querySelector('main#main') ?? document.body;
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        let text = node.nodeValue ?? '';
        const before = text;
        for (const [re, to] of compiled) text = text.replace(re, to);
        if (text !== before) node.nodeValue = text;
      }
    },
    rules.map((r) => ({ source: r.pattern.source, to: r.to })),
  );
}

export async function expectScreen(page: Page, name: string, options: ScreenOptions = {}) {
  const {
    mask = [],
    scope = 'main',
    fixedText = [],
    timeout,
    fullPage = true,
    soft = false,
  } = options;
  const check = soft ? expect.soft : expect;
  const limit = timeout ? { timeout } : {};
  await page.evaluate(() => window.scrollTo(0, 0));
  const main = page.locator('main#main');
  const region = scope === 'main' && (await main.count()) > 0;
  if (fixedText.length > 0) await fixText(page, fixedText);
  if (!region) {
    await check(page).toHaveScreenshot(name, { fullPage, mask, ...limit });
    return;
  }
  await page.evaluate(
    ([id, css]) => {
      const style = document.createElement('style');
      style.id = id!;
      style.textContent = css!;
      document.head.append(style);
    },
    [
      HIDE_CHROME_ID,
      // The dev server's own issue badge (a server warning shows it) is no part of the product either.
      // Content that changes with the day and with what other tests left behind (the home's
      // celebrations card) is marked and left out, so it cannot move the rest of the picture.
      '[data-sh-chrome] { visibility: hidden !important; } nextjs-portal, [data-e2e-volatile] { display: none !important; }',
    ],
  );
  try {
    // A dialog or a side sheet is fixed to the window, not to the page: with one open, the picture is the
    // window (the frame hidden), so its title bar is not cut off by the edge of the content region.
    const overlay = await page
      .getByRole('dialog')
      .first()
      .isVisible()
      .catch(() => false);
    if (overlay) await check(page).toHaveScreenshot(name, { fullPage: false, mask, ...limit });
    else await check(main).toHaveScreenshot(name, { mask, ...limit });
  } finally {
    // Taking a picture of an element scrolls it into view; back at the top, whatever the pointer rests on
    // is what it rested on before (a hovered link changes colour, and the next accessibility check sees it).
    await page.evaluate((id) => {
      document.getElementById(id)?.remove();
      window.scrollTo(0, 0);
    }, HIDE_CHROME_ID);
  }
}
