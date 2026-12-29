import { readFileSync } from 'node:fs';
import {
  collectErrors,
  expect,
  expectNoAxeViolations,
  setTheme,
  settle,
  test,
  type Page,
} from '../auth/fixtures';
import { DATE_TEXT, expectPickedDate, expectScreen } from '../shared/screen';
import { CHETAN_STATE, IDS_FILE, MAKER_STATE, PEOPLE, VERIFIER_STATE } from './env';
import { expectIndianGrouping, expectNoRawKeys, fitViewportToPage } from './helpers';
import type { FnfIds } from './support';

/*
 * Every settlement, bonus and gratuity screen in light and dark, at the project's width (1440 and
 * 360): WCAG 2.2 AA with no violations, no raw translation key or line code on screen, Indian digit
 * grouping, no horizontal scroll and a picture of the main region (e2e/shared/screen.ts). The data is
 * this package's own invented entity and team (setup.spec.ts); the server's clock is fixed on
 * Wednesday 28 October 2026. The trail's times are the real instants the setup ran, so they are masked.
 * These checks only read.
 */

const ids = (): FnfIds => JSON.parse(readFileSync(IDS_FILE, 'utf8'));
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

interface Screen {
  name: string;
  /** The picture shows a date picker with a chosen day. */
  picker?: boolean;
  state: string;
  path: () => string;
  prepare: (page: Page) => Promise<void>;
  mask?: (page: Page) => ReturnType<Page['locator']>[];
}

/** "₹2,66,247", "−₹56,908.50" → paise (the screen shows paise only when there are some). */
function paise(text: string): bigint {
  const m = /(−|-)?₹([\d,]+)(?:\.(\d{2}))?/.exec(text);
  if (!m) throw new Error(`No amount in "${text}"`);
  const v = BigInt(m[2]!.replaceAll(',', '')) * 100n + BigInt(m[3] ?? '0');
  return m[1] ? -v : v;
}

/** The totals card adds up: payable = paid now + held; net = payable − recoverable (sign on the label). */
async function totalsAddUp(page: Page) {
  const amount = async (id: string) => paise(await page.getByTestId(id).locator('dd').innerText());
  const paidNow = await amount('total-paid-now');
  const held = await amount('total-held');
  const payable = await amount('total-payable');
  const recoverable = await amount('total-recoverable');
  const net = await amount('net');
  const negative = (await page.getByTestId('net').getAttribute('data-negative')) === 'true';
  expect(payable).toBe(paidNow + held);
  expect(negative ? -net : net).toBe(payable - recoverable);
  return { paidNow, held, payable, recoverable, net, negative };
}

/*
 * Headline figures, worked out by hand from the setup (support.ts) and the invented demo data:
 * monthly pay = annual / 12 (Chetan ₹9,60,000 → ₹80,000; Bala ₹8,40,000 → ₹70,000; Dev ₹6,00,000 →
 * ₹50,000); basic = 50 % of that; basic is prorated by calendar days and rounded to the rupee (demo
 * payroll policy). Demo settlement policy: notice pay = round_rupee(monthly gross × days / days in
 * the month); ex-gratia = round_rupee(the year's bonus wages × 8.33 %), each month above the
 * ₹21,000 eligibility wage counted at the ₹7,000 calculation ceiling.
 */
const FIGURES = {
  // Chetan left 18 Sep (18 of 30 days): basic 40,000 × 18 / 30 = 24,000.
  chetanBasic: '₹24,000',
  // Ex-gratia: August and September: 2 × 7,000 = 14,000 × 8.33 % = 1,166.20 → ₹1,166.
  chetanExGratia: '₹1,166',
  // The laptop recovery typed in the setup.
  chetanLaptop: '₹25,000',
  // Bala left 23 Oct (23 of 31 days): basic 35,000 × 23 / 31 = 25,967.74 → ₹25,968.
  // Ex-gratia: August, September, October: 3 × 7,000 = 21,000 × 8.33 % = 1,749.30 → ₹1,749.
  balaBasic: '₹25,968',
  balaExGratia: '₹1,749',
  // Dev was terminated 23 Oct, no notice given of his 30 days: 50,000 × 30 / 31 = 48,387.10 →
  // ₹48,387. Basic 25,000 × 23 / 31 = 18,548.39 → ₹18,548. Ex-gratia as Bala's (3 months).
  devNoticePay: '₹48,387',
  devBasic: '₹18,548',
  devExGratia: '₹1,749',
  // Asha, revised to ₹3,00,000 a year from 1 Aug, is eligible: her Code wages stay under ₹21,000, so
  // August and September each count ₹7,000: 14,000 × 8.33 % = 1,166.20 → ₹1,166 (over the minimum
  // bonus floor and the 30 days worked).
  ashaBonus: '₹1,166',
};

