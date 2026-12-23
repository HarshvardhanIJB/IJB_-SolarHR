import {
  collectErrors,
  expect,
  expectNoAxeViolations,
  setTheme,
  settle,
  test,
} from '../auth/fixtures';
import { DATE_TEXT, expectScreen } from '../shared/screen';
import { ASHA_STATE, DESK_STATE, HR_STATE } from './env';

/*
 * The screens in light and dark at the project's width (1440 and 360): the person's own cases, the form
 * to ask, the FAQ, the confidential area and the wizard that raises a complaint, then the help desk queue
 * and the settings an administrator reads. WCAG 2.2 AA with no violations, no raw translation or code on
 * screen, no horizontal scroll, the words of each screen asserted, and a picture of each (taken in a
 * machine slot on the laptop; GitHub does not compare pictures). These
 * checks only read; the flow project changes data afterwards.
 */

interface Screen {
  name: string;
  state: string;
  path: string;
  words: (string | RegExp)[];
}

const screens: Screen[] = [
  {
    name: 'my cases',
    state: ASHA_STATE,
    path: '/staff/help',
    words: ['Help', 'Ask HR', 'Something confidential?', 'Raise a confidential complaint'],
  },
  {
    name: 'ask',
    state: ASHA_STATE,
    path: '/staff/help/new',
    words: ['What is it about?', 'In a few words', 'Tell us more'],
  },
  {
    name: 'faq',
    state: ASHA_STATE,
    path: '/staff/help/faq',
    words: ['FAQ', 'Answers HR has already written.'],
  },
  {
    name: 'confidential',
    state: ASHA_STATE,
    path: '/staff/confidential',
    words: ['Confidential', 'Who can read these', 'Raise a complaint'],
  },
  {
    name: 'wizard',
    state: ASHA_STATE,
    path: '/staff/confidential/new',
    words: ['What would you like to raise?', 'What it is', 'Who it concerns', 'Who will read it'],
  },
  {
    name: 'queue',
    state: DESK_STATE,
    path: '/staff/help/queue',
    words: ['Help desk', 'The cases you may work, oldest first.'],
  },
  {
    name: 'categories',
    state: HR_STATE,
    path: '/staff/settings/help',
    words: ['Help categories', 'Sensitive categories'],
  },
];

test.describe.configure({ mode: 'parallel' });

for (const theme of ['light', 'dark'] as const) {
  for (const screen of screens) {
    test.describe(`${screen.name} (${theme})`, () => {
      test.use({ storageState: screen.state });
      test('shows its words, has no accessibility violations, no raw key and no horizontal scroll', async ({
        page,
      }, info) => {
        test.setTimeout(120_000);
        await setTheme(page, theme);
        await page.goto(screen.path);
        for (const word of screen.words) {
          // Inside the page's own region: the phone's navigation sheet holds the same words, hidden.
          await expect(page.locator('main#main').getByText(word).first()).toBeVisible();
        }
        await settle(page);
        // The dev server's own issue badge is not part of the product.
        await page.addStyleTag({ content: 'nextjs-portal { display: none !important; }' });
        const name = `${screen.name} ${theme} ${info.project.name}`;
        await expectNoAxeViolations(page, name);
        const text = await page.evaluate(() => document.body.innerText);
        expect(
          text.match(/\b(helpdesk|errors|confidential)\.[A-Za-z_]+(\.[A-Za-z_]+)*/g) ?? [],
          name,
        ).toEqual([]);
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth,
        );
        expect(overflow, name).toBeLessThanOrEqual(0);
        // The time left on a target moves with the clock; the rest of the page is the picture.
        await expectScreen(page, `${screen.name}-${theme}.png`, {
          fixedText: DATE_TEXT,
          mask: [page.locator('[data-testid="target-text"]')],
        });
      });
    });
  }
}

test.describe('no console errors', () => {
  test.use({ storageState: ASHA_STATE });
  test('the help and confidential screens load without errors', async ({ page }) => {
    test.setTimeout(120_000);
    const errors = collectErrors(page);
    for (const path of [
      '/staff/help',
      '/staff/help/new',
      '/staff/help/faq',
      '/staff/confidential',
      '/staff/confidential/new',
    ]) {
      await page.goto(path);
      await settle(page);
    }
    expect(
      errors.filter(
        (e) =>
          !/favicon|Failed to load resource: the server responded with a status of 40[34]/.test(e),
      ),
    ).toEqual([]);
  });
});
