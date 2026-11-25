import type { Page } from '@playwright/test';
import { expect } from '../auth/fixtures';

export {
  expectIndianGrouping,
  fitViewportToPage,
  open,
  session,
  tabTo,
} from '../payroll-outputs/helpers';

/** A raw translation key, a status or flag code or a snake_case name on screen is a defect: everything a person reads is in words. */
export async function expectNoRawKeys(page: Page, name: string) {
  const text = await page.evaluate(() => {
    const clone = document.body.cloneNode(true) as HTMLElement;
    // A code a person types in the settings (LOCAL_TRAVEL) is data, not a key: its cells are marked.
    clone
      .querySelectorAll('script, style, noscript, textarea, input, [data-code]')
      .forEach((n) => n.remove());
    return clone.innerText ?? clone.textContent ?? '';
  });
  const keys = text.match(/\b(expenses|errors|home|approvals)\.[A-Za-z_]+(\.[A-Za-z_]+)*/g);
  expect(keys ?? [], `${name}: raw keys on screen`).toEqual([]);
  const codes = text.match(
    /\b(LOCAL_TRAVEL|MEALS|LODGING|FUEL|COMMS|OFFICE|MEDICAL|credit:[a-z_]+|over_bill_limit|file_missing|sent_back)\b/g,
  );
  expect(codes ?? [], `${name}: codes on screen`).toEqual([]);
  const snake = text.match(/\b[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)+\b/g);
  expect(snake ?? [], `${name}: snake_case names on screen`).toEqual([]);
}
