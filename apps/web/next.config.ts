import '../../scripts/assert-node.mjs';
import { loadEnvConfig } from '@next/env';
import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

// One .env at the repository root is shared by the web app, the worker and db tooling.
loadEnvConfig(repoRoot);

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');

const nextConfig: NextConfig = {
  transpilePackages: [
    '@solarhr/core',
    '@solarhr/db',
    '@solarhr/ui',
    '@solarhr/module-assets',
    '@solarhr/module-attendance',
    '@solarhr/module-backup',
    '@solarhr/module-incentives',
    '@solarhr/module-loans',
    '@solarhr/module-tax-declarations',
    '@solarhr/module-opening-pay',
    '@solarhr/module-go-live',
    '@solarhr/module-benefits',
    '@solarhr/module-movements',
    '@solarhr/module-offboarding',
    '@solarhr/module-compensation',
    '@solarhr/module-demo',
    '@solarhr/module-expenses',
    '@solarhr/module-home',
    '@solarhr/module-offers',
    '@solarhr/module-joining',
    '@solarhr/module-onboarding',
    '@solarhr/module-leave',
    '@solarhr/module-leave-pay',
    '@solarhr/module-org',
    '@solarhr/module-payroll-outputs',
    '@solarhr/module-settlements',
    '@solarhr/module-statutory',
    '@solarhr/module-travel',
    '@solarhr/module-vault',
    '@solarhr/module-timesheets',
    '@solarhr/module-payroll-run',
    '@solarhr/module-helpdesk',
    '@solarhr/module-automation',
    '@solarhr/module-performance',
    '@solarhr/module-engagement',
    '@solarhr/module-learning',
    '@solarhr/module-period-close',
    '@solarhr/module-people',
    '@solarhr/module-petty-cash',
    '@solarhr/module-recruitment',
    '@solarhr/module-reports',
    '@solarhr/module-rules',
    '@solarhr/payroll',
    '@solarhr/rules',
  ],
  // A second dev server on the same checkout (browser tests of demo mode) needs its own folder.
  distDir: process.env.NEXT_DIST_DIR || '.next',
  outputFileTracingRoot: repoRoot,
  // The document typeface is read at run time (core `pdf/fonts`): keep it with a traced build.
  outputFileTracingIncludes: {
    '/**': ['../../packages/core/node_modules/@fontsource-variable/inter/files/inter-latin*.woff2'],
  },
  turbopack: { root: repoRoot },
  poweredByHeader: false,
  agentRules: false,
  devIndicators: false,
  experimental: { optimizePackageImports: ['@solarhr/ui'] },
};

export default withNextIntl(nextConfig);
