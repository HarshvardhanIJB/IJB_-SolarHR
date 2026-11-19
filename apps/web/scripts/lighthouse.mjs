// Lighthouse audit of the showcase signature screens against a production server.
// Usage: pnpm build && pnpm start --port 3000 & pnpm perf   (BASE_URL overrides the target)
import '../../../scripts/assert-node.mjs';
import { chromium } from '@playwright/test';
import * as chromeLauncher from 'chrome-launcher';
import lighthouse from 'lighthouse';
import desktopConfig from 'lighthouse/core/config/desktop-config.js';
import { writeFileSync, mkdirSync } from 'node:fs';

const base = process.env.BASE_URL ?? 'http://localhost:3000';
const paths = [
  '/showcase/screens/home',
  '/showcase/screens/org-chart',
  '/showcase/screens/pipeline',
  '/showcase/screens/candidate',
  '/showcase/screens/offer',
  '/showcase/portal',
  '/showcase/screens/verification',
  '/showcase/screens/payroll',
  '/showcase/screens/payslip',
  '/showcase/screens/expenses',
];
const formFactor = process.env.FORM_FACTOR === 'mobile' ? 'mobile' : 'desktop';

const chrome = await chromeLauncher.launch({
  chromePath: chromium.executablePath(),
  chromeFlags: ['--headless=new', '--no-sandbox'],
});
const rows = [];
// Warm the server and the browser once so the first page is not measured cold.
await lighthouse(base + paths[0], {
  port: chrome.port,
  output: 'json',
  logLevel: 'error',
  onlyCategories: ['performance'],
});
try {
  for (const path of paths) {
    const result = await lighthouse(
      base + path,
      {
        port: chrome.port,
        output: 'json',
        logLevel: 'error',
        onlyCategories: ['performance', 'accessibility', 'best-practices'],
      },
      formFactor === 'desktop' ? desktopConfig : undefined,
    );
    const lhr = result?.lhr;
    if (!lhr) continue;
    const a = lhr.audits;
    rows.push({
      path,
      performance: Math.round((lhr.categories.performance?.score ?? 0) * 100),
      accessibility: Math.round((lhr.categories.accessibility?.score ?? 0) * 100),
      bestPractices: Math.round((lhr.categories['best-practices']?.score ?? 0) * 100),
      lcpMs: Math.round(a['largest-contentful-paint']?.numericValue ?? 0),
      cls: Number((a['cumulative-layout-shift']?.numericValue ?? 0).toFixed(3)),
      tbtMs: Math.round(a['total-blocking-time']?.numericValue ?? 0),
    });
  }
} finally {
  chrome.kill();
}
console.table(rows);
mkdirSync('test-results', { recursive: true });
writeFileSync(`test-results/lighthouse-${formFactor}.json`, JSON.stringify(rows, null, 2));
const failing = rows.filter((r) => r.performance < 90 || r.cls >= 0.05);
if (failing.length) {
  console.error(
    `Below the bar (performance < 90 or CLS ≥ 0.05): ${failing.map((r) => r.path).join(', ')}`,
  );
  process.exitCode = 1;
}
