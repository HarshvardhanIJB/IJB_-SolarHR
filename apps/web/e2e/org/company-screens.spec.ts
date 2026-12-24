import {
  expect,
  expectNoAxeViolations,
  setTheme,
  settle,
  test,
  type Page,
  type Theme,
} from '../auth/fixtures';
import { query } from '../hiring/support';
import { DATE_TEXT, expectScreen } from '../shared/screen';
import { closeOrgDb, removeCompanyTestAdmins } from './db';
import { newSession, signInAs } from './session';

/*
 * The company set-up screens in light and dark at the project's width (1440 and 360): the legal entities,
 * one entity's details and its registrations and bank (PAN and account number masked), the locations, the
 * document types, the limits in approval routes, and one change waiting for a decision: the card with its
 * before-and-after table, and the page a second person opens to decide it. WCAG 2.2 AA with no violations,
 * no raw translation key on screen, no horizontal scroll, the words of each screen asserted, and a picture
 * of each (taken in a machine slot on the laptop; GitHub does not compare pictures). Invented data only: the
 * demo organisation's two companies. The first part only reads; the second proposes one change to an
 * address and withdraws it again, so the data is as it was.
 */

const THEMES: Theme[] = ['light', 'dark'];

// What this file adds to the database is taken away again, so the next run starts the same.
test.afterAll(async () => {
  await removeCompanyTestAdmins();
  await closeOrgDb();
});

// One after the other: the last part proposes a change, which the lists must not show.
test.describe.configure({ mode: 'serial' });

async function noRawKeys(page: Page, name: string) {
  const text = await page.evaluate(() => document.body.innerText);
  expect(
    text.match(/\b(company|errors|core|approvals)\.[A-Za-z_]+(\.[A-Za-z_]+)*/g) ?? [],
    name,
  ).toEqual([]);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow, name).toBeLessThanOrEqual(0);
}

/** Words inside the page's own region (the phone's navigation sheet holds some of them, hidden). */
async function sees(page: Page, words: (string | RegExp)[]) {
  for (const word of words) {
    try {
      await expect(
        page.locator('main#main').getByText(word).locator('visible=true').first(),
      ).toBeVisible();
    } catch (error) {
      const text = (
        await page
          .locator('main#main')
          .innerText()
          .catch(() => '')
      ).replace(/\s+/g, ' ');
      throw new Error(`"${word}" is not on the screen | page says: ${text.slice(0, 1500)}`, {
        cause: error,
      });
    }
  }
}

/** What the page says now, for a failure message. */
async function pageSays(page: Page) {
  await page.waitForTimeout(3000);
  const text = (
    await page
      .locator('main#main')
      .innerText()
      .catch(() => '')
  ).replace(/\s+/g, ' ');
  return `page says: ${text.slice(0, 1500)}`;
}

/** The checks every picture goes through. */
async function checked(page: Page, name: string, words: (string | RegExp)[]) {
  await sees(page, words);
  await settle(page);
  // The dev server's own issue badge is not part of the product.
  await page.addStyleTag({ content: 'nextjs-portal { display: none !important; }' });
  await expectNoAxeViolations(page, name);
  await noRawKeys(page, name);
  await expectScreen(page, `${name}.png`, { fixedText: DATE_TEXT });
}

for (const theme of THEMES) {
  test.describe(`company set-up screens (${theme})`, () => {
    test('the lists, one entity and its bank', async ({ page, context, baseURL }, info) => {
      test.setTimeout(240_000);
      const phone = info.project.name.endsWith('phone');
      await setTheme(page, theme);
      // The same administrators on every run, so the approval trail has the same names.
      await removeCompanyTestAdmins();
      await signInAs(context, baseURL!, 'Maya Demo-Company', ['admin']);

      await page.goto('/staff/settings/company');
      await checked(page, `company-entities-${theme}`, [
        'Legal entities',
        'Demo Helios Engineering Private Limited',
      ]);

      await page
        .getByRole(phone ? 'button' : 'row', { name: /Demo Helios Engineering/ })
        .first()
        .click();
      await page.waitForURL(/\/staff\/settings\/company\/[0-9a-f-]{36}$/);
      await expect(
        page.getByRole('heading', { name: 'Demo Helios Engineering Private Limited', level: 1 }),
      ).toBeVisible();
      // The full PAN is never on the screen: the last four are.
      await checked(page, `company-entity-${theme}`, ['XXXXXX821K']);
      expect(await page.locator('body').innerText()).not.toContain('AAJCD4821K');

      await page.getByRole('tab', { name: 'Registrations and bank' }).click();
      await checked(page, `company-entity-bank-${theme}`, ['XXXXXX2333']);
      expect(await page.locator('body').innerText()).not.toContain('000111222333');

      await page.goto('/staff/settings/locations');
      await checked(page, `company-locations-${theme}`, ['Locations', 'PUN-HO']);

      await page.goto('/staff/settings/document-types');
      await checked(page, `company-document-types-${theme}`, ['Document types', 'Identity proof']);

      await page.goto('/staff/settings/approval-limits');
      await checked(page, `company-limits-${theme}`, [
        'Limits in approval routes',
        'Leave: HR approval',
      ]);
    });
  });
}

