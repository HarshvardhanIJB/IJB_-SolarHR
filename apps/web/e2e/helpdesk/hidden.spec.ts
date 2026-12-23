import { collectErrors, expect, hydrated, settle, test } from '../auth/fixtures';
import { ADMIN_STATE, DESK_STATE, HR_STATE, STORY } from './env';
import { closeHelpDb, readMatter } from './support';

/*
 * After the story: HR, the administrator and an HR desk worker sign in and look everywhere they can:
 * the matter the flow raised is nowhere. Its address is "not found", the same words as an address that
 * never existed; its reference and the words of the complaint appear on none of the pages they open;
 * the confidential entry is not in their navigation; their confidential area is empty.
 */

test.afterAll(async () => {
  await closeHelpDb();
});

const PEOPLE_WHO_MUST_SEE_NOTHING = [
  ['HR administrator', HR_STATE],
  ['administrator', ADMIN_STATE],
  ['HR desk worker', DESK_STATE],
] as const;

for (const [who, state] of PEOPLE_WHO_MUST_SEE_NOTHING) {
  test.describe(`${who}`, () => {
    test.use({ storageState: state });

    test('finds no trace of the confidential matter anywhere', async ({ page }) => {
      test.setTimeout(240_000);
      const matter = readMatter();
      const errors = collectErrors(page);
      const seen: string[] = [];
      for (const path of [
        '/staff',
        '/staff/confidential',
        '/staff/help',
        '/staff/help/faq',
        '/staff/approvals',
        '/staff/approvals?tab=mine',
      ]) {
        await page.goto(path);
        await hydrated(page);
        await settle(page);
        seen.push(await page.locator('body').innerText());
      }
      // The area is open to them as to anyone who may raise a complaint, and is empty.
      await page.goto('/staff/confidential');
      await hydrated(page);
      await expect(page.getByTestId('matter-row')).toHaveCount(0);
      await expect(page.getByText('Nothing here')).toBeVisible();
      // Not in the navigation: the entry is for parties and members only.
      await expect(page.getByRole('link', { name: 'Confidential', exact: true })).toHaveCount(0);
      // The address of the matter is "not found", as for an address that never existed.
      for (const id of [matter.id, '00000000-0000-4000-8000-000000000001']) {
        await page.goto(`/staff/confidential/${id}`);
        await hydrated(page);
        await expect(page.getByTestId('matter-notfound')).toBeVisible();
        await expect(
          page.getByText('This does not exist, or it is not yours to see.').first(),
        ).toBeVisible();
        seen.push(await page.locator('body').innerText());
      }
      for (const text of seen) {
        expect(text).not.toContain(matter.reference);
        expect(text).not.toContain(STORY.words);
        expect(text).not.toContain(STORY.notice);
        expect(text).not.toContain(STORY.replyToNotice);
      }
      expect(
        errors.filter(
          (e) =>
            !/favicon|Failed to load resource: the server responded with a status of 40[34]/.test(
              e,
            ),
        ),
      ).toEqual([]);
    });

    test('is told nothing by the server either: the matter is not found, the list is empty', async ({
      page,
    }) => {
      const matter = readMatter();
      await page.goto('/staff');
      await hydrated(page);
      const asked = async (path: string, input: unknown) => {
        const url =
          input === undefined
            ? `/api/trpc/${path}`
            : `/api/trpc/${path}?input=${encodeURIComponent(JSON.stringify(input))}`;
        const response = await page.request.get(url);
        return { status: response.status(), body: await response.text() };
      };
      const get = await asked('helpdesk.confidential.matters.get', { id: matter.id });
      const never = await asked('helpdesk.confidential.matters.get', {
        id: '00000000-0000-4000-8000-000000000001',
      });
      expect(get.status).toBe(never.status);
      expect(get.status).toBe(404);
      expect(get.body).not.toContain(matter.reference);
      const list = await asked('helpdesk.confidential.matters.list', undefined);
      expect(list.body).not.toContain(matter.reference);
      expect(list.body).not.toContain(matter.id);
    });
  });
}
