import '../../scripts/assert-node.mjs';
import { pathToFileURL } from 'node:url';
import { defineConfig, devices } from '@playwright/test';
import { OTP_FILE } from './e2e/auth/env';
import { ADMIN_STATE } from './e2e/org/env';
import { CHART_ADMIN_STATE } from './e2e/org-chart/env';
import { ADMIN_STATE as RULES_ADMIN_STATE } from './e2e/rules/env';
import { HR_STATE } from './e2e/people/env';
import { HIRING_ADMIN_STATE } from './e2e/hiring/env';
import { PIPELINE_HR_STATE } from './e2e/pipeline/env';
import { AUTO_ADMIN_STATE } from './e2e/automation/env';
import { INTERVIEWS_HR_STATE } from './e2e/interviews/env';
import { MAKER_STATE as COMP_MAKER_STATE } from './e2e/compensation/env';
import { ATTENDANCE_CLOCK_FILE, HR_STATE as ATTENDANCE_HR_STATE } from './e2e/attendance/env';
import { LEAVE_CLOCK_FILE } from './e2e/leave/env';
import { OFFERS_HR_STATE } from './e2e/offers/env';
import { ONB_HR_STATE } from './e2e/onboarding/env';
import { JNG_HR_STATE } from './e2e/joining/env';
import { CLOSE_CLOCK_FILE } from './e2e/period-close/env';
import { PAYROLL_CLOCK_FILE, PREPARER_STATE as PAYROLL_PREPARER_STATE } from './e2e/payroll/env';
import { EMPLOYEE_STATE as HOME_EMPLOYEE_STATE } from './e2e/home/env';
import {
  ASHA_STATE as PAYOUT_ASHA_STATE,
  MAKER_STATE as PAYOUT_MAKER_STATE,
  VIEWER_STATE as PAYOUT_VIEWER_STATE,
} from './e2e/payroll-outputs/env';
import {
  ASHA_STATE as EXP_ASHA_STATE,
  EXPENSES_CLOCK_FILE,
  FINANCE_STATE as EXP_FINANCE_STATE,
  PAYER_STATE as EXP_PAYER_STATE,
  VERIFIER_STATE as EXP_VERIFIER_STATE,
} from './e2e/expenses/env';
import { TRAVEL_CLOCK_FILE } from './e2e/travel/env';
import {
  MAKER_STATE as STAT_MAKER_STATE,
  DIRECTOR_STATE as STAT_DIRECTOR_STATE,
} from './e2e/statutory/env';
import {
  APPROVER_STATE as FNF_APPROVER_STATE,
  MAKER_STATE as FNF_MAKER_STATE,
  VERIFIER_STATE as FNF_VERIFIER_STATE,
} from './e2e/settlements/env';
import { AST_HR_STATE } from './e2e/assets/env';
import { OFF_HR_STATE } from './e2e/offboarding/env';
import { PERFORMANCE_CLOCK_FILE, PERF_ASHA_STATE } from './e2e/performance/env';
import { HR_STATE as REV_HR_STATE } from './e2e/revisions/env';
import { HR_STATE as LOAN_HR_STATE, PAYER_STATE as LOAN_PAYER_STATE } from './e2e/loans/env';
import { REAL_SETUP_CODE } from './e2e/real-site/env';
import { HR_STATE as MUSTER_HR_STATE } from './e2e/muster/env';

const port = Number(process.env.E2E_PORT ?? 3100);

// Speed limits (`orgchart-perf`, `pipeline-perf`) are judged on the laptop only: a shared GitHub runner is
// too uneven to hold them. E2E_SKIP_PERF=true, set only by .github/workflows/e2e.yml, leaves their tests
// out. The two projects stay in the chain, empty, so what waits for them still runs, in the same order.
const speedTests = process.env.E2E_SKIP_PERF === 'true' ? { testIgnore: /\/perf\.spec\.ts$/ } : {};

// Pinned date: E2E_PIN_NOW="2027-01-03T10:00:00+05:30" runs the whole suite (the web servers and every test
// worker) as if the real clock showed that instant when the run began, and kept running from there.
// The pin must lie ahead of the real clock: the database stamps its own rows with its real clock, which
// must not be later than the application's. Set once here; every worker re-reads this file and finds it set.
if (process.env.E2E_PIN_NOW) {
  const pinned = Date.parse(process.env.E2E_PIN_NOW);
  if (Number.isNaN(pinned))
    throw new Error(`E2E_PIN_NOW is not a date: ${process.env.E2E_PIN_NOW}`);
  process.env.E2E_PIN_REAL_MS ??= String(Date.now());
  if (pinned < Number(process.env.E2E_PIN_REAL_MS))
    throw new Error(
      'E2E_PIN_NOW must be later than the real time now (the database clock is real).',
    );
  process.env.E2E_PIN_NOW_MS ??= String(pinned);
  const preload = `--import=${pathToFileURL(new URL('./e2e/pin-date/preload.mjs', import.meta.url).pathname).href}`;
  if (!process.env.NODE_OPTIONS?.includes(preload))
    process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ''} ${preload}`.trim();
}

// On GitHub the `demo` group opens a built app (`next build` once for the run, in demo mode, then
// `next start`) instead of a dev server, which compiles every screen when it is first opened: on a loaded
// runner the first sign-in page alone passed the 15 seconds the tests wait. E2E_BUILT_APP=true is set
// only by .github/workflows/e2e.yml, for that group. Unset (the laptop, every other group), nothing here
// changes.
// A production server has no default settings: it stops at start-up, naming what is missing. The demo
// database is seeded by the release step as a development process, so the built server needs the very
// values that step used, or it could not read what the seed encrypted. They are the development defaults
// in packages/core/src/env.ts (`developmentDefaults`), read from there and nowhere repeated: APP_URL and
// DATABASE_URL (both replaced per server below), S3_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY_ID,
// S3_SECRET_ACCESS_KEY, S3_FORCE_PATH_STYLE, BETTER_AUTH_SECRET, AUTH_ORG_SLUG, FIELD_ENCRYPTION_KEYS,
// BLIND_INDEX_KEY and SEED_PASSWORD. A value the caller gave wins. They go into this process's settings
// so the servers and the test workers hold the same ones (the site-password cookie a test makes is keyed
// with BETTER_AUTH_SECRET).
const builtApp = process.env.E2E_BUILT_APP === 'true';
if (builtApp) {
  const { mergeEnvSource } = await import('@solarhr/core');
  const settings = mergeEnvSource({ ...process.env, NODE_ENV: 'development' });
  for (const [name, value] of Object.entries(settings)) {
    if (name !== 'NODE_ENV' && !process.env[name]) process.env[name] = value;
  }
}

// Demo mode (project `demo`): its own server and database (demo mode turns the staff second
// factor off for the organisation; the other projects need it on). Started only when the project
// is asked for (`--project=demo`, or E2E_DEMO=true), so the other projects pay nothing for it.
const demoPort = port + 1;
const demoRun =
  process.env.E2E_DEMO === 'true' ||
  process.argv.some((argument) =>
    [
      'demo',
      'demo-tour',
      'demo-sweep',
      '--project=demo',
      '--project=demo-tour',
      '--project=demo-sweep',
    ].includes(argument),
  );
const demoDatabaseUrl = (() => {
  const url = new URL(
    process.env.DATABASE_URL ?? 'postgres://solarhr:solarhr@localhost:5433/solarhr',
  );
  url.pathname = `${url.pathname}_demo`;
  return url.toString();
})();
if (demoRun) process.env.E2E_DEMO_BASE = `http://localhost:${demoPort}`;

// A real site from empty (project `real-site`): its own server and an empty database with demo mode
// off and a setup code, so the setup screen exists. Started only when the project is asked for.
const realPort = port + 2;
const realRun =
  process.env.E2E_REAL === 'true' ||
  process.argv.some((argument) =>
    [
      'real-site',
      '--project=real-site',
      'real-site-access',
      '--project=real-site-access',
      'real-site-access-phone',
      '--project=real-site-access-phone',
      '--project=real-site-access-screens',
      '--project=real-site-access-screens-phone',
      'real-site-company',
      '--project=real-site-company',
    ].includes(argument),
  );