/** Figures open with a reason (logged on the server): give one, as a payroll reader would. */
async function reveal(page: Page, testId = 'reveal-figures') {
  await page.getByTestId(`${testId}-reason`).fill('Screen check of the settlement');
  await page.getByTestId(`${testId}-show`).click();
}

/** Only this package's own legal entity in a picture. */
async function mine(page: Page) {
  const combo = page.getByRole('combobox', { name: 'Legal entity' }).first();
  await combo.click();
  await page.getByRole('option', { name: new RegExp(escape(ids().entityName)) }).click();
}

const screens: Screen[] = [
  {
    name: 'settlements-list',
    state: MAKER_STATE,
    path: () => '/staff/payroll/settlements',
    prepare: async (page) => {
      await expect(page.getByTestId('settlement-row')).toHaveCount(2);
      const bala = page.getByTestId('settlement-row').filter({ hasText: PEOPLE.bala });
      const dev = page.getByTestId('settlement-row').filter({ hasText: PEOPLE.dev });
      // Both left on Friday 23 Oct: pay by Monday 26 Oct (two working days, Sunday off); today is 28 Oct.
      await expect(bala).toHaveAttribute('data-status', 'draft');
      await expect(bala).toHaveAttribute('data-deadline', 'overdue');
      await expect(bala).toContainText('Resignation');
      await expect(bala).toContainText('Draft');
      await expect(bala).toContainText('23 Oct 2026');
      await expect(bala).toContainText('Overdue');
      await expect(dev).toHaveAttribute('data-status', 'verifying');
      await expect(dev).toHaveAttribute('data-deadline', 'overdue');
      await expect(dev).toContainText('Termination by the company');
      await expect(dev).toContainText('Being checked');
      // The list never shows an amount.
      await expect(page.getByTestId('settlements')).not.toContainText('₹');
    },
  },
  {
    name: 'settlements-all',
    state: MAKER_STATE,
    path: () => '/staff/payroll/settlements',
    prepare: async (page) => {
      await page.getByRole('radio', { name: 'All' }).click();
      await expect(page.getByTestId('settlement-row')).toHaveCount(3);
      const chetan = page.getByTestId('settlement-row').filter({ hasText: PEOPLE.chetan });
      // Left 18 Sep, due 21 Sep, paid with the September run on 30 Sep: late.
      await expect(chetan).toHaveAttribute('data-deadline', 'paid_late');
      await expect(chetan).toHaveAttribute('data-status', 'paid');
      await expect(chetan).toContainText(/18 Sept? 2026/);
      await expect(chetan).toContainText('Paid late');
      await expect(page.getByTestId('settlements')).not.toContainText('₹');
    },
  },
  {
    name: 'settlement-paid',
    state: MAKER_STATE,
    path: () => `/staff/payroll/settlements/${ids().settlements.chetan}`,
    prepare: async (page) => {
      await expect(page.getByTestId('stage-bar')).toHaveAttribute('data-status', 'paid');
      // Masked until a reason is given.
      await expect(page.getByTestId('figures')).toHaveCount(0);
      await expect(page.getByTestId('recoveries')).toContainText('Hidden');
      await reveal(page);
      await expect(page.getByTestId('totals')).toBeVisible();
      const facts = page.getByTestId('facts');
      await expect(facts).toContainText(/18 Sept? 2026/);
      await expect(facts).toContainText(/21 Sept? 2026/);
      await expect(facts).toContainText('30 of 60 days served');
      await expect(facts).toContainText(/30 Sept? 2026/);
      const recoveries = page.getByTestId('group-recoveries');
      await expect(recoveries).toContainText('Notice not served: 30 days');
      await expect(page.getByTestId('group-settlement')).toContainText(
        'Ex-gratia (company policy)',
      );
      await expect(page.getByTestId('group-settlement')).toContainText(FIGURES.chetanExGratia);
      await expect(page.getByTestId('group-final')).toContainText(FIGURES.chetanBasic);
      // The laptop is above the deduction limit: nothing of it is deducted (no line); it is listed
      // with its amount on the recoveries card and counts in the amount recoverable from him.
      const typed = page
        .getByTestId('recovery-row')
        .filter({ hasText: 'Site laptop not returned' });
      await expect(typed).toContainText(FIGURES.chetanLaptop);
      // He owes more than his final pay: the net is shown as an amount recoverable from him.
      const totals = await totalsAddUp(page);
      expect(totals.negative).toBe(true);
      await expect(page.getByTestId('net')).toContainText(
        `Amount recoverable from ${PEOPLE.chetan}`,
      );
      // Staff download the statement with the reason they gave for the figures.
      await expect(page.getByTestId('statement-download')).toBeEnabled();
    },
    mask: (page) => [page.getByTestId('trail')],
  },
  {
    name: 'settlement-explain',
    state: MAKER_STATE,
    path: () => `/staff/payroll/settlements/${ids().settlements.chetan}`,
    prepare: async (page) => {
      await reveal(page);
      const line = page
        .getByTestId('group-recoveries')
        .getByTestId('line')
        .filter({ hasText: 'Notice not served' });
      await line.getByTestId('line-toggle').click();
      const detail = line.getByTestId('line-detail');
      // The working: required, served and unserved days, then the policy's formula on a full month.
      await expect(detail).toContainText('required_days = 60');
      await expect(detail).toContainText('served_days = 30');
      await expect(detail).toContainText('shortfall_days = 30');
      await expect(detail).toContainText('gross * days / month_days');
    },
    mask: (page) => [page.getByTestId('trail')],
  },
  {
    name: 'settlement-draft',
    state: MAKER_STATE,
    path: () => `/staff/payroll/settlements/${ids().settlements.bala}`,
    prepare: async (page) => {
      await expect(page.getByTestId('stage-bar')).toHaveAttribute('data-status', 'draft');
      await expect(page.getByTestId('next-action')).toHaveAttribute('data-action', 'prepare');
      await expect(page.getByTestId('send')).toBeEnabled();
      await expect(page.getByTestId('recovery-add')).toBeVisible();
      await expect(page.getByTestId('facts')).toContainText('23 Oct 2026');
      await expect(page.getByTestId('facts')).toContainText('30 of 30 days served');
      await reveal(page);
      // Full notice served: nothing recovered for notice.
      await expect(page.getByTestId('figures')).not.toContainText('Notice not served');
      await expect(page.getByTestId('group-final')).toContainText(FIGURES.balaBasic);
      await expect(page.getByTestId('group-settlement')).toContainText(FIGURES.balaExGratia);
      const totals = await totalsAddUp(page);
      expect(totals.negative).toBe(false);
      await expect(page.getByTestId('net')).toContainText('Net position');
    },
    mask: (page) => [page.getByTestId('trail')],
  },
  {
    name: 'settlement-checking',
    state: VERIFIER_STATE,
    path: () => `/staff/payroll/settlements/${ids().settlements.dev}`,
    prepare: async (page) => {
      await expect(page.getByTestId('next-action')).toHaveAttribute('data-action', 'verify');
      await expect(page.getByTestId('verify')).toBeVisible();
      await expect(page.getByTestId('stage-bar')).toHaveAttribute('data-status', 'verifying');
      // Terminated with no notice given: 30 days' notice pay.
      await expect(page.getByTestId('facts')).toContainText('0 of 30 days served');
      await reveal(page);
      await expect(page.getByTestId('group-settlement')).toContainText('Notice pay: 30 days');
      await expect(page.getByTestId('group-settlement')).toContainText(FIGURES.devNoticePay);
      await expect(page.getByTestId('group-settlement')).toContainText(FIGURES.devExGratia);
      await expect(page.getByTestId('group-final')).toContainText(FIGURES.devBasic);
      // His August pay was held: it is part of what is payable.
      await expect(page.getByTestId('group-held')).toContainText('August');
      const totals = await totalsAddUp(page);
      expect(totals.held).toBeGreaterThan(0n);
      expect(totals.negative).toBe(false);
    },
    mask: (page) => [page.getByTestId('trail')],
  },
  {
    name: 'start-settlement',
    picker: true,
    state: MAKER_STATE,
    path: () => '/staff/payroll/settlements',
    prepare: async (page) => {
      await page.getByTestId('start-settlement').click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();
      // The last working day starts at the server's date (28 Oct 2026), never the browser's.
      await expect(dialog).toContainText('28 Oct 2026');
      for (const label of ['Last working day', 'Person', 'Why the employment ends'])
        await expect(dialog).toContainText(label);
    },
  },
  {
    name: 'bonus-runs',
    state: MAKER_STATE,
    path: () => '/staff/payroll/bonus',
    prepare: async (page) => {
      await expect(page.getByTestId('bonus-run-row')).toHaveCount(1);
      const row = page.getByTestId('bonus-run-row');
      await expect(row).toContainText('2026');
      await expect(row).toContainText('2027');
      // Asha is the one person eligible for statutory bonus; paid with April's salary.
      await expect(row).toContainText('1 eligible');
      await expect(row).toContainText('April 2027');
    },
  },
  {
    name: 'bonus-run',
    state: MAKER_STATE,
    path: () => `/staff/payroll/bonus/${ids().bonusRunId}`,
    prepare: async (page) => {
      await expect(page.getByTestId('bonus-register')).toBeVisible();
      // Nothing changed since it was computed: no "compute again" banner (its fingerprint once
      // depended on the order the database returned people in, and the banner came and went).
      await expect(page.getByTestId('bonus-stale')).toHaveCount(0);
      // Each person's figures are hidden until a reason is given.
      await expect(page.getByTestId('bonus-register')).toContainText('Hidden');
      await reveal(page, 'reveal-bonus');
      await expect(page.getByTestId('bonus-register')).not.toContainText('Hidden');
      // Asha is eligible for statutory bonus (worked out above).
      const asha = page.getByTestId('register-row').filter({ hasText: PEOPLE.asha });
      await expect(asha).toHaveAttribute('data-outcome', 'eligible');
      await expect(asha).toContainText(FIGURES.ashaBonus);
      const chetan = page.getByTestId('register-row').filter({ hasText: PEOPLE.chetan });
      // His pro-rata bonus was paid in his settlement.
      await expect(chetan).toHaveAttribute('data-outcome', 'excluded');
      await expect(chetan).toContainText('Not eligible');
      // The rest of the invented team earns above the eligibility wage: ex-gratia only.
      const others = page
        .getByTestId('register-row')
        .filter({ hasNotText: PEOPLE.chetan })
        .filter({ hasNotText: PEOPLE.asha });
      expect(await others.count()).toBeGreaterThan(0);
      for (const row of await others.all())
        await expect(row).toHaveAttribute('data-outcome', /ex_gratia|excluded/);
      await expect(
        page.locator('[data-testid="register-row"][data-outcome="eligible"]'),
      ).toHaveCount(1);
      // The statutory bonus total is Asha's alone; ex-gratia on its own tile.
      await expect(page.getByTestId('bonus-totals')).toContainText('Statutory bonus');
      await expect(page.getByTestId('bonus-totals')).toContainText(FIGURES.ashaBonus);
      await expect(page.getByTestId('bonus-totals')).toContainText('Ex-gratia');
    },
  },
  {
    name: 'gratuity',
    picker: true,
    state: MAKER_STATE,
    path: () => '/staff/payroll/gratuity',
    prepare: async (page) => {
      await mine(page);
      await expect(page.getByTestId('gratuity-row').first()).toBeVisible();
      // On 28 Oct: Chetan (left 18 Sep), Bala and Dev (23 Oct) are gone; the other four are listed.
      for (const gone of [PEOPLE.chetan, PEOPLE.bala, PEOPLE.dev])
        await expect(page.getByTestId('gratuity-table')).not.toContainText(gone);
      await expect(page.getByTestId('gratuity-row')).toHaveCount(4);
      await expect(page.getByTestId('gratuity-totals')).toContainText('4');
      // Each person's wage and liability stay hidden until a reason is given.
      await expect(page.getByTestId('reveal-gratuity')).toBeVisible();
      await expect(page.getByTestId('gratuity-table')).toContainText('Hidden');
      await expect(page.getByTestId('accrual-row').first()).toBeVisible();
      await expect(page.getByTestId('accrual-row').first()).toContainText('2026');
    },
  },
  {
    name: 'my-statement',
    state: CHETAN_STATE,
    path: () => '/staff/me/payslips',
    prepare: async (page) => {
      await expect(page.getByTestId('my-statement')).toHaveCount(1);
      await expect(page.getByTestId('my-statement')).toContainText(/18 Sept? 2026/);
      await expect(page.getByTestId('my-statement')).toContainText(/30 Sept? 2026/);
      // The block shows dates only, never an amount.
      await expect(page.getByTestId('my-statements')).not.toContainText('₹');
      await expect(page.getByTestId('my-statement-download')).toBeEnabled();
    },
  },
];

