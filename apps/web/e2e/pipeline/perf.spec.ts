import { expect, test } from '../auth/fixtures';
import { staffSession } from '../hiring/session';
import {
  closePipelineDb,
  demoOpeningId,
  restorePipelineData,
  seedBulkCards,
  seedDemoCandidates,
} from './support';
import { cardOf, dragCard, stageColumn } from './ui';

/*
 * 200 cards: the board still opens quickly and a drag stays smooth. Measured in the development
 * server (slower than production), so the limits are generous; they catch a board that would
 * re-render everything on every pointer move.
 */

test.afterAll(async () => {
  await restorePipelineData();
  await closePipelineDb();
});

test('a board of 200 cards renders, searches and drags without long frames', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(300_000);
  await restorePipelineData();
  await seedDemoCandidates();
  await seedBulkCards(200);
  const hr = await staffSession(browser, baseURL!, 'Hema Demo-Perf', 'hr_admin');
  const page = hr.page;
  const started = Date.now();
  await page.goto(`/staff/hiring/openings/${await demoOpeningId()}/pipeline`);
  await expect(page.getByTestId('board-card')).toHaveCount(207, { timeout: 60_000 });
  const renderMs = Date.now() - started;

  // Frame gaps while a card is dragged across columns.
  await page.evaluate(() => {
    const w = window as unknown as { __gaps: number[]; __stop: boolean };
    w.__gaps = [];
    w.__stop = false;
    let last = performance.now();
    const tick = (now: number) => {
      w.__gaps.push(now - last);
      last = now;
      if (!w.__stop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await dragCard(
    page,
    cardOf(page, 'Anita Demo-Rao'),
    stageColumn(page, 'Interview').locator('ul'),
  );
  await expect(stageColumn(page, 'Interview').getByText('Anita Demo-Rao')).toBeVisible();
  const gaps = await page.evaluate(() => {
    const w = window as unknown as { __gaps: number[]; __stop: boolean };
    w.__stop = true;
    return w.__gaps.slice(2);
  });
  const sorted = [...gaps].sort((a, b) => a - b);
  const p95 = sorted[Math.floor(sorted.length * 0.95)]!;
  const worst = sorted.at(-1)!;
  console.log(
    `PERF cards=207 render=${renderMs}ms frames=${gaps.length} p95=${p95.toFixed(0)}ms worst=${worst.toFixed(0)}ms`,
  );
  expect(renderMs).toBeLessThan(30_000);
  expect(p95).toBeLessThan(120);
  expect(worst).toBeLessThan(600);

  // Search narrows the board.
  await page.getByLabel('Search by name').fill('Bulk Demo-Person 17');
  await expect(page.getByTestId('board-card')).toHaveCount(11);
  await hr.context.close();
});
