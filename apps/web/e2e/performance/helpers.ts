import type { Page } from '@playwright/test';
import { expect } from '../auth/fixtures';

export { open, session, tabTo } from '../payroll-outputs/helpers';

/** A raw translation key, a status code or a snake_case name on screen is a defect: everything a person reads is in words. */
export async function expectNoRawKeys(page: Page, name: string) {
  const text = await page.evaluate(() => {
    const clone = document.body.cloneNode(true) as HTMLElement;
    clone.querySelectorAll('script, style, noscript, textarea, input').forEach((n) => n.remove());
    return clone.innerText ?? clone.textContent ?? '';
  });
  const keys = text.match(
    /\b(performance|performanceGoals|performanceReviews|performanceCycles|performanceFeedback|errors|home|approvals)\.[A-Za-z_]+(\.[A-Za-z_]+)*/g,
  );
  expect(keys ?? [], `${name}: raw keys on screen`).toEqual([]);
  const codes = text.match(
    /\b(on_track|at_risk|off_track|manager_summary|self_achievements|peer_strengths|self_growth|peer_suggestions)\b/g,
  );
  expect(codes ?? [], `${name}: codes on screen`).toEqual([]);
  const snake = text.match(/\b[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)+\b/g);
  expect(snake ?? [], `${name}: snake_case names on screen`).toEqual([]);
}

/** The page never scrolls sideways (what overflows sits inside its own scroll area). */
export async function expectNoSidewaysScroll(page: Page, name: string) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  const wide = await page.evaluate(() =>
    [...document.querySelectorAll('body *')]
      .filter(
        (e) =>
          e.getBoundingClientRect().right > window.innerWidth + 0.5 &&
          !e.parentElement?.closest('[class*="overflow-x-auto"]'),
      )
      .slice(0, 6)
      .map((e) => `${e.tagName}.${String(e.className).slice(0, 90)}`),
  );
  expect(overflow, `${name}: ${JSON.stringify(wide)}`).toBeLessThanOrEqual(0);
}
