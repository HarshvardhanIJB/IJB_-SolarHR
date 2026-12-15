import { expect, hydrated, test, type Page } from '../auth/fixtures';
import { siteCookie } from './env';

// A tour of the demo after the release step's demo story: every demo sign-in opens the main areas
// of its work and finds invented data there (people, time, pay, hiring, money, things and records),
// never an empty screen. One screen per test. Runs only with `--project=demo` (its own database,
// made by the release step with the story on and its clock at the real date).
test.skip(!process.env.E2E_DEMO_BASE, 'The tour runs with --project=demo-tour');
// One screen at a time: every route compiles once on the dev server before the next is opened.
test.describe.configure({ mode: 'serial' });

const signInAs = async (page: Page, key: string) => {
  await page.goto('/staff/sign-in');
  await page.locator(`[data-demo-person="${key}"]`).click();
  await expect(page).toHaveURL(key === 'candidate' ? /\/candidate$/ : /\/staff$/);
  await hydrated(page);
};

test.beforeEach(async ({ context, baseURL }) => {
  await context.addCookies([siteCookie(baseURL!)]);
});

/** [sign-in, screen, text the story put there] */
const TOUR: [string, string, string | RegExp][] = [
  ['hradmin', '/staff/people', 'Pallavi Demo-Joshi'],
  ['hradmin', '/staff/approvals', 'Vivek Demo-Jadhav'],
  ['hradmin', '/staff/attendance/periods', /Closed/],
  ['hradmin', '/staff/payroll', /Paid/],
  ['hradmin', '/staff/payroll/settlements', 'Bharat Demo-Vaghela'],
  ['hradmin', '/staff/compliance', /Provident fund/i],
  ['hradmin', '/staff/expenses/claims', 'Courier and stationery for the office'],
  ['hradmin', '/staff/hiring/offers', 'Gaurav Demo-Bhatt'],
  ['hradmin', '/staff/joining', 'Nikhil Demo-Verma'],
  ['hradmin', '/staff/hiring/onboarding', 'Nikhil Demo-Verma'],
  ['hradmin', '/staff/people/probation', 'Mahesh Demo-Prajapati'],
  ['hradmin', '/staff/people/moves', 'Divya Demo-Pillai'],
  ['hradmin', '/staff/people/changes', 'Sameer Demo-Patil'],
  // The HR executive's scope is the Pune company: the Ahmedabad onboarding case is not theirs.
  ['hrexec', '/staff/people', 'Sameer Demo-Patil'],
  ['payroll', '/staff/payroll', /Locked/],
  ['payrollexec', '/staff/approvals', /bank file/i],
  ['manager', '/staff/approvals', 'Lakshmi Demo-Menon'],
  ['manager', '/staff/team', 'Sameer Demo-Patil'],
  ['director', '/staff/approvals', 'Gaurav Demo-Bhatt'],
  ['employee', '/staff/me/claims', 'Cab to the client office in Hinjewadi'],
  ['employee', '/staff/me/payslips', /20\d\d/],
  ['interviewer', '/staff/hiring/my-interviews', 'Chetan Demo-Ghosh'],
  ['itsupport', '/staff/assets/handovers', 'Sameer Demo-Patil'],
  ['officeadmin', '/staff/me/claims', 'Plants for the reception'],
  ['admin', '/staff/people', 'Tanvi Demo-Kale'],
];

for (const [key, path, text] of TOUR) {
  test(`${key} finds the story's data on ${path}`, async ({ page }) => {
    await signInAs(page, key);
    await page.goto(path);
    await hydrated(page);
    // Tables also render a copy for narrow screens: only a visible match counts.
    await expect(
      page.locator('main').getByText(text).filter({ visible: true }).first(),
    ).toBeVisible();
  });
}

test('candidate finds their application', async ({ page }) => {
  await signInAs(page, 'candidate');
  // The candidate's applications are listed on their own page, by the opening's title.
  await page.goto('/candidate/applications');
  await hydrated(page);
  await expect(
    page.locator('main').getByText('Quality Engineer').filter({ visible: true }).first(),
  ).toBeVisible();
});