const realDatabaseUrl = (() => {
  const url = new URL(
    process.env.DATABASE_URL ?? 'postgres://solarhr:solarhr@localhost:5433/solarhr',
  );
  url.pathname = `${url.pathname}_real`;
  return url.toString();
})();

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? 'github' : 'list',
  timeout: 60_000,
  expect: {
    // The dev server compiles each route on first visit; sign-in redirects chain several.
    timeout: 15_000,
    // Visual baselines: small anti-aliasing differences are tolerated, layout changes are not. 0.5 % is the
    // lowest round value that held over three consecutive full runs (0.3 % failed once, by 0.32 % on an animated
    // error banner): the noise between two renders of the same
    // screen is at most 0.32 % of the pixels (docs/handoffs/test-date-proofing.md). Every screen picture is
    // of the main content region only (e2e/shared/screen.ts), so a new module never touches them.
    toHaveScreenshot: {
      maxDiffPixelRatio: 0.005,
      animations: 'disabled',
      caret: 'hide',
      scale: 'css',
    },
  },
  snapshotPathTemplate: '{testDir}/__screenshots__/{projectName}/{arg}{ext}',
  use: { baseURL: `http://localhost:${port}`, trace: 'on-first-retry' },
  projects: [
    // Needs the database (WP-00 smoke test).
    {
      name: 'chromium',
      testMatch: /(smoke|demo-off)\.spec\.ts/,
      use: { ...devices['Desktop Chrome'] },
    },
    // Showcase: no database needed.
    {
      name: 'desktop',
      testMatch: /showcase\/.*\.spec\.ts/,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
      },
    },
    // Sign-in and account screens (WP-07). Need the database: set DATABASE_URL to an e2e database.
    {
      name: 'auth',
      testMatch: /auth\/(staff|reset|routes|keyboard|a11y|visual|home)\.spec\.ts/,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
      },
    },
    {
      name: 'auth-phone',
      testMatch: /auth\/(candidate|a11y|visual|home)\.spec\.ts/,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        hasTouch: true,
        reducedMotion: 'reduce',
      },
    },
    // Organisation (WP-10). Need the database: DATABASE_URL points at an e2e database. `org-setup`
    // resets what earlier runs added and signs in a shared HR administrator; the screen checks run
    // first, then the import screens, then the import flow that changes the data.
    { name: 'org-setup', testMatch: /org\/setup\.spec\.ts/ },
    {
      name: 'org',
      testMatch: /org\/screens\.spec\.ts/,
      dependencies: ['org-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        storageState: ADMIN_STATE,
      },
    },
    {
      name: 'org-phone',
      testMatch: /org\/screens\.spec\.ts/,
      dependencies: ['org-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        hasTouch: true,
        reducedMotion: 'reduce',
        storageState: ADMIN_STATE,
      },
    },
    {
      // Adds a grade, so it runs after the screens that list grades.
      name: 'org-keyboard',
      testMatch: /org\/keyboard\.spec\.ts/,
      dependencies: ['org', 'org-phone'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        storageState: ADMIN_STATE,
      },
    },
    {
      name: 'org-import',
      testMatch: /org\/import-screens\.spec\.ts/,
      dependencies: ['org-keyboard'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        storageState: ADMIN_STATE,
      },
    },
    // Company set-up screens (legal entities, locations, document types, limits, one waiting change): their
    // own users, nothing from the other org projects. The phone run follows, as both propose the same change.
    {
      name: 'org-company',
      testMatch: /org\/company-screens\.spec\.ts/,
      dependencies: ['org-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    {
      name: 'org-company-phone',
      testMatch: /org\/company-screens\.spec\.ts/,
      dependencies: ['org-company'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        hasTouch: true,
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    {
      name: 'org-flow',
      testMatch: /org\/(import|structure)\.spec\.ts/,
      dependencies: ['org-import'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        // A missing element fails in seconds instead of waiting for the whole test timeout.
        actionTimeout: 20_000,
      },
    },
    {
      name: 'phone',
      testMatch: /showcase\/(visual|a11y)\.spec\.ts/,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        hasTouch: true,
        reducedMotion: 'reduce',
      },
    },
    // ── Org chart (WP-11). Runs after every organisation project: `orgchart-setup` restores the
    // demo organisation, the read-only checks follow, then the checks that change the data.
    { name: 'orgchart-setup', testMatch: /org-chart\/setup\.spec\.ts/, dependencies: ['org-flow'] },
    {
      name: 'orgchart',
      testMatch: /org-chart\/(chart|keyboard|a11y|visual)\.spec\.ts/,
      dependencies: ['orgchart-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        storageState: CHART_ADMIN_STATE,
        actionTimeout: 20_000,
      },
    },
    {
      name: 'orgchart-phone',
      testMatch: /org-chart\/(phone|a11y|visual)\.spec\.ts/,
      dependencies: ['orgchart-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        hasTouch: true,
        reducedMotion: 'reduce',
        storageState: CHART_ADMIN_STATE,
        actionTimeout: 20_000,
      },
    },
    {
      name: 'orgchart-perf',
      testMatch: /org-chart\/perf\.spec\.ts/,
      ...speedTests,
      dependencies: ['orgchart', 'orgchart-phone'],
      // A busy shared machine can stall the browser for seconds: one retry, never more.
      retries: 1,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        storageState: CHART_ADMIN_STATE,
      },
    },
    {
      name: 'orgchart-flow',
      testMatch: /org-chart\/(flow|scope)\.spec\.ts/,
      dependencies: ['orgchart-perf'],
      retries: 1,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    // Rules studio (WP-06). Need the database: DATABASE_URL points at an e2e database. `rules-setup`
    // restores the seeded rules and prepares drafts; the screen checks run first (1440 and 360),
    // then the flows that change the rules, one after another.
    { name: 'rules-setup', testMatch: /rules\/setup\.spec\.ts/ },
    {
      name: 'rules',
      testMatch: /rules\/screens\.spec\.ts/,
      dependencies: ['rules-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        storageState: RULES_ADMIN_STATE,
      },
    },
    {
      name: 'rules-phone',
      testMatch: /rules\/screens\.spec\.ts/,
      dependencies: ['rules-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        hasTouch: true,
        reducedMotion: 'reduce',
        storageState: RULES_ADMIN_STATE,
      },
    },
    {
      name: 'rules-flow',
      testMatch: /rules\/(flow|signoff|keyboard)\.spec\.ts/,
      dependencies: ['rules', 'rules-phone'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    // ── Employee records (WP-12). Need the database: DATABASE_URL points at an e2e database.
    // `people-setup` restores the demo people data and signs in HR, a manager and an employee; the
    // screen checks run first (1440 and 360), then the flows that change the data, in order.
    { name: 'people-setup', testMatch: /people\/setup\.spec\.ts/ },
    {
      name: 'people',
      testMatch: /people\/screens\.spec\.ts/,
      dependencies: ['people-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        storageState: HR_STATE,
        actionTimeout: 20_000,
      },
    },
    {
      name: 'people-phone',
      testMatch: /people\/screens\.spec\.ts/,
      dependencies: ['people-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        hasTouch: true,
        reducedMotion: 'reduce',
        storageState: HR_STATE,
        actionTimeout: 20_000,
      },
    },
    {
      name: 'people-flow',
      testMatch: /people\/(flow|excel|keyboard|scope)\.spec\.ts/,
      dependencies: ['people', 'people-phone'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    // ── Hiring and career page (WP-13). Need the database: DATABASE_URL points at an e2e database.
    // `hiring-setup` restores the demo requisitions and opening and signs in the HR administrator
    // the screen checks share; the read-only screen checks run first (1440 and 360 px), then the
    // end-to-end flow, then the checks that change the demo opening (take it down, close it).
    // E2E_HIRING_ONLY=true runs these without the organisation projects before them (they use
    // none of their data), for working on this package alone.
    {
      name: 'hiring-setup',
      testMatch: /hiring\/setup\.spec\.ts/,
      dependencies: process.env.E2E_HIRING_ONLY ? [] : ['orgchart-flow', 'people-flow'],
    },
    {
      name: 'hiring',
      testMatch: /hiring\/screens\.spec\.ts/,
      dependencies: ['hiring-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        storageState: HIRING_ADMIN_STATE,
        actionTimeout: 20_000,
      },
    },
    {
      name: 'hiring-phone',
      testMatch: /hiring\/screens\.spec\.ts/,
      dependencies: ['hiring-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        hasTouch: true,
        reducedMotion: 'reduce',
        storageState: HIRING_ADMIN_STATE,
        actionTimeout: 20_000,
      },
    },
    {
      name: 'hiring-flow',
      testMatch: /hiring\/flow\.spec\.ts/,
      dependencies: ['hiring', 'hiring-phone'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    {
      // Own project: it restores the demo data, so it must not overlap the flow above.
      name: 'hiring-keyboard',
      testMatch: /hiring\/keyboard\.spec\.ts/,
      dependencies: ['hiring-flow'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    {
      name: 'hiring-safety',
      testMatch: /hiring\/safety\.spec\.ts/,
      dependencies: ['hiring-keyboard'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    // ── Pipeline and candidates (WP-14). Need the database: DATABASE_URL points at an e2e database.
    // `pipeline-setup` restores the demo opening with seven invented candidates and signs in the HR
    // administrator the screen checks share; the read-only screen checks run first (1440 and 360
    // px), then the flows that change the data, one after another. E2E_PIPELINE_ONLY=true skips the
    // other packages' projects before it (it uses none of their data).
    {
      name: 'pipeline-setup',
      testMatch: /pipeline\/setup\.spec\.ts/,
      dependencies: process.env.E2E_PIPELINE_ONLY ? [] : ['hiring-safety'],
    },
    {
      name: 'pipeline',
      testMatch: /pipeline\/screens\.spec\.ts/,
      dependencies: ['pipeline-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        storageState: PIPELINE_HR_STATE,
        actionTimeout: 20_000,
      },
    },
    {
      name: 'pipeline-phone',
      testMatch: /pipeline\/screens\.spec\.ts/,
      dependencies: ['pipeline-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        hasTouch: true,
        reducedMotion: 'reduce',
        storageState: PIPELINE_HR_STATE,
        actionTimeout: 20_000,
      },
    },
    // The checks below restore the demo data, so each is its own project: they run one after another.
    {
      name: 'pipeline-flow',
      testMatch: /pipeline\/flow\.spec\.ts/,
      dependencies: ['pipeline', 'pipeline-phone'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    {
      name: 'pipeline-keyboard',
      testMatch: /pipeline\/keyboard\.spec\.ts/,
      dependencies: ['pipeline-flow'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    {
      name: 'pipeline-safety',
      testMatch: /pipeline\/safety\.spec\.ts/,
      dependencies: ['pipeline-keyboard'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    {
      name: 'pipeline-perf',
      testMatch: /pipeline\/perf\.spec\.ts/,
      ...speedTests,
      dependencies: ['pipeline-safety'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    // ── Compensation setup (WP-30). Need the database: DATABASE_URL points at an e2e database.
    // `comp-setup` restores the demo structure, pay and settings, signs in the HR maker, a second
    // HR administrator and a manager, and makes one invented draft that breaks the wage rule; the
    // screen checks run first (1440 and 360 px), then the flows that change data, in order.
    { name: 'comp-setup', testMatch: /compensation\/setup\.spec\.ts/ },
    {
      name: 'comp',
      testMatch: /compensation\/screens\.spec\.ts/,
      dependencies: ['comp-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        storageState: COMP_MAKER_STATE,
        actionTimeout: 20_000,
      },
    },
    {
      name: 'comp-phone',
      testMatch: /compensation\/screens\.spec\.ts/,
      dependencies: ['comp-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        hasTouch: true,
        reducedMotion: 'reduce',
        storageState: COMP_MAKER_STATE,
        actionTimeout: 20_000,
      },
    },
    {
      name: 'comp-flow',
      testMatch: /compensation\/(flow|keyboard|scope|today)\.spec\.ts/,
      dependencies: ['comp', 'comp-phone'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    // ── Revisions, loans and increments, the compensation part (WP-38). Need the database. `rev-setup`
    // restores the compensation demo data, signs in two HR administrators, the head of projects and a
    // login with no person record, gives the site engineer (POS-0012) pay and opens one increment
    // cycle; the three screens run first (1440 and 360 px, words asserted, no pictures here), then the
    // story: a revision proposed and approved by two people, an increment proposed by the manager and
    // approved in bulk. `rev-cleanup` puts the compensation demo data back. It shares the compensation
    // data with `comp`, so in the whole suite it waits for that group; E2E_REV_ONLY=true runs it alone.
    {
      name: 'rev-setup',
      testMatch: /revisions\/setup\.spec\.ts/,
      teardown: 'rev-cleanup',
      dependencies: process.env.E2E_REV_ONLY ? [] : ['comp-flow'],
    },
    { name: 'rev-cleanup', testMatch: /revisions\/cleanup\.spec\.ts/ },
    {
      name: 'rev',
      testMatch: /revisions\/screens\.spec\.ts/,
      dependencies: ['rev-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        storageState: REV_HR_STATE,
        actionTimeout: 20_000,
      },
    },
    {
      name: 'rev-phone',
      testMatch: /revisions\/screens\.spec\.ts/,
      dependencies: ['rev-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        hasTouch: true,
        reducedMotion: 'reduce',
        storageState: REV_HR_STATE,
        actionTimeout: 20_000,
      },
    },
    // The story changes data, so it runs after the screen checks.
    {
      name: 'rev-flow',
      testMatch: /revisions\/flow\.spec\.ts/,
      dependencies: ['rev', 'rev-phone'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    // ── Attendance (WP-20). Need the database: DATABASE_URL points at an e2e database, E2E_PORT=3500.
    // `attendance-setup` restores the attendance demo data, fixes the server's clock and signs in an
    // HR administrator, a manager and an employee; the screen checks run first (1440 and 360), then
    // the story and the keyboard path (each restores the demo data it changes, so none overlap).
    // The setup links logins to the seats the employee-records suite also uses, so in the whole suite
    // it waits for every other package; E2E_ATTENDANCE_ONLY=true runs these projects alone.
    {
      name: 'attendance-setup',
      testMatch: /attendance\/setup\.spec\.ts/,
      // Puts the attendance clock file back also when a project of the group failed half-way.
      teardown: 'attendance-cleanup',
      dependencies: process.env.E2E_ATTENDANCE_ONLY ? [] : ['pipeline-perf'],
    },
    { name: 'attendance-cleanup', testMatch: /attendance\/cleanup\.spec\.ts/ },
    {
      name: 'attendance',
      testMatch: /attendance\/screens\.spec\.ts/,
      dependencies: ['attendance-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        storageState: ATTENDANCE_HR_STATE,
        actionTimeout: 20_000,
      },
    },
    {
      name: 'attendance-phone',
      testMatch: /attendance\/screens\.spec\.ts/,
      dependencies: ['attendance-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        hasTouch: true,
        reducedMotion: 'reduce',
        storageState: ATTENDANCE_HR_STATE,
        actionTimeout: 20_000,
      },
    },
    {
      // Own project: it restores the demo data, so it must not overlap the screen checks.
      name: 'attendance-flow',
      testMatch: /attendance\/flow\.spec\.ts/,
      dependencies: ['attendance', 'attendance-phone'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    {
      // Own project: it restores the demo data too, so it runs after the story.
      name: 'attendance-keyboard',
      testMatch: /attendance\/keyboard\.spec\.ts/,
      dependencies: ['attendance-flow'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    {
      // Where attendance happened, on phone-sized screens. It restores the demo data and changes the
      // policy, so it runs last and restores both.
      name: 'attendance-places',
      testMatch: /attendance\/places\.spec\.ts/,
      dependencies: ['attendance-keyboard'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 375, height: 812 },
        hasTouch: true,
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    // ── Interviews and scorecards (WP-15). Need the database: DATABASE_URL points at an e2e database.
    // `interviews-setup` restores the demo candidates and makes the interviews, scorecards, decision,
    // references and checks through the services, and signs in the HR administrator, a panel member
    // and a candidate. The screen checks (1440 and 360 px) change nothing; the flows that change data
    // run one after another. The browser clock is fixed (the interviews are on fixed days), so the
    // calendar reads the same every run. E2E_INTERVIEWS_ONLY=true skips the projects before it.
    {
      name: 'interviews-setup',
      testMatch: /interviews\/setup\.spec\.ts/,
      dependencies: process.env.E2E_INTERVIEWS_ONLY ? [] : ['pipeline-perf'],
    },
    {
      name: 'interviews',
      testMatch: /interviews\/screens\.spec\.ts/,
      dependencies: ['interviews-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        storageState: INTERVIEWS_HR_STATE,
        actionTimeout: 20_000,
      },
    },
    {
      name: 'interviews-phone',
      testMatch: /interviews\/screens\.spec\.ts/,
      dependencies: ['interviews-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        hasTouch: true,
        reducedMotion: 'reduce',
        storageState: INTERVIEWS_HR_STATE,
        actionTimeout: 20_000,
      },
    },
    // The checks below change the demo data, so each is its own project: they run one after another.
    {
      name: 'interviews-flow',
      testMatch: /interviews\/flow\.spec\.ts/,
      dependencies: ['interviews', 'interviews-phone'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    {
      name: 'interviews-keyboard',
      testMatch: /interviews\/keyboard\.spec\.ts/,
      dependencies: ['interviews-flow'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    {
      name: 'interviews-safety',
      testMatch: /interviews\/safety\.spec\.ts/,
      dependencies: ['interviews-keyboard'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    // ── Leave and holidays (WP-22). Need the database: DATABASE_URL points at an e2e database.
    // `leave-setup` removes what an earlier run made (this package's own seats, people and calendar),
    // creates a manager, two employees, a published 2030 calendar and their accrued leave, fixes the
    // server's leave and attendance clocks on 14 March 2030 and signs in two HR administrators, a manager
    // and an employee. The screen checks run first (1440 and 360), then the story, then the keyboard path
    // (each its own project: they change the data). In the whole suite the setup waits for the attendance
    // projects, whose setup clears attendance records; E2E_LEAVE_ONLY=true runs these projects alone.
    {
      name: 'leave-setup',
      testMatch: /leave\/setup\.spec\.ts/,
      // Puts the leave and attendance clock files back also when a project of the group failed half-way.
      teardown: 'leave-cleanup',
      dependencies: process.env.E2E_LEAVE_ONLY ? [] : ['attendance-places'],
    },
    { name: 'leave-cleanup', testMatch: /leave\/cleanup\.spec\.ts/ },
    {
      name: 'leave',
      testMatch: /leave\/screens\.spec\.ts/,
      dependencies: ['leave-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        locale: 'en-GB',
        actionTimeout: 20_000,
      },
    },
    {
      name: 'leave-phone',
      testMatch: /leave\/screens\.spec\.ts/,
      dependencies: ['leave-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        hasTouch: true,
        reducedMotion: 'reduce',
        locale: 'en-GB',
        actionTimeout: 20_000,
      },
    },
    {
      // Own project: it changes the data the screen checks read, so it runs after them.
      name: 'leave-flow',
      testMatch: /leave\/flow\.spec\.ts/,
      dependencies: ['leave-rules-phone'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        locale: 'en-GB',
        actionTimeout: 20_000,
      },
    },
    {
      name: 'leave-keyboard',
      testMatch: /leave\/keyboard\.spec\.ts/,
      dependencies: ['leave-flow'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        locale: 'en-GB',
        actionTimeout: 20_000,
      },
    },
    // The company's leave rules on screen (a refusal, a type's rules, the year end), at both widths;
    // one after the other, because each proposes the same leave year. They run between the screen
    // checks and the story: they need this package's people, whom the keyboard path removes at its end.
    {
      name: 'leave-rules',
      testMatch: /leave\/rules\.spec\.ts/,
      dependencies: ['leave', 'leave-phone'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        locale: 'en-GB',
        actionTimeout: 20_000,
      },
    },
    {
      name: 'leave-rules-phone',
      testMatch: /leave\/rules\.spec\.ts/,
      dependencies: ['leave-rules'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        hasTouch: true,
        reducedMotion: 'reduce',
        locale: 'en-GB',
        actionTimeout: 20_000,
      },
    },
    // ── Offers (WP-16). Need the database: DATABASE_URL points at an e2e database, E2E_PORT=3300.
    // `offers-setup` makes this package's own opening, candidates and three offers (a draft, one in
    // approval, one sent) through the services and signs in the HR administrator and a candidate. The
    // screen checks (1440 and 360 px) change nothing; the flows that change data each run in a project
    // of their own, one after another. `E2E_OFFERS_ONLY=true` skips the projects before it.
    {
      name: 'offers-setup',
      testMatch: /offers\/setup\.spec\.ts/,
      // Runs after every offers project, passed or not: the package's seat and people are removed again.
      teardown: 'offers-cleanup',
      dependencies: process.env.E2E_OFFERS_ONLY ? [] : ['leave-keyboard'],
    },
    { name: 'offers-cleanup', testMatch: /offers\/cleanup\.spec\.ts/ },
    {
      name: 'offers',
      testMatch: /offers\/screens\.spec\.ts/,
      dependencies: ['offers-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        storageState: OFFERS_HR_STATE,
        actionTimeout: 20_000,
      },
    },
    {
      name: 'offers-phone',
      testMatch: /offers\/screens\.spec\.ts/,
      dependencies: ['offers-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        hasTouch: true,
        reducedMotion: 'reduce',
        storageState: OFFERS_HR_STATE,
        actionTimeout: 20_000,
      },
    },
    // The checks below change the data, so each is its own project: they run one after another.
    {
      name: 'offers-flow',
      testMatch: /offers\/flow\.spec\.ts/,
      dependencies: ['offers', 'offers-phone'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    {
      name: 'offers-keyboard',
      testMatch: /offers\/keyboard\.spec\.ts/,
      dependencies: ['offers-flow'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    // ── Period close (WP-21). Need the database: DATABASE_URL points at an e2e database, E2E_PORT=3300.
    // `close-setup` makes this package's own legal entity, three-level team and worked days for 26 June to
    // 25 July 2031, signs in two HR administrators (one prepares the close, the other approves it), three
    // managers and an employee, and fixes the servers' clocks (period close, attendance, leave) on Monday
    // 28 July 2031. The screen checks (1440 and 360 px) change nothing; the story closes the period and
    // the keyboard path uses the period before it. `close-cleanup` (teardown) puts the clocks back and
    // removes the team. `E2E_CLOSE_ONLY=true` skips the projects before it.
    {
      name: 'close-setup',
      testMatch: /period-close\/setup\.spec\.ts/,
      teardown: 'close-cleanup',
      dependencies: process.env.E2E_CLOSE_ONLY ? [] : ['offers-keyboard'],
    },
    { name: 'close-cleanup', testMatch: /period-close\/cleanup\.spec\.ts/ },
    {
      name: 'close',
      testMatch: /period-close\/screens\.spec\.ts/,
      dependencies: ['close-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        locale: 'en-GB',
        actionTimeout: 20_000,
      },
    },
    {
      name: 'close-phone',
      testMatch: /period-close\/screens\.spec\.ts/,
      dependencies: ['close-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        hasTouch: true,
        reducedMotion: 'reduce',
        locale: 'en-GB',
        actionTimeout: 20_000,
      },
    },
    {
      // Own project: it changes the data the screen checks read, so it runs after them.
      name: 'close-flow',
      testMatch: /period-close\/flow\.spec\.ts/,
      dependencies: ['close', 'close-phone'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        locale: 'en-GB',
        actionTimeout: 20_000,
      },
    },
    {
      name: 'close-keyboard',
      testMatch: /period-close\/keyboard\.spec\.ts/,
      dependencies: ['close-flow'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        locale: 'en-GB',
        actionTimeout: 20_000,
      },
    },
    // ── Candidate portal and verification desk (WP-17). Need the database: DATABASE_URL points at an e2e
    // database. `onboarding-setup` makes this package's own opening, candidates with accepted offers (the
    // cases open by the hook) and two HR logins; the screen checks run first (1440 and 360 px), then the
    // main flow, then the keyboard-only check, one after another. E2E_ONBOARDING_ONLY=true skips the other
    // packages' projects before it (it uses none of their data).
    {
      name: 'onboarding-setup',
      testMatch: /onboarding\/setup\.spec\.ts/,
      // Runs after every onboarding project, passed or not: the package's seat, cases and people are removed again.
      teardown: 'onboarding-cleanup',
      dependencies: process.env.E2E_ONBOARDING_ONLY ? [] : ['close-keyboard'],
    },
    { name: 'onboarding-cleanup', testMatch: /onboarding\/cleanup\.spec\.ts/ },
    {
      name: 'onboarding',
      testMatch: /onboarding\/screens\.spec\.ts/,
      dependencies: ['onboarding-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        storageState: ONB_HR_STATE,
        actionTimeout: 20_000,
      },
    },
    {
      name: 'onboarding-phone',
      testMatch: /onboarding\/screens\.spec\.ts/,
      dependencies: ['onboarding-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        hasTouch: true,
        reducedMotion: 'reduce',
        storageState: ONB_HR_STATE,
        actionTimeout: 20_000,
      },
    },
    // The checks below change the data, so each is its own project: they run one after another.
    {
      name: 'onboarding-flow',
      testMatch: /onboarding\/flow\.spec\.ts/,
      dependencies: ['onboarding', 'onboarding-phone'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    {
      name: 'onboarding-keyboard',
      testMatch: /onboarding\/keyboard\.spec\.ts/,
      dependencies: ['onboarding-flow'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    // The company's own joining forms (kit.spec.ts): imports the invented demo kit, fills and signs it on a
    // phone and at a desk, and removes the kit again.
    {
      name: 'onboarding-kit',
      testMatch: /onboarding\/kit\.spec\.ts/,
      dependencies: ['onboarding-keyboard'],
      fullyParallel: false,
      use: { ...devices['Desktop Chrome'], reducedMotion: 'reduce', actionTimeout: 20_000 },
    },
    // ── Joining, policies, welcome and probation (WP-18). Need the database: DATABASE_URL points at an e2e
    // database. `joining-setup` makes a manager and a buddy with seats of their own, joiners whose offers are
    // accepted through the offers services (the joinings open by the hook) and the logins the specs use; one
    // joiner is converted so the probation and the staff welcome page have someone to show. Screen checks
    // first (1440 and 360 px), then the main flow, then the keyboard-only check, one after another.
    // E2E_JOINING_ONLY=true skips the other packages' projects before it (it uses none of their data).
    {
      name: 'joining-setup',
      testMatch: /joining\/setup\.spec\.ts/,
      // Runs after every joining project, passed or not: the package's seats, joiners and people are removed again.
      teardown: 'joining-cleanup',
      dependencies: process.env.E2E_JOINING_ONLY ? [] : ['onboarding-keyboard'],
    },
    { name: 'joining-cleanup', testMatch: /joining\/cleanup\.spec\.ts/ },
    {
      name: 'joining',
      testMatch: /joining\/screens\.spec\.ts/,
      dependencies: ['joining-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        storageState: JNG_HR_STATE,
        actionTimeout: 20_000,
      },
    },
    {
      name: 'joining-phone',
      testMatch: /joining\/screens\.spec\.ts/,
      dependencies: ['joining-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        hasTouch: true,
        reducedMotion: 'reduce',
        storageState: JNG_HR_STATE,
        actionTimeout: 20_000,
      },
    },
    // The checks below change the data, so each is its own project: they run one after another.
    {
      name: 'joining-flow',
      testMatch: /joining\/flow\.spec\.ts/,
      dependencies: ['joining', 'joining-phone'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    {
      name: 'joining-keyboard',
      testMatch: /joining\/keyboard\.spec\.ts/,
      dependencies: ['joining-flow'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    // ── Monthly payroll run (WP-33). Need the database: DATABASE_URL points at an e2e database. `payroll-setup`
    // makes this package's own legal entity, team, paid August and September 2026, October's closed attendance
    // and a supplementary run in draft, and signs in four payroll people and a reader; the screen checks run
    // first (1440 and 360 px, light and dark), then the main flow, then the keyboard-only check, one after
    // another. `payroll-cleanup` (teardown) removes the team and the runs. E2E_PAYROLL_ONLY=true skips the
    // other packages' projects before it (it uses none of their data).
    {
      name: 'payroll-setup',
      testMatch: /payroll\/setup\.spec\.ts/,
      teardown: 'payroll-cleanup',
      dependencies: process.env.E2E_PAYROLL_ONLY ? [] : ['joining-keyboard'],
    },
    { name: 'payroll-cleanup', testMatch: /payroll\/cleanup\.spec\.ts/ },
    {
      name: 'payroll',
      testMatch: /payroll\/screens\.spec\.ts/,
      dependencies: ['payroll-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        storageState: PAYROLL_PREPARER_STATE,
        actionTimeout: 20_000,
      },
    },
    {
      name: 'payroll-phone',
      testMatch: /payroll\/screens\.spec\.ts/,
      dependencies: ['payroll-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        hasTouch: true,
        reducedMotion: 'reduce',
        storageState: PAYROLL_PREPARER_STATE,
        actionTimeout: 20_000,
      },
    },
    // The checks below change the data, so each is its own project: they run one after another.
    {
      name: 'payroll-flow',
      testMatch: /payroll\/flow\.spec\.ts/,
      dependencies: ['payroll', 'payroll-phone'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    {
      name: 'payroll-keyboard',
      testMatch: /payroll\/keyboard\.spec\.ts/,
      dependencies: ['payroll-flow'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    // ── Home, team and organisation spaces and the approvals inbox (WP-24). Need the database:
    // DATABASE_URL points at an e2e database, E2E_PORT=3200. `home-setup` makes this package's own legal
    // entity, a lead with three people, leave and corrections waiting for her and for HR, and signs in two
    // HR administrators, the lead and an employee; the server's attendance and leave clocks are fixed on
    // Friday 6 November 2026. The screen checks (1440 and 360 px, light and dark) change nothing; the story
    // and the keyboard checks run one after another. `home-cleanup` (teardown) removes the team and puts the
    // clocks back. E2E_HOME_ONLY=true skips the other packages' projects before it.
    {
      name: 'home-setup',
      testMatch: /home\/setup\.spec\.ts/,
      teardown: 'home-cleanup',
      dependencies: process.env.E2E_HOME_ONLY ? [] : ['payroll-keyboard'],
    },
    { name: 'home-cleanup', testMatch: /home\/cleanup\.spec\.ts/ },
    {
      name: 'home',
      testMatch: /home\/screens\.spec\.ts/,
      dependencies: ['home-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        storageState: HOME_EMPLOYEE_STATE,
        actionTimeout: 20_000,
      },
    },
    {
      name: 'home-phone',
      testMatch: /home\/screens\.spec\.ts/,
      dependencies: ['home-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        hasTouch: true,
        reducedMotion: 'reduce',
        storageState: HOME_EMPLOYEE_STATE,
        actionTimeout: 20_000,
      },
    },
    // The checks below change the data, so each is its own project: they run one after another.
    {
      name: 'home-flow',
      testMatch: /home\/flow\.spec\.ts/,
      dependencies: ['home', 'home-phone'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    {
      name: 'home-keyboard',
      testMatch: /home\/(keyboard|palette)\.spec\.ts/,
      dependencies: ['home-flow'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    // ── Payroll outputs (WP-34): payslips, the register, bank files and payment status, the journal and cost
    // reports. `payout-setup` makes its own legal entity, team, locked August, September and supplementary runs
    // and the worker's outputs, and signs in the people; the screens run first (1440 and 360 px, light and
    // dark), then the main flow, then the keyboard-only check, one after another. `payout-cleanup`
    // (teardown) removes the team, the runs and what they produced. E2E_PAYOUT_ONLY=true skips the other
    // packages' projects before it (it uses none of their data).
    {
      name: 'payout-setup',
      testMatch: /payroll-outputs\/setup\.spec\.ts/,
      teardown: 'payout-cleanup',
      dependencies: process.env.E2E_PAYOUT_ONLY ? [] : ['home-keyboard'],
    },
    { name: 'payout-cleanup', testMatch: /payroll-outputs\/cleanup\.spec\.ts/ },
    {
      name: 'payout',
      testMatch: /payroll-outputs\/screens\.spec\.ts/,
      dependencies: ['payout-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        storageState: PAYOUT_MAKER_STATE,
        actionTimeout: 20_000,
      },
    },
    {
      name: 'payout-phone',
      testMatch: /payroll-outputs\/screens\.spec\.ts/,
      dependencies: ['payout-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        hasTouch: true,
        reducedMotion: 'reduce',
        storageState: PAYOUT_ASHA_STATE,
        actionTimeout: 20_000,
      },
    },
    // The checks below change the data, so each is its own project: they run one after another.
    {
      name: 'payout-flow',
      testMatch: /payroll-outputs\/flow\.spec\.ts/,
      dependencies: ['payout', 'payout-phone'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        storageState: PAYOUT_VIEWER_STATE,
        actionTimeout: 20_000,
      },
    },
    {
      name: 'payout-keyboard',
      testMatch: /payroll-outputs\/keyboard\.spec\.ts/,
      dependencies: ['payout-flow'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    // Payslip, register and settlement layouts: the layout screen and its preview at 1440 and 360 px,
    // then (desktop) a change sent for approval and turned down, so nothing is left in force. No pictures.
    {
      name: 'payout-documents',
      testMatch: /payroll-outputs\/documents\.spec\.ts/,
      dependencies: ['payout-keyboard'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    {
      name: 'payout-documents-phone',
      testMatch: /payroll-outputs\/documents\.spec\.ts/,
      dependencies: ['payout-documents'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        hasTouch: true,
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    // Expenses (WP-40). `exp-setup` makes its own legal entity, team and claims at every stage (the demo
    // organisation's policy and categories are put back first), then the screens in light and dark at 1440
    // and 360 px, then the main flow (a claim filed on a phone, checked, approved, paid with salary and
    // separately, an emergency claim, the voucher, the Tally file and the dashboard), then the
    // keyboard-only check, one after another. `exp-cleanup` removes everything it made.
    {
      name: 'exp-setup',
      testMatch: /expenses\/setup\.spec\.ts/,
      teardown: 'exp-cleanup',
      dependencies: process.env.E2E_EXP_ONLY ? [] : ['payout-keyboard'],
    },
    { name: 'exp-cleanup', testMatch: /expenses\/cleanup\.spec\.ts/ },
    {
      name: 'exp',
      testMatch: /expenses\/screens\.spec\.ts/,
      dependencies: ['exp-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        storageState: EXP_FINANCE_STATE,
        actionTimeout: 20_000,
      },
    },
    {
      name: 'exp-phone',
      testMatch: /expenses\/screens\.spec\.ts/,
      dependencies: ['exp-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        hasTouch: true,
        reducedMotion: 'reduce',
        storageState: EXP_ASHA_STATE,
        actionTimeout: 20_000,
      },
    },
    // The checks below change the data, so each is its own project: they run one after another.
    {
      name: 'exp-flow',
      testMatch: /expenses\/flow\.spec\.ts/,
      dependencies: ['exp', 'exp-phone'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        storageState: EXP_PAYER_STATE,
        actionTimeout: 20_000,
      },
    },
    {
      name: 'exp-keyboard',
      testMatch: /expenses\/keyboard\.spec\.ts/,
      dependencies: ['exp-flow'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        storageState: EXP_VERIFIER_STATE,
        actionTimeout: 20_000,
      },
    },
    // ── Statutory filings and calendar (WP-36): the compliance calendar, the filing wizard (members, the payroll
    // comparison, the return file, challan and confirmation), the registers and the settings. `stat-setup` makes
    // its own legal entity, team and locked August (with outputs), a person with no UAN and a person covered by
    // ESI, and signs in a payroll maker, a second payroll person, an HR administrator and a director; the
    // screens run first (1440 and 360 px, light and dark), then the main flow, then the keyboard-only check, one
    // after another. `stat-cleanup` (teardown) removes the team, the run, the filings and what they produced.
    // E2E_STAT_ONLY=true skips the other packages' projects before it (it uses none of their data).
    {
      name: 'stat-setup',
      testMatch: /statutory\/setup\.spec\.ts/,
      teardown: 'stat-cleanup',
      dependencies: process.env.E2E_STAT_ONLY ? [] : ['exp-keyboard'],
    },
    { name: 'stat-cleanup', testMatch: /statutory\/cleanup\.spec\.ts/ },
    {
      name: 'stat',
      testMatch: /statutory\/screens\.spec\.ts/,
      dependencies: ['stat-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        storageState: STAT_MAKER_STATE,
        actionTimeout: 20_000,
      },
    },
    {
      name: 'stat-phone',
      testMatch: /statutory\/screens\.spec\.ts/,
      dependencies: ['stat-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        hasTouch: true,
        reducedMotion: 'reduce',
        storageState: STAT_MAKER_STATE,
        actionTimeout: 20_000,
      },
    },
    // The checks below change the data, so each is its own project: they run one after another.
    {
      name: 'stat-flow',
      testMatch: /statutory\/flow\.spec\.ts/,
      dependencies: ['stat', 'stat-phone'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        storageState: STAT_DIRECTOR_STATE,
        actionTimeout: 20_000,
      },
    },
    {
      name: 'stat-keyboard',
      testMatch: /statutory\/keyboard\.spec\.ts/,
      dependencies: ['stat-flow'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    // ── Full and final settlement, statutory bonus and gratuity (WP-37). `fnf-setup` makes its own legal
    // entity, team, locked August, a September run that pays one leaver's approved settlement (the run locks
    // only because it matches the approved figures), two more leavers (a draft and one being checked), the
    // September gratuity provision and a 2026-27 bonus run, and signs in a payroll maker, a second payroll
    // person, an HR administrator and the paid leaver. The screens run first (1440 and 360 px, light and
    // dark), then the main flow, then the keyboard-only check, one after another. `fnf-cleanup` (teardown)
    // removes everything it made. E2E_FNF_ONLY=true skips the other packages' projects before it.
    {
      name: 'fnf-setup',
      testMatch: /settlements\/setup\.spec\.ts/,
      teardown: 'fnf-cleanup',
      dependencies: process.env.E2E_FNF_ONLY ? [] : ['stat-keyboard'],
    },
    { name: 'fnf-cleanup', testMatch: /settlements\/cleanup\.spec\.ts/ },
    {
      name: 'fnf',
      testMatch: /settlements\/screens\.spec\.ts/,
      dependencies: ['fnf-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        storageState: FNF_MAKER_STATE,
        actionTimeout: 20_000,
      },
    },
    {
      name: 'fnf-phone',
      testMatch: /settlements\/screens\.spec\.ts/,
      dependencies: ['fnf-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        hasTouch: true,
        reducedMotion: 'reduce',
        storageState: FNF_MAKER_STATE,
        actionTimeout: 20_000,
      },
    },
    // The checks below change the data, so each is its own project: they run one after another.
    {
      name: 'fnf-flow',
      testMatch: /settlements\/flow\.spec\.ts/,
      dependencies: ['fnf', 'fnf-phone'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        storageState: FNF_VERIFIER_STATE,
        actionTimeout: 20_000,
      },
    },
    {
      name: 'fnf-keyboard',
      testMatch: /settlements\/keyboard\.spec\.ts/,
      dependencies: ['fnf-flow'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        storageState: FNF_APPROVER_STATE,
        actionTimeout: 20_000,
      },
    },
    // WP-39: a payment to a former employee. A team of its own (legal entity `WPX`, made in the spec's
    // beforeAll and removed by `fnf-cleanup`): the bonus run approved, September paid, Dev paid after exit
    // in a supplementary run by four people, the outputs and his payment advice. Signs in Dev himself.
    {
      name: 'fnf-after-exit',
      testMatch: /settlements\/after-exit\.spec\.ts/,
      dependencies: ['fnf-keyboard'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        storageState: FNF_MAKER_STATE,
        actionTimeout: 20_000,
      },
    },
    // ── Assets, record changes, moves and celebrations (WP-55; AST-01, PPL-06, PPL-07, PPL-10). Need the
    // database and MinIO. `ast-setup` makes five invented people on seats of their own (AST-*), their own
    // equipment and kit, and signs in two HR people and one employee; the screens run first (1440 and 360 px,
    // light and dark), then the story (kit signed on a phone, address change, promotion with its letter, exit
    // recovery), then the keyboard check. `ast-cleanup` (teardown) removes only this package's rows.
    // E2E_AST_ONLY=true skips the projects before it (it uses none of their data).
    {
      name: 'ast-setup',
      testMatch: /assets\/setup\.spec\.ts/,
      teardown: 'ast-cleanup',
      dependencies: process.env.E2E_AST_ONLY ? [] : ['fnf-after-exit'],
    },
    { name: 'ast-cleanup', testMatch: /assets\/cleanup\.spec\.ts/ },
    {
      name: 'ast',
      testMatch: /(assets|movements)\/screens\.spec\.ts/,
      dependencies: ['ast-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        locale: 'en-GB',
        storageState: AST_HR_STATE,
        actionTimeout: 20_000,
      },
    },
    {
      name: 'ast-phone',
      testMatch: /(assets|movements)\/screens\.spec\.ts/,
      dependencies: ['ast-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        hasTouch: true,
        reducedMotion: 'reduce',
        locale: 'en-GB',
        storageState: AST_HR_STATE,
        actionTimeout: 20_000,
      },
    },
    {
      name: 'ast-flow',
      testMatch: /assets\/flow\.spec\.ts/,
      dependencies: ['ast', 'ast-phone'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        locale: 'en-GB',
        actionTimeout: 20_000,
      },
    },
    {
      name: 'ast-keyboard',
      testMatch: /assets\/keyboard\.spec\.ts/,
      dependencies: ['ast-flow'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        locale: 'en-GB',
        storageState: AST_HR_STATE,
        actionTimeout: 20_000,
      },
    },
    // ── Offboarding (WP-54; OFF-01..06). Needs the database and MinIO. `off-setup` makes invented people on
    // seats of their own (OFF-*: a manager and four people reporting to them), desks that clear items and two
    // HR people, one approved resignation for the screens, and signs everyone in; the screens run first (1440
    // and 360 px, light and dark), then the story (resign → accept → approve → clearance → settlement →
    // left → letters → vacant seat and requisition; then a termination), then the set-aside stories, then
    // the keyboard check.
    // `off-cleanup` (teardown) removes only this package's rows. E2E_OFF_ONLY=true skips the projects before
    // it (it uses none of their data).
    {
      name: 'off-setup',
      testMatch: /offboarding\/setup\.spec\.ts/,
      teardown: 'off-cleanup',
      dependencies: process.env.E2E_OFF_ONLY ? [] : ['ast-keyboard'],
    },
    { name: 'off-cleanup', testMatch: /offboarding\/cleanup\.spec\.ts/ },
    {
      name: 'off',
      testMatch: /offboarding\/screens\.spec\.ts/,
      dependencies: ['off-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        locale: 'en-GB',
        storageState: OFF_HR_STATE,
        actionTimeout: 20_000,
      },
    },
    {
      name: 'off-phone',
      testMatch: /offboarding\/screens\.spec\.ts/,
      dependencies: ['off-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        hasTouch: true,
        reducedMotion: 'reduce',
        locale: 'en-GB',
        storageState: OFF_HR_STATE,
        actionTimeout: 20_000,
      },
    },
    {
      name: 'off-flow',
      testMatch: /offboarding\/flow\.spec\.ts/,
      dependencies: ['off', 'off-phone'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        locale: 'en-GB',
        actionTimeout: 20_000,
      },
    },
    {
      // A resignation beside a hidden request: a story with pictures of its own at both widths.
      name: 'off-aside',
      testMatch: /offboarding\/set-aside\.spec\.ts/,
      dependencies: ['off-flow'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        locale: 'en-GB',
        actionTimeout: 20_000,
      },
    },
    {
      name: 'off-keyboard',
      testMatch: /offboarding\/keyboard\.spec\.ts/,
      dependencies: ['off-aside'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        locale: 'en-GB',
        actionTimeout: 20_000,
      },
    },
    // ── Absence without notice. `absence-setup` makes an HR administrator and a person whose day
    // records stop, on a seat of their own; `absence` walks the case screen and the person's own page
    // (words, accessibility and no sideways scroll at both widths and themes; no pictures).
    // `absence-cleanup` (teardown) removes only this package's rows. E2E_ABSENCE_ONLY=true skips the
    // projects before it (it uses none of their data).
    {
      name: 'absence-setup',
      testMatch: /absence\/setup\.spec\.ts/,
      teardown: 'absence-cleanup',
      dependencies: process.env.E2E_ABSENCE_ONLY ? [] : ['off-keyboard'],
    },
    { name: 'absence-cleanup', testMatch: /absence\/cleanup\.spec\.ts/ },
    {
      name: 'absence',
      testMatch: /absence\/case\.spec\.ts/,
      dependencies: ['absence-setup'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        reducedMotion: 'reduce',
        locale: 'en-GB',
        actionTimeout: 20_000,
      },
    },
    // ── Goals, reviews and feedback (WP-50). `goals-setup` makes its own legal entity, team and logins (an employee,
    // a second employee, a team lead, a head, a director, an HR administrator and an HR executive), the goals with
    // their check-ins, an annual cycle taken to calibration and a half-year cycle left open, feedback and a 1:1,
    // and fixes the server's clock on Monday 3 May 2027, 10:00 in India; the screens run first (1440 and 360 px,
    // light and dark, words and structure, no pictures), then the release story and the other changes on screen,
    // one after another, with the keyboard-only checks inside it. `goals-cleanup` (teardown) removes everything it
    // made and puts the clock file back. E2E_GOALS_ONLY=true skips the other packages' projects before it.
    {
      name: 'goals-setup',
      testMatch: /performance\/setup\.spec\.ts/,
      teardown: 'goals-cleanup',
      dependencies: process.env.E2E_GOALS_ONLY ? [] : ['off-keyboard'],
    },
    { name: 'goals-cleanup', testMatch: /performance\/cleanup\.spec\.ts/ },
    {
      name: 'goals',
      testMatch: /performance\/screens\.spec\.ts/,
      dependencies: ['goals-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        storageState: PERF_ASHA_STATE,
        actionTimeout: 20_000,
      },
    },
    {
      name: 'goals-phone',
      testMatch: /performance\/screens\.spec\.ts/,
      dependencies: ['goals-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        hasTouch: true,
        reducedMotion: 'reduce',
        storageState: PERF_ASHA_STATE,
        actionTimeout: 20_000,
      },
    },
    // The checks below change the data, so they are their own project: they run one after another.
    {
      name: 'goals-flow',
      testMatch: /performance\/flow\.spec\.ts/,
      dependencies: ['goals', 'goals-phone'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    // ── Loans and salary advances (WP-38; CMP-10). `loan-setup` makes its own legal entity (WPL) and team,
    // raises two loans (one waiting for approval, one approved and paid out) and signs in an employee, an HR
    // administrator who raises loans, a second HR administrator who approves and a payroll person who pays
    // out; the three screens run first (1440 and 360 px, light and dark, words asserted), then the story
    // (ask → approve → pay out → schedule; a pause), one after another. Loans work on the real day and the
    // story fixes no clock. `loan-cleanup` (teardown) removes everything it made. E2E_LOAN_ONLY=true skips
    // the projects before it (it uses none of their data). In the whole chain it follows `goals-flow`,
    // and the shell project follows it.
    {
      name: 'loan-setup',
      testMatch: /loans\/setup\.spec\.ts/,
      teardown: 'loan-cleanup',
      dependencies: process.env.E2E_LOAN_ONLY ? [] : ['goals-flow'],
    },
    { name: 'loan-cleanup', testMatch: /loans\/cleanup\.spec\.ts/ },
    {
      name: 'loan',
      testMatch: /loans\/screens\.spec\.ts/,
      dependencies: ['loan-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        storageState: LOAN_HR_STATE,
        actionTimeout: 20_000,
      },
    },
    {
      name: 'loan-phone',
      testMatch: /loans\/screens\.spec\.ts/,
      dependencies: ['loan-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        hasTouch: true,
        reducedMotion: 'reduce',
        storageState: LOAN_HR_STATE,
        actionTimeout: 20_000,
      },
    },
    // The story changes the data, so it runs after the screens.
    {
      name: 'loan-flow',
      testMatch: /loans\/flow\.spec\.ts/,
      dependencies: ['loan', 'loan-phone'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        storageState: LOAN_PAYER_STATE,
        actionTimeout: 20_000,
      },
    },
    // Travel (WP-42). `trv-setup` makes its own legal entity and team, signs in two travellers, their manager, a
    // verifier, a finance approver and a person who pays, and a trip at every stage; the server's clocks are
    // fixed on Monday 28 September 2026, 10:00 in India. The screens come first (`trv` at 1440 px,
    // `trv-phone` at 360 px, light and dark), then the story told once on a desktop (`trv-flow`) and once on
    // a phone (`trv-flow-phone`), one after the other: a trip asked for within the entitlement, approved, its
    // advance paid, travelled and settled with the balance paid to the traveller, and a second trip settled
    // with the balance recovered. `trv-cleanup` (teardown) removes the team, the trips and their claims.
    // E2E_TRV_ONLY=true skips the other packages' projects before it (it uses none of their data).
    {
      name: 'trv-setup',
      testMatch: /travel\/setup\.spec\.ts/,
      teardown: 'trv-cleanup',
      dependencies: process.env.E2E_TRV_ONLY ? [] : ['loan-flow'],
    },
    { name: 'trv-cleanup', testMatch: /travel\/cleanup\.spec\.ts/ },
    {
      name: 'trv',
      testMatch: /travel\/screens\.spec\.ts/,
      dependencies: ['trv-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    {
      name: 'trv-phone',
      testMatch: /travel\/screens\.spec\.ts/,
      dependencies: ['trv-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        hasTouch: true,
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    // The flows change the data (each starts by clearing its traveller's trips), so they run after the screens.
    {
      name: 'trv-flow',
      testMatch: /travel\/flow\.spec\.ts/,
      dependencies: ['trv', 'trv-phone'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    {
      name: 'trv-flow-phone',
      testMatch: /travel\/flow\.spec\.ts/,
      dependencies: ['trv-flow'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        hasTouch: true,
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    // Each approval and payment step done on screen by the person it belongs to, once on a desktop and once on a phone.
    {
      name: 'trv-walk',
      testMatch: /travel\/walk\.spec\.ts/,
      dependencies: ['trv-flow-phone'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    {
      name: 'trv-walk-phone',
      testMatch: /travel\/walk\.spec\.ts/,
      dependencies: ['trv-walk'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        hasTouch: true,
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    // ── Help desk, grievance and POSH (WP-53). `help-setup` signs in the people of the story (an employee, the person
    // she complains about, a help desk worker, an HR administrator and an administrator outside the committee, and the
    // committee: a presiding member, a member and an external member) and seats the Internal Committee. The screens
    // run first (`help` at 1440 px, `help-phone` at 360 px, light and dark, words and structure, no pictures), then
    // the story once on a desktop (`help-flow`) and once on a phone (`help-flow-phone`): a question asked and
    // answered with the clock stopped while it waits, the FAQ, and a complaint raised through the wizard and taken up
    // by the committee. `help-hidden` then signs in as HR, the administrator and a desk worker and finds no trace of
    // the matter. `help-cleanup` (teardown) removes everything made. E2E_HELP_ONLY=true skips the other packages'
    // projects before it (it uses none of their data). Last of the packages before the shell pictures.
    {
      name: 'help-setup',
      testMatch: /helpdesk\/setup\.spec\.ts/,
      teardown: 'help-cleanup',
      dependencies: process.env.E2E_HELP_ONLY ? [] : ['trv-walk-phone'],
    },
    { name: 'help-cleanup', testMatch: /helpdesk\/cleanup\.spec\.ts/ },
    {
      name: 'help',
      testMatch: /helpdesk\/screens\.spec\.ts/,
      dependencies: ['help-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    {
      name: 'help-phone',
      testMatch: /helpdesk\/screens\.spec\.ts/,
      dependencies: ['help-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        hasTouch: true,
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    // The story changes the data, so it runs after the screens, one width after the other.
    {
      name: 'help-flow',
      testMatch: /helpdesk\/flow\.spec\.ts/,
      dependencies: ['help', 'help-phone'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    {
      name: 'help-flow-phone',
      testMatch: /helpdesk\/flow\.spec\.ts/,
      dependencies: ['help-flow'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        hasTouch: true,
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    {
      name: 'help-hidden',
      testMatch: /helpdesk\/hidden\.spec\.ts/,
      dependencies: ['help-flow-phone'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    // ── Timesheets (WP-23). `sheets-setup` makes its own legal entity (WTS) with two technicians and
    // their lead; the story of one week is told at 1440 px (`sheets`) and then at 360 px
    // (`sheets-phone`); `sheets-cleanup` (teardown) removes the team and its weeks. The story uses the
    // server's own date (last week). E2E_SHEETS_ONLY=true skips the other packages' projects before it.
    {
      name: 'sheets-setup',
      testMatch: /timesheets\/setup\.spec\.ts/,
      teardown: 'sheets-cleanup',
      dependencies: process.env.E2E_SHEETS_ONLY ? [] : ['help-hidden'],
    },
    { name: 'sheets-cleanup', testMatch: /timesheets\/cleanup\.spec\.ts/ },
    {
      name: 'sheets',
      testMatch: /timesheets\/flow\.spec\.ts/,
      dependencies: ['sheets-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    {
      name: 'sheets-phone',
      testMatch: /timesheets\/flow\.spec\.ts/,
      dependencies: ['sheets'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        hasTouch: true,
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    // ── Petty cash (WP-43). `petty-setup` signs in a custodian, an accounts person and a director and opens a
    // float with one voucher. The screens run first (`petty` at 1440 px, `petty-phone` at 360 px, light and dark,
    // words and amounts, no pictures), then the day told once at each width on a float of its own
    // (`petty-flow`, `petty-flow-phone`): a voucher with a bill, a replenishment approved and received, and a day
    // closed short with the difference reviewed. `petty-cleanup` (teardown) removes everything made.
    // E2E_PETTY_ONLY=true skips the other packages' projects before it (it uses none of their data).
    {
      name: 'petty-setup',
      testMatch: /petty-cash\/setup\.spec\.ts/,
      teardown: 'petty-cleanup',
      dependencies: process.env.E2E_PETTY_ONLY ? [] : ['analytics-flow'],
    },
    { name: 'petty-cleanup', testMatch: /petty-cash\/cleanup\.spec\.ts/ },
    {
      name: 'petty',
      testMatch: /petty-cash\/screens\.spec\.ts/,
      dependencies: ['petty-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    {
      name: 'petty-phone',
      testMatch: /petty-cash\/screens\.spec\.ts/,
      dependencies: ['petty-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        hasTouch: true,
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    {
      name: 'petty-flow',
      testMatch: /petty-cash\/flow\.spec\.ts/,
      dependencies: ['petty', 'petty-phone'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    {
      name: 'petty-flow-phone',
      testMatch: /petty-cash\/flow\.spec\.ts/,
      dependencies: ['petty-flow'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        hasTouch: true,
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    // ── Benefits and insurance (WP-45). `benefits-setup` makes a team in a legal entity of its own, a health
    // policy offered to that entity alone and one approved enrolment. The screens run first (`benefits` at 1440 px,
    // `benefits-phone` at 360 px, light and dark, words and structure, no pictures), then the story once at each
    // width (`benefits-flow`, `benefits-flow-phone`): an employee enrols with a dependant, HR approves, the
    // insurer's list is downloaded and a claim recorded. `benefits-cleanup` (teardown) removes everything made.
    // E2E_BENEFITS_ONLY=true skips the other packages' projects before it (it uses none of their data).
    {
      name: 'benefits-setup',
      testMatch: /benefits\/setup\.spec\.ts/,
      teardown: 'benefits-cleanup',
      dependencies: process.env.E2E_BENEFITS_ONLY ? [] : ['petty-flow-phone'],
    },
    { name: 'benefits-cleanup', testMatch: /benefits\/cleanup\.spec\.ts/ },
    {
      name: 'benefits',
      testMatch: /benefits\/screens\.spec\.ts/,
      dependencies: ['benefits-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    {
      name: 'benefits-phone',
      testMatch: /benefits\/screens\.spec\.ts/,
      dependencies: ['benefits-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        hasTouch: true,
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    {
      name: 'benefits-flow',
      testMatch: /benefits\/flow\.spec\.ts/,
      dependencies: ['benefits', 'benefits-phone'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    {
      name: 'benefits-flow-phone',
      testMatch: /benefits\/flow\.spec\.ts/,
      dependencies: ['benefits-flow'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        hasTouch: true,
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    // ── Recognition, surveys and announcements (WP-51). `engage-setup` makes a department of invented people for
    // each width and an anonymous survey five of them have answered; `engage` (1440 px) and `engage-phone` (360 px)
    // then thank, answer, read the results and publish and acknowledge an announcement. `engage-cleanup`
    // (teardown) removes everything made. E2E_ENGAGE_ONLY=true skips the other packages' projects before it.
    {
      name: 'engage-setup',
      testMatch: /engagement\/setup\.spec\.ts/,
      teardown: 'engage-cleanup',
      dependencies: process.env.E2E_ENGAGE_ONLY ? [] : ['benefits-flow-phone'],
    },
    { name: 'engage-cleanup', testMatch: /engagement\/cleanup\.spec\.ts/ },
    {
      name: 'engage',
      testMatch: /engagement\/flow\.spec\.ts/,
      dependencies: ['engage-setup'],
      use: { ...devices['Desktop Chrome'], reducedMotion: 'reduce', actionTimeout: 20_000 },
    },
    {
      name: 'engage-phone',
      testMatch: /engagement\/flow\.spec\.ts/,
      dependencies: ['engage-setup'],
      use: { ...devices['Desktop Chrome'], reducedMotion: 'reduce', actionTimeout: 20_000 },
    },
    // ── Learning and skills (WP-52). `learn-setup` signs in a team lead, two technicians and an HR administrator
    // and makes a team of its own with a rule, two sessions today and an assessment. The screens run first (`learn`
    // at 1440 px, `learn-phone` at 360 px, light and dark, words and structure, no pictures), then the story once on
    // a desktop and once on a phone (`learn-flow`, `learn-flow-phone`): a certificate added and confirmed, an
    // assignment done through a session, the tracking list exported, an assessment passed. `learn-cleanup`
    // (teardown) removes everything made. E2E_LEARN_ONLY=true skips the other packages' projects before it.
    {
      name: 'learn-setup',
      testMatch: /learning\/setup\.spec\.ts/,
      teardown: 'learn-cleanup',
      dependencies: process.env.E2E_LEARN_ONLY ? [] : ['engage-phone'],
    },
    { name: 'learn-cleanup', testMatch: /learning\/cleanup\.spec\.ts/ },
    {
      name: 'learn',
      testMatch: /learning\/screens\.spec\.ts/,
      dependencies: ['learn-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    {
      name: 'learn-phone',
      testMatch: /learning\/screens\.spec\.ts/,
      dependencies: ['learn-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        hasTouch: true,
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    // The story changes the data, so it runs after the screens, one width after the other.
    {
      name: 'learn-flow',
      testMatch: /learning\/flow\.spec\.ts/,
      dependencies: ['learn', 'learn-phone'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    {
      name: 'learn-flow-phone',
      testMatch: /learning\/flow\.spec\.ts/,
      dependencies: ['learn-flow'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        hasTouch: true,
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    // Day codes, the company muster and late arrivals. `muster-setup` adds one person's late arrivals of last
    // month and signs in an HR administrator; `muster` (1440 px) and `muster-phone` (360 px) read the four
    // screens in light and dark, then `muster-flow` saves codes and a layout, makes the file and confirms a
    // deduction, and `muster-keyboard` does the codes, the layout preview and "Confirm all" without a mouse. `muster-cleanup` (teardown) removes what was made. It changes the day codes every screen shows,
    // so in the whole chain it runs after the other packages. E2E_MUSTER_ONLY=true skips them.
    {
      name: 'muster-setup',
      testMatch: /muster\/setup\.spec\.ts/,
      teardown: 'muster-cleanup',
      dependencies: process.env.E2E_MUSTER_ONLY ? [] : ['shell', 'engage'],
    },
    { name: 'muster-cleanup', testMatch: /muster\/cleanup\.spec\.ts/ },
    {
      name: 'muster',
      testMatch: /muster\/screens\.spec\.ts/,
      dependencies: ['muster-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        storageState: MUSTER_HR_STATE,
        actionTimeout: 20_000,
      },
    },
    {
      name: 'muster-phone',
      testMatch: /muster\/screens\.spec\.ts/,
      dependencies: ['muster-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        hasTouch: true,
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    {
      name: 'muster-keyboard',
      testMatch: /muster\/keyboard\.spec\.ts/,
      dependencies: ['muster-flow'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    {
      name: 'muster-flow',
      testMatch: /muster\/flow\.spec\.ts/,
      dependencies: ['muster', 'muster-phone'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    // ── Automation (WP-61b). `automation-setup` signs an administrator in; `automation` (1440 px) and
    // `automation-phone` (360 px) write and switch on a rule, add a webhook address and open the task
    // list. `automation-cleanup` (teardown) removes what was made. E2E_AUTOMATION_ONLY=true skips the
    // other packages' projects before it.
    {
      name: 'automation-setup',
      testMatch: /automation\/setup\.spec\.ts/,
      teardown: 'automation-cleanup',
      dependencies: process.env.E2E_AUTOMATION_ONLY ? [] : ['muster-keyboard'],
    },
    { name: 'automation-cleanup', testMatch: /automation\/cleanup\.spec\.ts/ },
    {
      name: 'automation',
      testMatch: /automation\/flow\.spec\.ts/,
      dependencies: ['automation-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        storageState: AUTO_ADMIN_STATE,
        actionTimeout: 20_000,
      },
    },
    {
      name: 'automation-phone',
      testMatch: /automation\/flow\.spec\.ts/,
      dependencies: ['automation-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        hasTouch: true,
        reducedMotion: 'reduce',
        storageState: AUTO_ADMIN_STATE,
        actionTimeout: 20_000,
      },
    },
    // ── The shell (sidebar, top bar, phone tab bar) per kind of signed-in person: the only pictures that show
    // it, since every other picture is of a page's main content region (e2e/shared/screen.ts). Last of the
    // packages, so adding a module only ever touches this project's pictures. E2E_SHELL_ONLY=true skips the
    // projects before it (it uses none of their data).
    // Data migration and backup (WP-64). `live-setup` signs in an administrator and an HR administrator and records a
    // good backup with a passed restore test; `live` (1440 px) and `live-phone` (360 px) read the backup screen and
    // the go-live checklist in light and dark, words asserted. `live-cleanup` (teardown) removes what it made.
    // E2E_LIVE_ONLY=true skips the other packages' projects before it (it uses none of their data).
    {
      name: 'live-setup',
      testMatch: /golive\/setup\.spec\.ts/,
      teardown: 'live-cleanup',
      dependencies: process.env.E2E_LIVE_ONLY ? [] : ['trv-walk-phone'],
    },
    { name: 'live-cleanup', testMatch: /golive\/cleanup\.spec\.ts/ },
    {
      name: 'live',
      testMatch: /golive\/screens\.spec\.ts/,
      dependencies: ['live-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    {
      name: 'live-phone',
      testMatch: /golive\/screens\.spec\.ts/,
      dependencies: ['live-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        hasTouch: true,
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    {
      name: 'shell',
      testMatch: /shell\/shell\.spec\.ts/,
      dependencies: process.env.E2E_SHELL_ONLY ? [] : ['learn-flow-phone'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    {
      name: 'shell-phone',
      testMatch: /shell\/shell\.spec\.ts/,
      // After `shell`: both borrow the same seats of the demo organisation (the person cases).
      dependencies: ['shell'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        hasTouch: true,
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    // ── Incentives (WP-44). `inc-setup` makes its own legal entity (VINCEN) and team, a slab scheme approved
    // by a second person, inputs for August and September, and the August cycle computed, verified, approved
    // and paid; it signs in an employee, a person who computes, a verifier from payroll, a second HR
    // administrator who approves and an executive who enters inputs. The screens run first (`inc` at 1440 px,
    // `inc-phone` at 360 px, light and dark, words asserted), then the story (`inc-flow`): September computed,
    // verified, approved, and the employee's own statement. Incentives work on the real day; no clock is
    // pinned. `inc-cleanup` (teardown) removes everything it made. E2E_INC_ONLY=true skips the other packages'
    // projects before it (it uses none of their data). In the whole chain it is the last of the packages,
    // after the shell pictures.
    {
      name: 'inc-setup',
      testMatch: /incentives\/setup\.spec\.ts/,
      teardown: 'inc-cleanup',
      dependencies: process.env.E2E_INC_ONLY ? [] : ['shell-phone'],
    },
    { name: 'inc-cleanup', testMatch: /incentives\/cleanup\.spec\.ts/ },
    {
      name: 'inc',
      testMatch: /incentives\/screens\.spec\.ts/,
      dependencies: ['inc-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    {
      name: 'inc-phone',
      testMatch: /incentives\/screens\.spec\.ts/,
      dependencies: ['inc-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        hasTouch: true,
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    // The story changes the data, so it runs after the screens.
    {
      name: 'inc-flow',
      testMatch: /incentives\/flow\.spec\.ts/,
      dependencies: ['inc', 'inc-phone'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    // Reports and dashboards (WP-60). `reports-setup` makes its own legal entity (REP) and team, so a
    // manager's figures are exact, and signs in its lead and an HR administrator. `reports` (1440 px)
    // and then `reports-phone` (360 px): two dashboards, two reports with a download (Excel at once,
    // PDF made by the worker's pass run from the test), light and dark, words and figures asserted.
    // `reports-cleanup` (teardown) removes what it made. E2E_REPORTS_ONLY=true skips the other
    // packages' projects before it.
    {
      name: 'reports-setup',
      testMatch: /reports\/setup\.spec\.ts/,
      teardown: 'reports-cleanup',
      dependencies: process.env.E2E_REPORTS_ONLY ? [] : ['inc-flow'],
    },
    { name: 'reports-cleanup', testMatch: /reports\/cleanup\.spec\.ts/ },
    {
      name: 'reports',
      testMatch: /reports\/screens\.spec\.ts/,
      dependencies: ['reports-setup'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    {
      name: 'reports-phone',
      testMatch: /reports\/screens\.spec\.ts/,
      dependencies: ['reports'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        hasTouch: true,
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    // ── The yearly tax declaration. `tax-setup` makes its own legal entity (WPT) and team with approved pay,
    // signs in two employees and a payroll person and sets the year's dates; `tax` (1440 px) and then
    // `tax-phone` (360 px) each declare for a person of their own, send a proof and verify it, words and
    // amounts asserted, axe checked. It reads at 28 October 2026 through the payroll clock file, so it runs
    // after the other packages. `tax-cleanup` (teardown) removes everything it made. E2E_TAX_ONLY=true
    // skips the other packages' projects before it (it uses none of their data).
    {
      name: 'tax-setup',
      testMatch: /\/tax\/setup\.spec\.ts/,
      teardown: 'tax-cleanup',
      dependencies: process.env.E2E_TAX_ONLY ? [] : ['inc-flow'],
    },
    { name: 'tax-cleanup', testMatch: /\/tax\/cleanup\.spec\.ts/ },
    {
      name: 'tax',
      testMatch: /\/tax\/flow\.spec\.ts/,
      dependencies: ['tax-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    // After the desktop story, so the queue never holds both at once.
    {
      name: 'tax-phone',
      testMatch: /\/tax\/flow\.spec\.ts/,
      dependencies: ['tax'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        hasTouch: true,
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    // ── Opening pay and tax figures. `openpay-setup` makes its own legal entity (WPO) and team, two payroll
    // people, an HR administrator and a draft October run; `openpay` (1440 px) and then `openpay-phone`
    // (360 px) each meet the block, import a file with errors and one without, approve it and record a
    // statement for people of their own. `openpay-cleanup` removes everything. E2E_OPENPAY_ONLY=true
    // skips the other packages' projects before it.
    {
      name: 'openpay-setup',
      testMatch: /\/openpay\/setup\.spec\.ts/,
      teardown: 'openpay-cleanup',
      dependencies: process.env.E2E_OPENPAY_ONLY ? [] : ['tax-phone'],
    },
    { name: 'openpay-cleanup', testMatch: /\/openpay\/cleanup\.spec\.ts/ },
    {
      name: 'openpay',
      testMatch: /\/openpay\/flow\.spec\.ts/,
      dependencies: ['openpay-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    {
      name: 'openpay-phone',
      testMatch: /\/openpay\/flow\.spec\.ts/,
      dependencies: ['openpay'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        hasTouch: true,
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    // A real site from empty: the setup screen, then every navigation entry (own server; see above).
    {
      name: 'real-site',
      testMatch: /real-site\/.*\.spec\.ts/,
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        baseURL: `http://localhost:${realPort}`,
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    // Access administration on the real site, after the setup above: a second administrator, a login
    // for an imported person used through its invitation (1440), and another at phone width (360).
    {
      name: 'real-site-access',
      testMatch: /real-site-access\/desktop\.spec\.ts/,
      dependencies: ['real-site'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        baseURL: `http://localhost:${realPort}`,
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    {
      name: 'real-site-access-phone',
      testMatch: /real-site-access\/phone\.spec\.ts/,
      dependencies: ['real-site-access'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        baseURL: `http://localhost:${realPort}`,
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        hasTouch: true,
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    // Pictures of access administration's own screens, after both flows above.
    {
      name: 'real-site-access-screens',
      testMatch: /real-site-access\/screens\.spec\.ts/,
      dependencies: ['real-site-access-phone'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        baseURL: `http://localhost:${realPort}`,
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    {
      name: 'real-site-access-screens-phone',
      testMatch: /real-site-access\/screens\.spec\.ts/,
      dependencies: ['real-site-access-screens'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        baseURL: `http://localhost:${realPort}`,
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        hasTouch: true,
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    // Company set-up on the real site, after the whole access chain: that chain needs the site to have
    // one administrator until it appoints the second, and this one uses the two it leaves.
    {
      name: 'real-site-company',
      testMatch: /real-site-company\/.*\.spec\.ts/,
      dependencies: ['real-site-access-screens-phone'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        baseURL: `http://localhost:${realPort}`,
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    // ── Hiring analytics (WP-19). Writes its own requisitions with fixed days, reads the figures at
    // 1440 and 360 px, then the flow that records a cost; the teardown removes the rows again.
    // E2E_ANALYTICS_ONLY=true runs these without the hiring projects before them.
    {
      name: 'analytics-setup',
      testMatch: /analytics\/setup\.spec\.ts/,
      dependencies: process.env.E2E_ANALYTICS_ONLY ? [] : ['interviews-safety', 'sheets-phone'],
      teardown: 'analytics-cleanup',
    },
    { name: 'analytics-cleanup', testMatch: /analytics\/cleanup\.spec\.ts/ },
    {
      name: 'analytics',
      testMatch: /analytics\/screens\.spec\.ts/,
      dependencies: ['analytics-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    {
      name: 'analytics-phone',
      testMatch: /analytics\/screens\.spec\.ts/,
      dependencies: ['analytics-setup'],
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 360, height: 780 },
        deviceScaleFactor: 2,
        hasTouch: true,
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    {
      name: 'analytics-flow',
      testMatch: /analytics\/flow\.spec\.ts/,
      dependencies: ['analytics', 'analytics-phone'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    // Demo mode of the hosted dev site (own server and database; see above). Appended last.
    {
      name: 'demo',
      testMatch: /demo\/.*\.spec\.ts/,
      testIgnore: /demo\/(tour|sweep)\.spec\.ts/,
      use: {
        ...devices['Desktop Chrome'],
        baseURL: `http://localhost:${demoPort}`,
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    // The demo story's tour of every sign-in and area: after `demo`, one test at a time (the file
    // runs serially), so its many routes do not compile on the dev server beside demo's own tests.
    {
      name: 'demo-tour',
      testMatch: /demo\/tour\.spec\.ts/,
      dependencies: ['demo'],
      fullyParallel: false,
      use: {
        ...devices['Desktop Chrome'],
        baseURL: `http://localhost:${demoPort}`,
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
    // The sweep of empty screens (its own GitHub group `demo-sweep`, never part of `demo`): every
    // demo sign-in opens every screen it can reach on the story's untouched data, and any empty
    // message that is not on the allow-list fails. E2E_SWEEP_PEOPLE picks the sign-ins of one lane.
    {
      name: 'demo-sweep',
      testMatch: /demo\/sweep\.spec\.ts/,
      use: {
        ...devices['Desktop Chrome'],
        baseURL: `http://localhost:${demoPort}`,
        viewport: { width: 1440, height: 900 },
        reducedMotion: 'reduce',
        actionTimeout: 20_000,
      },
    },
  ],
  webServer: [
    {
      command: `pnpm exec next dev --port ${port}`,
      url: `http://localhost:${port}/showcase`,
      reuseExistingServer: false,
      // A busy shared machine can take minutes to compile the first page.
      timeout: 420_000,
      // The sign-in tests need Better Auth to see the server's own origin, and read the one-time
      // codes the test-only sender writes to OTP_FILE (impossible in production, see
      // src/server/test-otp-sender.ts). DATABASE_URL comes from the caller (use a dedicated database).
      env: {
        ...(process.env as Record<string, string>),
        APP_URL: `http://localhost:${port}`,
        SOLARHR_E2E_OTP_FILE: OTP_FILE,
        // Attendance browser tests tell the server what time it is (ignored in production).
        ATTENDANCE_TEST_CLOCK_FILE: ATTENDANCE_CLOCK_FILE,
        // Leave browser tests tell the server what time it is for leave (ignored in production).
        LEAVE_TEST_CLOCK_FILE: LEAVE_CLOCK_FILE,
        // Period-close browser tests tell the server what time it is for verification and close (ignored in production).
        CLOSE_TEST_CLOCK_FILE: CLOSE_CLOCK_FILE,
        // Payroll-run browser tests tell the server what time it is for the run (ignored in production).
        PAYROLL_TEST_CLOCK_FILE: PAYROLL_CLOCK_FILE,
        // Expenses browser tests tell the server what time it is for claims (ignored in production).
        EXPENSES_TEST_CLOCK_FILE: EXPENSES_CLOCK_FILE,
        // Travel browser tests tell the server what time it is for trips (ignored in production).
        TRAVEL_TEST_CLOCK_FILE: TRAVEL_CLOCK_FILE,
        // Goals and reviews browser tests tell the server what time it is for performance (ignored in production).
        PERFORMANCE_TEST_CLOCK_FILE: PERFORMANCE_CLOCK_FILE,
        // Resume reading counts as set up when a key exists. The pipeline tests read resumes with a fake
        // extractor in the test process; the web server never calls the service.
        ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY || 'e2e-key-never-sent-anywhere',
      },
    },
    ...(demoRun
      ? [
          {
            // A built app (see `builtApp` above) is started as a deployment starts it; the release step
            // before it still runs as a development process, as it does for the dev server.
            command: builtApp
              ? `pnpm --filter @solarhr/module-demo e2e:prepare && NODE_ENV=production pnpm exec next start --port ${demoPort}`
              : `pnpm --filter @solarhr/module-demo e2e:prepare && pnpm exec next dev --port ${demoPort}`,
            url: `http://localhost:${demoPort}/api/health`,
            reuseExistingServer: false,
            timeout: 600_000,
            env: {
              ...(process.env as Record<string, string>),
              DATABASE_URL: demoDatabaseUrl,
              DEMO_DATABASE_URL: demoDatabaseUrl,
              APP_URL: `http://localhost:${demoPort}`,
              NEXT_DIST_DIR: '.next-demo',
              DEMO_MODE: 'true',
              SITE_PASSWORD: 'e2e-site-password',
            },
          },
        ]
      : []),
    ...(realRun
      ? [
          {
            command: `pnpm --filter @solarhr/module-demo e2e:prepare-real && pnpm exec next dev --port ${realPort}`,
            url: `http://localhost:${realPort}/api/health`,
            reuseExistingServer: false,
            timeout: 600_000,
            env: {
              ...(process.env as Record<string, string>),
              DATABASE_URL: realDatabaseUrl,
              REAL_DATABASE_URL: realDatabaseUrl,
              APP_URL: `http://localhost:${realPort}`,
              NEXT_DIST_DIR: '.next-real',
              DEMO_MODE: 'false',
              AUTH_ORG_SLUG: 'example-real',
              SETUP_CODE: REAL_SETUP_CODE,
            },
          },
        ]
      : []),
  ],
});
