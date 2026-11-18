import '../../scripts/assert-node.mjs';
import { loadEnvConfig } from '@next/env';
import type { NextConfig } from 'next';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

// One .env at the repository root is shared by the web app, the worker and db tooling.
loadEnvConfig(repoRoot);

const nextConfig: NextConfig = {
  transpilePackages: ['@solarhr/core', '@solarhr/db'],
  outputFileTracingRoot: repoRoot,
  turbopack: { root: repoRoot },
  poweredByHeader: false,
  agentRules: false,
};

export default nextConfig;
