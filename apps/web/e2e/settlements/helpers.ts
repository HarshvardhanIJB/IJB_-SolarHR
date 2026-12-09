import type { Page } from '@playwright/test';
import { expect } from '../auth/fixtures';

export { fitViewportToPage, open, tabTo, expectIndianGrouping, session } from '../payroll/helpers';

/** A raw translation key or a line code on screen is a defect (formula traces, in monospace, are left out). */
export async function expectNoRawKeys(page: Page, name: string) {
  const text = await page.evaluate(() => {
    const clone = document.body.cloneNode(true) as HTMLElement;
    clone
      .querySelectorAll('script, style, noscript, textarea, input, .font-mono')
      .forEach((n) => n.remove());
    return clone.innerText ?? clone.textContent ?? '';
  });
  const keys = text.match(
    /\b(settlements|settlement|payrollRun|errors)\.[A-Za-z_]+(\.[A-Za-z_]+)*/g,
  );
  expect(keys ?? [], `${name}: raw keys on screen`).toEqual([]);
  const codes = text.match(/\b(oneoff|recovery|pf|esi|pt|lwf|tds)\.[A-Za-z0-9_.:]+/g);
  expect(codes ?? [], `${name}: line codes on screen`).toEqual([]);
  const snake = text.match(/\b[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)+\b/g);
  expect(snake ?? [], `${name}: snake_case names on screen`).toEqual([]);
}