test.describe.configure({ mode: 'parallel' });

for (const theme of ['light', 'dark'] as const) {
  for (const screen of screens) {
    test.describe(`${screen.name} (${theme})`, () => {
      test.use({ storageState: screen.state });
      test('looks right, has no accessibility violations, no raw key and no horizontal scroll', async ({
        page,
      }, info) => {
        const phone = info.project.name.endsWith('phone');
        test.setTimeout(120_000);
        await setTheme(page, theme);
        await page.goto(screen.path());
        await screen.prepare(page);
        await settle(page);
        await page.addStyleTag({ content: 'nextjs-portal { display: none !important; }' });
        const name = `${screen.name} ${theme} ${info.project.name}`;
        // The screen at rest, from the top. A step that scrolled (opening a line) leaves another line's
        // button part-way under the sticky top bar, as it is for a person scrolling past it, and the
        // target-size rule counts only what is uncovered. Back at the top the bar's title has left.
        await page.evaluate(() => window.scrollTo(0, 0));
        await expect(page.locator('header[data-sh-chrome] p[aria-hidden="true"]')).toHaveCount(0);
        await expectNoAxeViolations(page, name);
        await expectNoRawKeys(page, name);
        await expectIndianGrouping(page, name);
        if (phone) await fitViewportToPage(page);
        else {
          await page.evaluate(() => window.scrollTo(0, 0));
          await page.waitForFunction(
            () => !document.querySelector('p.truncate.text-headline[aria-hidden="true"]'),
          );
        }
        if (screen.picker) await expectPickedDate(page);
        await expectScreen(page, `${screen.name}-${theme}.png`, {
          ...(screen.mask ? { mask: screen.mask(page) } : {}),
          fixedText: DATE_TEXT,
        });
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth,
        );
        expect(overflow).toBeLessThanOrEqual(0);
      });
    });
  }
}

test.describe('no console errors', () => {
  test.use({ storageState: MAKER_STATE });
  test('the settlement, bonus and gratuity pages log no errors', async ({ page }, info) => {
    test.skip(info.project.name.endsWith('phone'), 'desktop project only');
    test.setTimeout(120_000);
    const errors = collectErrors(page);
    for (const path of [
      '/staff/payroll/settlements',
      `/staff/payroll/settlements/${ids().settlements.chetan}`,
      '/staff/payroll/bonus',
      `/staff/payroll/bonus/${ids().bonusRunId}`,
      '/staff/payroll/gratuity',
    ]) {
      await page.goto(path);
      await settle(page);
      expect(errors, path).toEqual([]);
    }
  });
});
