import { expect, expectNoAxeViolations, setTheme, settle, test } from '../auth/fixtures';
import { ACCOUNTS_STATE, CUSTODIAN_STATE } from './env';
import { readIds } from './support';

/*
 * The screens in light and dark at the project's width (1440 and 360 px): words and amounts on
 * screen, WCAG 2.2 AA with no violations, no raw key and no horizontal scroll. They only read.
 */

interface Screen {
  name: string;
  state: string;
  path: (floatId: string) => string;
  words: (string | RegExp)[];
}

const screens: Screen[] = [
  {
    name: 'floats',
    state: CUSTODIAN_STATE,
    path: () => '/staff/petty-cash',
    words: ['Petty cash', /EPS1 site office/, '₹9,150.00', 'Voucher register'],
  },
  {
    name: 'float',
    state: CUSTODIAN_STATE,
    path: (id) => `/staff/petty-cash/${id}`,
    words: [
      'New voucher',
      'Close the day',
      'Opening balance',
      'Closing balance',
      'Demo Stationers',
      '₹9,150.00',
    ],
  },
  {
    name: 'new voucher',
    state: CUSTODIAN_STATE,
    path: (id) => `/staff/petty-cash/${id}/new`,
    words: ['New voucher', 'Expense category', 'Add the bill', 'Post voucher'],
  },
  {
    name: 'close',
    state: CUSTODIAN_STATE,
    path: (id) => `/staff/petty-cash/${id}/close`,
    words: ['Close the day', 'Book balance', 'Difference', '₹500 notes and coins'],
  },
  {
    name: 'register',
    state: ACCOUNTS_STATE,
    path: () => '/staff/petty-cash/register',
    words: ['Voucher register', 'Demo Stationers', /EPS1\/\d\d-\d\d\/0002/],
  },
  {
    name: 'limits',
    state: ACCOUNTS_STATE,
    path: () => '/staff/petty-cash/settings',
    words: ['Petty cash limits', '₹5,000.00', /Unverified: your CA confirms it/],
  },
];

test.describe.configure({ mode: 'parallel' });

for (const theme of ['light', 'dark'] as const) {
  for (const screen of screens) {
    test.describe(`${screen.name} (${theme})`, () => {
      test.use({ storageState: screen.state });
      test('shows its words, with no accessibility violation, raw key or sideways scroll', async ({
        page,
      }, info) => {
        test.setTimeout(120_000);
        await setTheme(page, theme);
        await page.goto(screen.path(readIds().screensFloat));
        for (const word of screen.words) {
          await expect(page.locator('main#main').getByText(word).first()).toBeVisible();
        }
        await settle(page);
        // The dev server's own issue badge is not part of the product.
        await page.addStyleTag({ content: 'nextjs-portal { display: none !important; }' });
        const name = `${screen.name} ${theme} ${info.project.name}`;
        await expectNoAxeViolations(page, name);
        const text = await page.evaluate(() => document.body.innerText);
        expect(text.match(/\b(pettyCash|errors)\.[A-Za-z_]+(\.[A-Za-z_]+)*/g) ?? [], name).toEqual(
          [],
        );
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth,
        );
        expect(overflow, name).toBeLessThanOrEqual(0);
      });
    });
  }
}
