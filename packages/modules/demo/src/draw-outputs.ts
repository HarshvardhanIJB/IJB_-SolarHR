import '../../../../scripts/assert-node.mjs';
import { getEnv } from '@solarhr/core';
import { createChromiumPdfRenderer } from '@solarhr/core/pdf';
import { createDb } from '@solarhr/db';
import { runOutputsSweep } from '@solarhr/module-payroll-outputs';

/*
 * The worker's pass over payslip and register PDFs, for the demo browser database (it has no worker).
 * Run by `e2e-prepare` after the release. Test use only.
 */

try {
  process.loadEnvFile('../../../.env');
} catch {
  // No .env file: development defaults apply.
}

const client = createDb(getEnv().DATABASE_URL, { max: 2 });
const renderer = createChromiumPdfRenderer();
const started = Date.now();
let drawn = 0;
try {
  // Each pass draws a limited number of payslips.
  for (;;) {
    const pass = await runOutputsSweep(client.db, { deps: { renderer } });
    if (pass.failed > 0) throw new Error(`${pass.failed} payroll outputs could not be drawn`);
    drawn += pass.rendered;
    if (pass.rendered === 0) break;
  }
  console.info(`[e2e] ${drawn} payslips drawn in ${((Date.now() - started) / 1000).toFixed(1)} s`);
} finally {
  await renderer.close();
  await client.close();
}
