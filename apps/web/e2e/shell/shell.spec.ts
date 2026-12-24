import { NAV_ENTRIES } from '@solarhr/module-home/pure';
import { expect, setTheme, settle, test, type Page, type Theme } from '../auth/fixtures';
import { closeHiringDb, lendSeat, query } from '../hiring/support';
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
  { role: 'former_employee', name: 'Faiz Demo-Shell', themes: ['light'] },
  // Helpdesk (WP-53): someone from outside the company who sits on a committee; holds only
  // `confidential.case.read`, and has no person record.
  { role: 'external_member', name: 'Ekta Demo-Shell', themes: ['light'] },
];
/** Roles that have no staff frame: candidates use the portal. */
const NO_STAFF_FRAME = ['candidate'];

test.afterAll(async () => {
  await closeOrgDb();
  await closeHiringDb();
});

/*
 * What offboarding (WP-54) adds to the navigation, per kind of signed-in person, by label. The
 * pictures alone cannot see one short entry at the end of a list (it changes fewer pixels than the
 * tolerance allows), so the entries are also asserted in words. "Exits" opens with
 * `offboarding.case.read` or `offboarding.resignation.review`, "Exit clearance" with any
 * `offboarding.clearance.*`, "Leaving" with `offboarding.exit.own` and a person record.
 */
const EXIT_ENTRY_LABELS = ['Leaving', 'Exits', 'Exit clearance'];
const EXIT_ENTRIES: Record<string, string[]> = {
  admin: ['Exits', 'Exit clearance'],
  hr_admin: ['Exits', 'Exit clearance'],
  hr_executive: ['Exits', 'Exit clearance'],
  payroll: ['Exit clearance'],
  director: ['Exits'],
  hiring_manager: ['Exits'],
  interviewer: [],
  it_support: ['Exit clearance'],
  office_admin: ['Exit clearance'],
  employee: [],
  former_employee: [],
  external_member: [],
};
/**
 * Company set-up (legal entities, locations, document types, limits) opens with `core.entity.manage`,
 * which only the two administrator roles hold. Asserted in words too, for the same reason as the exits.
 */
const COMPANY_ENTRY = 'Company set-up';
const COMPANY_ENTRY_ROLES = ['admin', 'hr_admin'];

/** A login linked to a person also gets their own exit page. */
const EXIT_ENTRIES_WITH_PERSON = ['Leaving'];

/** The offboarding entries shown: the sidebar, or on a phone the tab bar with "More" open. */
async function exitEntries(page: Page, phone: boolean): Promise<string[]> {
  const links = await page
    .locator(phone ? '[role="dialog"] a[href], nav[data-sh-chrome] a[href]' : 'aside a[href]')
    .allInnerTexts();
  return links.map((text) => text.trim()).filter((text) => EXIT_ENTRY_LABELS.includes(text));
}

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

/** Takes the desktop picture (the whole sidebar) or the phone ones (tab bar, whole "More" list) of the current page. */
async function takePictures(page: Page, phone: boolean, name: string) {
  // What is under test is the frame, not the page in it (nor the dev server's own issue badge).
  await page.addStyleTag({
    content:
      'main#main { visibility: hidden !important; } nextjs-portal { display: none !important; }',
  });
  await expect(page.locator('[data-sh-chrome]:visible').first()).toBeVisible();
  if (!phone) {
    // The whole sidebar: the window grows to the list's height.
    await growToFit(page, 'aside[data-sh-chrome]');
    await expect(page).toHaveScreenshot(`${name}.png`);
    return;
  }
  await expect(page).toHaveScreenshot(`${name}.png`);
  await page.getByRole('button', { name: 'More' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await settle(page);
  await growToFit(page, '[role="dialog"]');
  // The sheet puts focus on its close button by itself; no "Close Esc" hint opens for that.
  await expect(
    page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }),
  ).toBeFocused();
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  await expect(page).toHaveScreenshot(`${name}-more.png`);
}

test('every staff role has its exit entries written down', () => {
  expect(Object.keys(EXIT_ENTRIES).sort()).toEqual(ROLES.map((r) => r.role).sort());
});

for (const { role, name } of ROLES) {
  test(`the navigation for ${role} lists its exit entries`, async ({
    page,
    context,
    baseURL,
  }, info) => {
    const phone = info.project.name.endsWith('phone');
    await signInAs(context, baseURL!, name, [role]);
    await page.goto('/staff');
    await settle(page);
    if (phone) {
      await page.getByRole('button', { name: 'More' }).click();
      await expect(page.getByRole('dialog')).toBeVisible();
    }
    // The list is there before it is read: every staff member has the home entry.
    await expect(
      page.locator(phone ? '[role="dialog"] a[href]' : 'aside a[href]').first(),
    ).toBeVisible();
    expect((await exitEntries(page, phone)).sort()).toEqual([...EXIT_ENTRIES[role]!].sort());
    const links = await page
      .locator(phone ? '[role="dialog"] a[href]' : 'aside a[href]')
      .allInnerTexts();
    expect(
      links.filter((text) => text.trim() === COMPANY_ENTRY).length,
      `${role}: the "${COMPANY_ENTRY}" entry`,
    ).toBe(COMPANY_ENTRY_ROLES.includes(role) ? 1 : 0);
  });
}

