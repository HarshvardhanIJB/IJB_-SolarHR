import { expectNoAxeViolations, expect, setTheme, settle, test } from '../auth/fixtures';
import { expectDayFirst } from '../shared/screen';
import { ASHA_STATE, HR_STATE, LEAD_STATE, STORY } from './env';
import { readIds } from './support';

/*
 * Every learning screen in light and dark at the project's width (1440 and 360): its words, WCAG 2.2
 * AA with no violations, no raw translation key on screen, no horizontal scroll, dates day first.
 * These checks only read; the flow project changes data afterwards. No pictures are taken.
 */

interface Screen {
  name: string;
  state: string;
  path: () => string;
  words: string[];
}

const screens: Screen[] = [
  {
    name: 'my learning',
    state: ASHA_STATE,
    path: () => '/staff/learning',
    words: ['My learning', 'To do', STORY.heightChecks, STORY.ladder, 'My certificates'],
  },
  {
    name: 'catalogue',
    state: ASHA_STATE,
    path: () => '/staff/learning/catalogue',
    words: ['Catalogue', STORY.ladder, 'Has an assessment'],
  },
  {
    name: 'course',
    state: ASHA_STATE,
    path: () => `/staff/learning/courses/${readIds().trainings.ladder}`,
    words: [STORY.ladder, STORY.item, 'Assessment', 'Start'],
  },
  {
    name: 'calendar',
    state: ASHA_STATE,
    path: () => '/staff/learning/calendar',
    words: ['Training calendar', STORY.heightChecks],
  },
  {
    name: 'session',
    state: LEAD_STATE,
    path: () => `/staff/learning/sessions/${readIds().sessions.asha}`,
    words: [STORY.heightChecks, 'Who is booked', 'Asha Pillai', STORY.place],
  },
  {
    name: 'tracking',
    state: LEAD_STATE,
    path: () => '/staff/learning/tracking',
    words: ['Training tracking', 'Export to Excel', 'Asha Pillai', STORY.heightChecks],
  },
  {
    name: 'certificates',
    state: LEAD_STATE,
    path: () => '/staff/learning/certifications',
    words: ['Certificates', 'Expired, expiring and missing', 'Missing', 'Working at height'],
  },
  {
    name: 'matrix',
    state: LEAD_STATE,
    path: () => '/staff/learning/matrix',
    words: ['Skill matrix', 'Working at height', 'Needed'],
  },
  {
    name: 'person',
    state: LEAD_STATE,
    path: () => `/staff/learning/people/${readIds().persons.asha}`,
    words: ['Asha Pillai', 'Training, certificates and skills', 'Confirmed'],
  },
  {
    name: 'set-up',
    state: HR_STATE,
    path: () => '/staff/settings/learning',
    words: ['Learning set-up', 'Trainings', 'Rules', STORY.ladder],
  },
  {
    name: 'training set-up',
    state: HR_STATE,
    path: () => `/staff/settings/learning/trainings/${readIds().trainings.ladder}`,
    words: [STORY.ladder, 'Add content', 'Pass mark (percent)', STORY.question1],
  },
];

test.describe.configure({ mode: 'parallel' });

for (const theme of ['light', 'dark'] as const) {
  for (const screen of screens) {
    test.describe(`${screen.name} (${theme})`, () => {
      test.use({ storageState: screen.state });
      test('shows its words, passes axe, shows no raw key and does not scroll sideways', async ({
        page,
      }, info) => {
        test.setTimeout(120_000);
        await setTheme(page, theme);
        await page.goto(screen.path());
        for (const word of screen.words) {
          // Inside the page's own region: the phone's navigation sheet holds the same words, hidden.
          await expect(
            page.locator('main#main').getByText(word).locator('visible=true').first(),
          ).toBeVisible();
        }
        await settle(page);
        await page.addStyleTag({ content: 'nextjs-portal { display: none !important; }' });
        const name = `${screen.name} ${theme} ${info.project.name}`;
        await expectNoAxeViolations(page, name);
        await expectDayFirst(page, name);
        const text = await page.evaluate(() => document.body.innerText);
        expect(text.match(/\b(learning|errors)\.[A-Za-z_]+(\.[A-Za-z_]+)*/g) ?? [], name).toEqual(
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