/*
 * One change waiting: proposed by one administrator, opened by a second. The two themes run one after the
 * other (and the phone project after the desktop one): each proposes the same address change for the same
 * company, and withdraws it before it ends.
 */
test.describe('a change waiting for a decision', () => {
  for (const theme of THEMES) {
    test(`the card and the change page (${theme})`, async ({
      page,
      context,
      browser,
      baseURL,
    }, info) => {
      test.setTimeout(300_000);
      const phone = info.project.name.endsWith('phone');
      await setTheme(page, theme);
      await removeCompanyTestAdmins();
      await signInAs(context, baseURL!, 'Maya Demo-Company', ['admin']);
      // The second person exists before the change is proposed: the approvers are chosen when it is.
      const second = await newSession(browser, baseURL!, 'Chandra Demo-Company', ['admin']);

      await page.goto('/staff/settings/company');
      await page
        .getByRole(phone ? 'button' : 'row', { name: /Demo Helios Projects/ })
        .first()
        .click();
      await page.waitForURL(/\/staff\/settings\/company\/[0-9a-f-]{36}$/);
      await expect(
        page.getByRole('heading', { name: 'Demo Helios Projects Private Limited', level: 1 }),
      ).toBeVisible();
      const entityId = page.url().split('/').pop()!;
      // Loaded, and nothing of this company waiting (the button is off while a change is open).
      const change = page.getByRole('button', { name: 'Change', exact: true }).first();
      await expect(change).toBeEnabled();
      await expect(page.getByText('Changes waiting for approval')).toHaveCount(0);

      try {
        await change.click();
        await page
          .getByLabel('Address line 1', { exact: true })
          .fill('Unit 14, Sample Trade Centre');
        await page.getByRole('button', { name: 'Send for approval' }).click();
        // Fails with what the page said, so a failed step explains itself.
        await expect(
          page.getByText('Changes waiting for approval'),
          await pageSays(page),
        ).toBeVisible();
        await expect(page.getByRole('dialog')).toHaveCount(0);
        await expect(
          page.getByText('You made this change. A second person has to approve it.').first(),
        ).toBeVisible();
        // The card with what the change does, before and after, is on the list.
        await page.goto('/staff/settings/company');
        await checked(page, `company-pending-${theme}`, [
          'Waiting for a decision',
          'Address line 1',
          'Unit 14, Sample Trade Centre',
        ]);

        const [stored] = await query<{ id: string }>(
          `select id from company_change_requests
            where status = 'pending' and target_id = $1 order by created_at desc limit 1`,
          [entityId],
        );
        expect(stored, 'the change was stored').toBeDefined();
        try {
          await setTheme(second.page, theme);
          await second.page.setViewportSize(page.viewportSize()!);
          await second.page.goto(`/staff/settings/company/changes/${stored!.id}`);
          await checked(second.page, `company-change-${theme}`, [
            'Address line 1',
            'Unit 14, Sample Trade Centre',
          ]);
          await expect(
            second.page.getByRole('button', { name: 'Approve', exact: true }),
          ).toBeVisible();
        } finally {
          await second.context.close();
        }
      } finally {
        // Whatever happened above, the change does not stay open for the next run.
        await page.goto(`/staff/settings/company/${entityId}`);
        await expect(
          page.getByRole('heading', { name: 'Demo Helios Projects Private Limited', level: 1 }),
        ).toBeVisible();
        await expect(
          page.getByRole('button', { name: 'Change', exact: true }).first(),
        ).toBeVisible();
        // The button is off while a change is open: then the one who made it takes it back.
        if (await page.getByRole('button', { name: 'Change', exact: true }).first().isDisabled()) {
          await page.getByRole('button', { name: 'Withdraw', exact: true }).click();
          await expect(page.getByText('Changes waiting for approval')).toHaveCount(0);
        }
      }
    });
  }
});
