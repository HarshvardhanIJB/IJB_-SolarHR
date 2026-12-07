import { expect, setTheme, settle, test, type Page, type Theme } from '../auth/fixtures';
import { allRoleKeys, closeOrgDb } from '../org/db';
import { signInAs } from '../org/session';

/*
 * The shell on its own: the whole sidebar and the top bar at 1440 px (project `shell`), the top bar, the tab bar
 * and the whole "More" list at 360 px (project `shell-phone`), for each kind of signed-in person, since each is
 * given a different navigation. Every other picture in the suite is of a page's main content region only (see
 * e2e/shared/screen.ts), so adding a module changes the pictures here and nowhere else.
 *
 * The window is made as tall as the longest list needs (the sidebar and the sheet scroll inside the window),
 * so an entry added anywhere in the list, below the fold included, changes a picture. The page content is
 * hidden (it is not what is under test). A new person with only one role has no team, no approvals waiting and
 * no notifications.
 */

/** Every staff role the product has. A role added by a module seed fails the last test until it is listed. */
const ROLES: { role: string; name: string; themes: Theme[] }[] = [
  { role: 'admin', name: 'Anand Demo-Shell', themes: ['light'] },
  { role: 'hr_admin', name: 'Hana Demo-Shell', themes: ['light', 'dark'] },
  { role: 'hr_executive', name: 'Hari Demo-Shell', themes: ['light'] },
  { role: 'payroll', name: 'Pooja Demo-Shell', themes: ['light'] },
  { role: 'director', name: 'Divya Demo-Shell', themes: ['light'] },
  { role: 'hiring_manager', name: 'Mira Demo-Shell', themes: ['light'] },
  { role: 'interviewer', name: 'Isha Demo-Shell', themes: ['light'] },
  { role: 'it_support', name: 'Ila Demo-Shell', themes: ['light'] },
  { role: 'office_admin', name: 'Om Demo-Shell', themes: ['light'] },
  { role: 'employee', name: 'Esha Demo-Shell', themes: ['light'] },
];
/** Roles that have no staff frame: candidates use the portal. */
const NO_STAFF_FRAME = ['candidate'];

test.afterAll(async () => {
  await closeOrgDb();
});

/** Makes the window taller until the scrolling list inside `root` fits (at most a few rounds). */
async function growToFit(page: Page, root: string) {
  for (let round = 0; round < 4; round += 1) {
    const missing = await page.evaluate((selector) => {
      const top = document.querySelector(selector);
      if (!top) return 0;
      let most = 0;
      for (const el of [top, ...top.querySelectorAll('*')]) {
        if (!['auto', 'scroll'].includes(getComputedStyle(el).overflowY)) continue;
        most = Math.max(most, el.scrollHeight - el.clientHeight);
      }
      return most;
    }, root);
    if (missing <= 0) return;
    const size = page.viewportSize()!;
    await page.setViewportSize({ width: size.width, height: size.height + missing });
    await settle(page);
  }
}

test('every staff role has a shell picture', async () => {
  const listed = ROLES.map((r) => r.role);
  const missing = (await allRoleKeys()).filter(
    (key) => !listed.includes(key) && !NO_STAFF_FRAME.includes(key),
  );
  expect(missing, 'a role without a shell picture: add it to ROLES').toEqual([]);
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
      if (!phone) {
        // The whole sidebar: the window grows to the list's height.
        await growToFit(page, 'aside[data-sh-chrome]');
        await expect(page).toHaveScreenshot(`shell-${role}-${theme}.png`);
        return;
      }
      await expect(page).toHaveScreenshot(`shell-${role}-${theme}.png`);
      await page.getByRole('button', { name: 'More' }).click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await settle(page);
      await growToFit(page, '[role="dialog"]');
      // Focus lands on the sheet's close button when it opens, which shows its "Close Esc" hint (the same for a
      // finger: the focus moves by itself). The hint is noted on the test, then the focus is let go so the
      // picture shows the list and not a tooltip over its header.
      const hint = await page.getByRole('tooltip').count();
      info.annotations.push({ type: 'close-hint-on-open', description: String(hint) });
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await expect(page.getByRole('tooltip')).toHaveCount(0);
      await expect(page).toHaveScreenshot(`shell-${role}-${theme}-more.png`);
    });
  }
}
