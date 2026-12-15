import { expect, hydrated, test, type Page } from '../auth/fixtures';
import { siteCookie } from './env';

// A tour of the demo after the release step's demo story: every demo sign-in opens the main areas
// of its work and finds invented data there (people, time, pay, hiring, money, things and records),
// never an empty screen. One screen per test. Runs only with `--project=demo` (its own database,
// made by the release step with the story on and its clock at the real date).
test.skip(!process.env.E2E_DEMO_BASE, 'The tour runs with --project=demo-tour');
// One screen after another in one worker (the project runs after `demo`, not beside it); a failed
// screen does not stop the rest, so one run shows every fault.
test.describe.configure({ mode: 'default' });

const signInAs = async (page: Page, key: string) => {
  await page.goto('/staff/sign-in');
  await page.locator(`[data-demo-person="${key}"]`).click();
  await expect(page).toHaveURL(key === 'candidate' ? /\/candidate$/ : /\/staff$/);
  await hydrated(page);
};

test.beforeEach(async ({ context, baseURL }) => {
  await context.addCookies([siteCookie(baseURL!)]);
});

/** [sign-in, screen, text the story put there, the view to choose first (a filter's option)] */
const TOUR: [string, string, string | RegExp, string?][] = [
  ['hradmin', '/staff/people', 'Pallavi Demo-Joshi'],
  ['hradmin', '/staff/approvals', 'Vivek Demo-Jadhav'],
  ['hradmin', '/staff/attendance/periods', /Closed/],
  ['hradmin', '/staff/payroll', /Paid/],
  // Bharat's settlement is paid: the screen opens on settlements in progress.
  ['hradmin', '/staff/payroll/settlements', 'Bharat Demo-Vaghela', 'All'],
  ['hradmin', '/staff/compliance', /Provident fund/i],
  ['hradmin', '/staff/expenses/claims', 'Courier and stationery for the office'],
  ['hradmin', '/staff/hiring/offers', 'Gaurav Demo-Bhatt'],
  ['hradmin', '/staff/joining', 'Nikhil Demo-Verma'],
  ['hradmin', '/staff/hiring/onboarding', 'Nikhil Demo-Verma'],
  ['hradmin', '/staff/people/probation', 'Mahesh Demo-Prajapati'],
  ['hradmin', '/staff/people/moves', 'Divya Demo-Pillai'],
  ['hradmin', '/staff/people/changes', 'Sameer Demo-Patil'],
  ['hradmin', '/staff/people/exits', 'Hetal Demo-Mehta'],
  ['itsupport', '/staff/people/exits/clearance', 'Hetal Demo-Mehta'],
  ['former', '/staff/me/exit', /resign/i],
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

for (const [key, path, text, view] of TOUR) {
  test(`${key} finds the story's data on ${path}`, async ({ page }) => {
    await signInAs(page, key);
    await page.goto(path);
    await hydrated(page);
    if (view) await page.locator('main').getByRole('radio', { name: view, exact: true }).click();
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
