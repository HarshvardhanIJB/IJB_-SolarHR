import { expect, test } from '../auth/fixtures';
import { enrolTotpViaApi } from '../auth/flows';
import { openChart } from './helpers';
import { closeChartDb, createDepartmentStaff } from './support';

test.afterAll(async () => {
  await closeChartDb();
});

/** A department-scoped hiring manager (Engineering) sees their own subtree; the line above is context only. */
test('a department-scoped user sees only their subtree, in the browser and from the server', async ({
  context,
  page,
  baseURL,
}) => {
  test.setTimeout(180_000);
  const staff = await createDepartmentStaff('Dev Demo-Scoped', 'hiring_manager', 'ENG');
  await enrolTotpViaApi(context.request, baseURL!, staff);

  await openChart(page, { view: 'outline', asOf: '2025-01-01' });
  const outline = page.getByTestId('org-outline');
  // Four Engineering seats plus the seat above them (context).
  await expect(outline.getByRole('treeitem')).toHaveCount(5);
  await expect(page.getByText('You are seeing part of the organisation')).toBeVisible();
  await expect(outline.getByRole('treeitem', { name: /Farhan Demo-Sheikh/ })).toBeVisible();
  await expect(
    outline.getByRole('treeitem', { name: /Human Resources|Kavita|Payroll Manager/ }),
  ).toHaveCount(0);
  // The context seat shows no holder and offers no actions.
  const top = outline.getByRole('treeitem').first();
  await expect(top).toHaveAccessibleDescription(/Shown for context only/);
  await expect(top).not.toContainText('Ananya');
  await expect(top.getByRole('button', { name: 'Actions for this position' })).toHaveCount(0);
  // Own vacant seat can be hired for.
  await expect(outline.getByRole('button', { name: /^Hire/ })).toHaveCount(1);

  // Chart view: same seats.
  await openChart(page, { view: 'chart', asOf: '2025-01-01' });
  await expect(page.locator('[data-block]')).toHaveCount(2);

  // The server returns nothing more than that.
  const response = await page.request.get(
    `/api/trpc/org.chart.get?batch=1&input=${encodeURIComponent(JSON.stringify({ 0: { asOf: '2025-01-01' } }))}`,
  );
  const body = (await response.json()) as {
    result: { data: { nodes: { title: string; context: boolean }[] } };
  }[];
  const nodes = body[0]!.result.data.nodes;
  expect(nodes).toHaveLength(5);
  expect(nodes.filter((n) => n.context)).toHaveLength(1);
  expect(nodes.some((n) => /Payroll|Human Resources/.test(n.title))).toBe(false);
});
