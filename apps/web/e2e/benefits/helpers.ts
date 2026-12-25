import type { Page } from '@playwright/test';
import { expect } from '../auth/fixtures';

export { expectIndianGrouping, fitViewportToPage, open, session } from '../payroll-outputs/helpers';

/** A raw translation key or a snake_case name on screen is a defect: everything a person reads is in words. */
export async function expectNoRawKeys(page: Page, name: string) {
  const text = await page.evaluate(() => {
    const clone = document.body.cloneNode(true) as HTMLElement;
    clone.querySelectorAll('script, style, noscript, textarea, input').forEach((n) => n.remove());
    return clone.innerText ?? clone.textContent ?? '';
  });
  const keys = text.match(/\b(benefits|errors|home|approvals)\.[A-Za-z_]+(\.[A-Za-z_]+)*/g);
  expect(keys ?? [], `${name}: raw keys on screen`).toEqual([]);
  const snake = text.match(/\b[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)+\b/g);
  expect(snake ?? [], `${name}: snake_case names on screen`).toEqual([]);
}

/** Nothing sticks out of the window sideways. */
export async function expectNoSidewaysScroll(page: Page, name: string) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow, `${name}: horizontal scroll`).toBeLessThanOrEqual(0);
}
