import './scripts/assert-node.mjs';
import js from '@eslint/js';
import nextPlugin from '@next/eslint-plugin-next';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import solarhrDesign from './packages/ui/eslint/design-rules.mjs';

// Pure-logic packages must stay free of database, network and app code.
const pureLogicRestrictions = {
  paths: [
    ...['pg', 'postgres', 'drizzle-orm', 'drizzle-kit', 'pg-boss', 'undici', 'axios', 'ws'].map(
      (name) => ({ name, message: 'rules/payroll must not use database or network libraries.' }),
    ),
    ...['http', 'https', 'http2', 'net', 'tls', 'dns', 'dgram', 'child_process']
      .flatMap((name) => [name, `node:${name}`])
      .map((name) => ({
        name,
        message: 'rules/payroll must not use network or process APIs.',
      })),
  ],
  patterns: [
    {
      group: ['@solarhr/db', '@solarhr/db/*', '@solarhr/web', '@solarhr/worker'],
      message: 'rules/payroll must not import packages/db or apps/*.',
    },
    {
      group: ['@aws-sdk/*', 'drizzle-orm/*'],
      message: 'rules/payroll must not use database or network libraries.',
    },
    {
      group: ['**/packages/db', '**/packages/db/**', '**/apps/*', '**/apps/**'],
      message: 'rules/payroll must not import packages/db or apps/* (relative path).',
    },
    {
      group: ['../db', '../db/**', '../../db', '../../db/**'],
      message: 'rules/payroll must not import packages/db (relative path).',
    },
  ],
};

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/.next/**',
      '**/.next-demo/**',
      '**/dist/**',
      '**/coverage/**',
      '**/playwright-report/**',
      '**/test-results/**',
      '**/next-env.d.ts',
      'data/**',
      'docs/**',
      // Claude Code worktrees: whole copies of the repo, git-ignored but not by ESLint.
      '.claude/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: { ...globals.node } },
    rules: {
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
  {
    files: ['apps/web/**/*.{ts,tsx}'],
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
    plugins: { '@next/next': nextPlugin, 'react-hooks': reactHooks },
    rules: {
      ...nextPlugin.configs.recommended.rules,
      ...nextPlugin.configs['core-web-vitals'].rules,
      '@next/next/no-html-link-for-pages': 'off', // App Router only: there is no pages directory
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
    },
  },
  {
    // Hooks rules for the design-system package (WP-03).
    files: ['packages/ui/**/*.{ts,tsx}'],
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
    plugins: { 'react-hooks': reactHooks },
    rules: { 'react-hooks/rules-of-hooks': 'error', 'react-hooks/exhaustive-deps': 'warn' },
  },
  {
    // Design system guard (WP-03): no raw colours or ad-hoc animation timing outside packages/ui.
    files: ['apps/**/*.{ts,tsx}', 'packages/modules/**/*.{ts,tsx}'],
    ignores: ['**/*.test.{ts,tsx}', '**/e2e/**'],
    plugins: { 'solarhr-design': solarhrDesign },
    rules: {
      'solarhr-design/no-raw-design-values': 'error',
      'no-restricted-imports': [
        'error',
        {
          paths: ['motion', 'motion/react', 'framer-motion'].map((name) => ({
            name,
            message: 'Use m / AnimatePresence and the presets exported by @solarhr/ui.',
          })),
        },
      ],
    },
  },
  {
    files: ['packages/rules/**/*.{ts,tsx}', 'packages/payroll/**/*.{ts,tsx}'],
    rules: { 'no-restricted-imports': ['error', pureLogicRestrictions] },
  },
);
