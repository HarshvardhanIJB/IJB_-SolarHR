import { expect, setTheme, settle, test, type Theme } from '../auth/fixtures';
import { closeOrgDb } from '../org/db';
import { signInAs } from '../org/session';

/*
 * The shell on its own: the sidebar and top bar at 1440 px (project `shell`), the top bar, the tab bar and its
 * "More" sheet at 360 px (project `shell-phone`), for each kind of signed-in person, since each is given a
 * different navigation. Every other picture in the suite is of a page's main content region only (see
 * e2e/shared/screen.ts), so adding a module changes the pictures here and nowhere else.
 *
 * The page content is hidden (it is not what is under test). The roles are the ones the navigation tells
 * apart; a new person with only that role has no team, no approvals waiting and no notifications.
 */

const ROLES: { role: string; name: string; themes: Theme[] }[] = [
  { role: 'hr_admin', name: 'Hana Demo-Shell', themes: ['light', 'dark'] },
  { role: 'hr_executive', name: 'Hari Demo-Shell', themes: ['light'] },
  { role: 'payroll', name: 'Pooja Demo-Shell', themes: ['light'] },
  { role: 'director', name: 'Divya Demo-Shell', themes: ['light'] },
  { role: 'hiring_manager', name: 'Mira Demo-Shell', themes: ['light'] },
  { role: 'interviewer', name: 'Isha Demo-Shell', themes: ['light'] },
  { role: 'it_support', name: 'Ila Demo-Shell', themes: ['light'] },
  { role: 'employee', name: 'Esha Demo-Shell', themes: ['light'] },
];

test.afterAll(async () => {
  await closeOrgDb();
});

for (const { role, name, themes } of ROLES) {
  for (const theme of themes) {
    test(`the shell for ${role} (${theme})`, async ({ page, context, baseURL }, info) => {
      const phone = info.project.name.endsWith('phone');
      await setTheme(page, theme);
      await signInAs(context, baseURL!, name, [role]);
      await page.goto('/staff');
      await settle(page);
      // What is under test is the frame, not the page in it (nor the dev server's own issue badge).
      await page.addStyleTag({
        content:
          'main#main { visibility: hidden !important; } nextjs-portal { display: none !important; }',
      });
      await expect(page.locator('[data-sh-chrome]:visible').first()).toBeVisible();
      await expect(page).toHaveScreenshot(`shell-${role}-${theme}.png`);
      if (phone) {
        await page.getByRole('button', { name: 'More' }).click();
        await expect(page.getByRole('dialog')).toBeVisible();
        await settle(page);
        await expect(page).toHaveScreenshot(`shell-${role}-${theme}-more.png`);
      }
    });
  }
}