for (const { role, name, themes } of ROLES) {
  for (const theme of themes) {
    test(`the shell for ${role} (${theme})`, async ({ page, context, baseURL }, info) => {
      await setTheme(page, theme);
      await signInAs(context, baseURL!, name, [role]);
      await page.goto('/staff');
      await settle(page);
      await takePictures(page, info.project.name.endsWith('phone'), `shell-${role}-${theme}`);
    });
  }
}

/*
 * Entries that depend on the person, not the role (`needsPerson`: my record, payslips, claims; `needsReports`:
 * the Team group). A login with only a role has neither, so these are shown with a login linked to the person
 * who holds a seat of the demo organisation: a seat with nobody reporting to it, and one with a team. The link
 * is given back afterwards. The two projects run one after the other (shell-phone waits for shell), since
 * they borrow the same seats.
 */
const PERSON_CASES = [
  { key: 'employee-with-person', name: 'Pia Demo-Shell', seat: 'POS-0007', flag: 'needsPerson' },
  { key: 'manager', name: 'Mohan Demo-Shell', seat: 'POS-0004', flag: 'needsReports' },
] as const;

for (const { key, name, seat, flag } of PERSON_CASES) {
  test(`the shell for ${key} (light)`, async ({ page, context, baseURL }, info) => {
    const phone = info.project.name.endsWith('phone');
    await setTheme(page, 'light');
    const staff = await signInAs(context, baseURL!, name, ['employee']);
    const [holder] = await query<{ id: string; user_id: string | null }>(
      `select p.id, p.user_id from people p
         join employments e on e.person_id = p.id and e.end_date is null
         join positions po on po.id = e.position_id
        where po.code = $1`,
      [seat],
    );
    try {
      await lendSeat(staff.id, seat);
      await page.goto('/staff');
      await settle(page);
      // The entries of the registry this case exists to show are really in the navigation.
      const wanted = NAV_ENTRIES.filter((entry) => entry[flag]).map((entry) => entry.href);
      expect(wanted.length, `the registry has no ${flag} entry`).toBeGreaterThan(0);
      if (phone) {
        await page.getByRole('button', { name: 'More' }).click();
        await expect(page.getByRole('dialog')).toBeVisible();
      }
      const shown = await page
        .locator(phone ? '[role="dialog"] a[href], nav[data-sh-chrome] a[href]' : 'aside a[href]')
        .evaluateAll((links) => links.map((a) => a.getAttribute('href')));
      expect(
        wanted.filter((href) => shown.includes(href)),
        `no ${flag} entry (${wanted.join(', ')}) is in the navigation`,
      ).not.toEqual([]);
      expect(await exitEntries(page, phone)).toEqual(EXIT_ENTRIES_WITH_PERSON);
      if (phone) {
        await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
        await expect(page.getByRole('dialog')).toHaveCount(0);
      }
      await takePictures(page, phone, `shell-${key}-light`);
    } finally {
      await query(`update people set user_id = $2 where id = $1`, [holder!.id, holder!.user_id]);
    }
  });
}

/*
 * A person is offered only what they may open: every link of the sidebar, and every tab along the top of a
 * hiring screen they can reach, opens for someone who has left, for payroll, for a director and for IT support,
 * and none answers "You don't have access" or "Record not found". (Whether each link is shown is decided by
 * the permission the screen itself needs: see links-access.int.test.ts in the home package.) Desktop only: the
 * phone shows the same entries in its "More" list.
 */
const OPEN_CHECKS = ['former_employee', 'payroll', 'director', 'it_support'];
const REFUSED = /You don[’']t have access to|Record not found/;

for (const role of OPEN_CHECKS) {
  test(`every link in the navigation and the section tabs opens for ${role}`, async ({
    page,
    context,
    baseURL,
  }, info) => {
    test.skip(info.project.name.endsWith('phone'), 'the phone lists the same entries under "More"');
    test.setTimeout(300_000);
    const name = ROLES.find((r) => r.role === role)!.name;
    await signInAs(context, baseURL!, name, [role]);
    await page.goto('/staff');
    await settle(page);
    await expect(page.locator('aside a[href]').first()).toBeVisible();
    const hrefs = await page
      .locator('aside a[href]')
      .evaluateAll((links) => [...new Set(links.map((a) => a.getAttribute('href')!))]);
    expect(hrefs.length, `${role}: the navigation lists nothing`).toBeGreaterThan(1);
    const seen = new Set<string>();
    const refused: string[] = [];
    const visit = async (href: string): Promise<void> => {
      if (seen.has(href)) return;
      seen.add(href);
      await page.goto(href);
      await settle(page);
      const text = await page.locator('main').innerText();
      if (REFUSED.test(text)) refused.push(href);
      const tabs = await page
        .locator('nav[aria-label="Hiring sections"] a[href]')
        .evaluateAll((links) => links.map((a) => a.getAttribute('href')!));
      for (const tab of tabs) await visit(tab);
    };
    for (const href of hrefs) await visit(href);
    expect(refused, `${role}: links that lead to a refusal`).toEqual([]);
  });
}
