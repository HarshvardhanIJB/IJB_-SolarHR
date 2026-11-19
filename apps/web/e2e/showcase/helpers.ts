import type { Page } from '@playwright/test';

export type Theme = 'light' | 'dark';

/** Load a page with a theme preset in storage (the no-flash script applies it before paint). */
export async function open(page: Page, path: string, theme: Theme = 'light') {
  await page.addInitScript((t) => {
    try {
      localStorage.setItem('solarhr-theme', t);
    } catch {
      /* ignore */
    }
  }, theme);
  await page.goto(path);
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => document.fonts.ready);
  // Let reduced-motion fades (150 ms) and count-ups settle, then wait until no finite animation
  // is still running (a loaded machine can stretch a 150 ms fade past a fixed wait).
  await page.waitForTimeout(400);
  await page.waitForFunction(
    () =>
      document
        .getAnimations()
        .every((a) => a.playState !== 'running' || a.effect?.getTiming().iterations === Infinity),
    undefined,
    { timeout: 10_000 },
  );
}

/** Collect console errors (hydration, React warnings promoted to errors, failed requests). */
export function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(e.message));
  return errors;
}
