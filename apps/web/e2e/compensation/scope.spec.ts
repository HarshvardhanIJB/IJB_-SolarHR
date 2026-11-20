import { expect, test } from '../auth/fixtures';
import { MANAGER_STATE } from './env';
import { closeCompDb, personIdBySeat } from './db';
import { sessionFrom } from './support';

test.afterAll(async () => {
  await closeCompDb();
});

/** A manager sees no Pay tab on a report's record and cannot call the pay procedures. */
test('a manager cannot see a report’s pay', async ({ browser, baseURL }) => {
  const manager = await sessionFrom(browser, baseURL!, MANAGER_STATE);
  const page = manager.page;
  await page.goto(`/staff/people/${await personIdBySeat('POS-0005')}`);
  await expect(page.getByText('Reduced view').first()).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Pay', exact: true })).toHaveCount(0);
  const denied = await page.request.get(
    `/api/trpc/compensation.pay.list?batch=1&input=${encodeURIComponent('{}')}`,
  );
  expect(denied.status()).toBe(403);
  await page.goto('/staff/compensation/assignments');
  await expect(page.getByText(/don.t have access/i).first()).toBeVisible();
  await manager.context.close();
});
