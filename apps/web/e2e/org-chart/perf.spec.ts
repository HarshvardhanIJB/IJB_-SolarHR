import type { Page } from '@playwright/test';
import { expect, test } from '../auth/fixtures';

/*
 * Interaction latency on generated organisations (the stress page, no server data). Measured in the
 * browser: long tasks (PerformanceObserver, > 50 ms), and the time from each real input event
 * (wheel, ⌘/ctrl-wheel, drag move) to the next painted frame. Figures are printed and attached.
 */

async function measure(page: Page, seats: number) {
  await page.goto(`/staff/organisation/chart/stress?seats=${seats}`);
  await page.getByTestId('org-chart-viewport').waitFor();
  await page.locator('html[data-hydrated]').waitFor({ state: 'attached' });
  await expect(page.locator('[role="treeitem"]').first()).toBeVisible();
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => {
    const w = window as unknown as { __long: number[]; __frames: number[] };
    w.__long = [];
    w.__frames = [];
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) w.__long.push(e.duration);
    }).observe({ entryTypes: ['longtask'] });
    let last = performance.now();
    const tick = (t: number) => {
      w.__frames.push(t - last);
      last = t;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  const box = (await page.getByTestId('org-chart-viewport').boundingBox())!;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  // Pan by dragging the background, wheel-pan, and zoom in and out around the cursor.
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  for (let i = 0; i < 60; i++) await page.mouse.move(cx - i * 8, cy - i * 3);
  await page.mouse.up();
  for (let i = 0; i < 60; i++) await page.mouse.wheel(40, 30);
  await page.keyboard.down('Control');
  for (let i = 0; i < 40; i++) await page.mouse.wheel(0, i < 20 ? -40 : 40);
  await page.keyboard.up('Control');
  await page.getByRole('button', { name: 'Fit to screen' }).click();
  await page.getByRole('button', { name: 'Zoom in', exact: true }).click();
  await expect(page.getByTestId('zoom-level')).not.toHaveText('85%');
  // Let the last animation frames finish: wait until the zoom reads the same twice.
  await expect
    .poll(async () => {
      const first = await page.getByTestId('zoom-level').textContent();
      await page.evaluate(
        () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
      );
      return first === (await page.getByTestId('zoom-level').textContent());
    })
    .toBe(true);
  const result = await page.evaluate(() => {
    const w = window as unknown as { __long: number[]; __frames: number[] };
    const frames = [...w.__frames].sort((a, b) => a - b);
    return {
      longTasks: w.__long.length,
      longestTask: Math.max(0, ...w.__long),
      frames: frames.length,
      p50: frames[Math.floor(frames.length * 0.5)] ?? 0,
      p95: frames[Math.floor(frames.length * 0.95)] ?? 0,
      worst: frames[frames.length - 1] ?? 0,
      domSeats: document.querySelectorAll('[role="treeitem"]').length,
    };
  });
  return result;
}

for (const seats of [51, 500]) {
  test(`pan and zoom ${seats} generated seats without long tasks over 100 ms`, async ({
    page,
  }, info) => {
    // Three passes, each allowed the 180 s one pass was.
    test.setTimeout(3 * 180_000);
    // The median of the three is judged, so two of them must be under the limit: a pause the chart
    // causes shows in most passes, one from whatever else the machine is doing does not.
    const longest: number[] = [];
    for (let pass = 1; pass <= 3; pass += 1) {
      const r = await measure(page, seats);
      const line = `PERF seats=${seats} pass=${pass} longTasks=${r.longTasks} longest=${r.longestTask.toFixed(0)}ms frames=${r.frames} p50=${r.p50.toFixed(1)}ms p95=${r.p95.toFixed(1)}ms worst=${r.worst.toFixed(0)}ms rendered=${r.domSeats}`;
      console.log(line);
      await info.attach(`perf-${pass}`, { body: line });
      longest.push(r.longestTask);
    }
    const median = [...longest].sort((x, y) => x - y)[1]!;
    expect(median, `longest task of each pass: ${longest.join(', ')} ms`).toBeLessThan(100);
  });
}
