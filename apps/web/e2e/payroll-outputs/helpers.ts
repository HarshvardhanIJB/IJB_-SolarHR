import type { Browser, BrowserContext, Page } from '@playwright/test';
import { expect } from '../auth/fixtures';

export { fitViewportToPage, open, tabTo, expectIndianGrouping } from '../payroll/helpers';

/**
 * A raw translation key, an engine line code, a layout field name or a ledger key on screen is a
 * defect: everything a person reads is in words.
 */
export async function expectNoRawKeys(page: Page, name: string) {
  const text = await page.evaluate(() => {
    const clone = document.body.cloneNode(true) as HTMLElement;
    clone.querySelectorAll('script, style, noscript, textarea, input').forEach((n) => n.remove());
    return clone.innerText ?? clone.textContent ?? '';
  });
  const keys = text.match(
    /\b(payrollOutputs|payrollRun|payroll|errors)\.[A-Za-z_]+(\.[A-Za-z_]+)*/g,
  );
  expect(keys ?? [], `${name}: raw keys on screen`).toEqual([]);
  const codes = text.match(
    /\b(earning|oneoff|arrears|pf|pt|esi|lwf|tds|payable|late_loss_of_pay|net_payable|held_release)[.:_][A-Za-z0-9_.:]+/g,
  );
  expect(codes ?? [], `${name}: engine line codes on screen`).toEqual([]);
  const fields = text.match(
    /\b(beneficiaryName|accountNumber|debitAccount|valueDate|bankName|accountType|splitSameBank|fileExtension|statusMap)\b/g,
  );
  expect(fields ?? [], `${name}: layout field names on screen`).toEqual([]);
  const snake = text.match(/\b[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)+\b/g);
  expect(snake ?? [], `${name}: snake_case names on screen`).toEqual([]);
}

/** A session with its own browser context, signed in from a saved state. */
export async function session(
  browser: Browser,
  baseURL: string,
  state: string,
  size = { width: 1440, height: 900 },
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({
    baseURL,
    storageState: state,
    viewport: size,
    reducedMotion: 'reduce',
    locale: 'en-GB',
    acceptDownloads: true,
  });
  return { context, page: await context.newPage() };
}
