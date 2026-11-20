// Lighthouse audit of the public career pages against a production server, on a throttled phone
// profile (Lighthouse's default mobile settings: Moto G Power, simulated slow 4G, 4x CPU).
// Usage: pnpm build && pnpm start --port 3200 &  BASE_URL=http://localhost:3200 node scripts/lighthouse-careers.mjs
// Each page is measured RUNS times (default 3); the median run is reported.
import '../../../scripts/assert-node.mjs';
import { chromium } from '@playwright/test';
import * as chromeLauncher from 'chrome-launcher';
import lighthouse from 'lighthouse';
import { mkdirSync, writeFileSync } from 'node:fs';

const base = process.env.BASE_URL ?? 'http://localhost:3200';
const runs = Number(process.env.RUNS ?? 3);
const paths = (process.env.PATHS ?? '/careers,/careers/quality-engineer-ahmedabad-demo').split(',');

const chrome = await chromeLauncher.launch({
  chromePath: chromium.executablePath(),
  chromeFlags: ['--headless=new', '--no-sandbox'],
});
const rows = [];
try {
  // Warm the server and the browser once so the first page is not measured cold.
  await lighthouse(base + paths[0], {
    port: chrome.port,
    output: 'json',
    logLevel: 'error',
    onlyCategories: ['performance'],
  });
  for (const path of paths) {
    const samples = [];
    for (let i = 0; i < runs; i++) {
      const result = await lighthouse(base + path, {
        port: chrome.port,
        output: 'json',
        logLevel: 'error',
        onlyCategories: ['performance', 'accessibility', 'best-practices', 'seo'],
      });
      const lhr = result?.lhr;
      if (!lhr) continue;
      const a = lhr.audits;
      samples.push({
        performance: Math.round((lhr.categories.performance?.score ?? 0) * 100),
        accessibility: Math.round((lhr.categories.accessibility?.score ?? 0) * 100),
        bestPractices: Math.round((lhr.categories['best-practices']?.score ?? 0) * 100),
        seo: Math.round((lhr.categories.seo?.score ?? 0) * 100),
        lcpMs: Math.round(a['largest-contentful-paint']?.numericValue ?? 0),
        cls: Number((a['cumulative-layout-shift']?.numericValue ?? 0).toFixed(3)),
        tbtMs: Math.round(a['total-blocking-time']?.numericValue ?? 0),
        jsKb: Math.round(
          (a['network-requests']?.details?.items ?? [])
            .filter((r) => r.resourceType === 'Script')
            .reduce((sum, r) => sum + (r.transferSize ?? 0), 0) / 1024,
        ),
      });
    }
    samples.sort((x, y) => x.performance - y.performance);
    const median = samples[Math.floor(samples.length / 2)];
    rows.push({ path, runs: samples.map((s) => s.performance).join('/'), ...median });
  }
} finally {
  chrome.kill();
}
console.table(rows);
mkdirSync('test-results', { recursive: true });
writeFileSync('test-results/lighthouse-careers.json', JSON.stringify(rows, null, 2));
const failing = rows.filter((r) => r.performance < 90 || r.cls >= 0.05);
if (failing.length) {
  console.error(
    `Below the bar (performance < 90 or CLS ≥ 0.05): ${failing.map((r) => r.path).join(', ')}`,
  );
  process.exitCode = 1;
}
