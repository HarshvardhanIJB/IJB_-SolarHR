/*
 * The test jobs of .github/workflows/check.yml: which Vitest projects (one per package, see
 * vitest.config.ts) run in which job, the proof that every test file runs in exactly one job, and each
 * job's suite durations.
 *
 *   node .github/scripts/test-jobs.mjs matrix                  the jobs, for the workflow's matrix
 *   node .github/scripts/test-jobs.mjs check <listing>         fails unless every test file is in one job
 *   node .github/scripts/test-jobs.mjs flags <job> <listing>   the job's `--project=` flags
 *   node .github/scripts/test-jobs.mjs times <job> <results>   the job's durations, slowest first
 *
 * <listing> is the output of `vitest list --filesOnly --json` (every test file with its project) and
 * <results> the file Vitest's `json` reporter writes.
 *
 * To rebalance: move a project's name from one job to another below. Slow suites are kept apart (the web
 * routers, the demo story, the payroll run and its outputs). A project named in no job runs in `rest`,
 * so a new package needs no line here; naming one in two jobs, or naming one that does not exist, fails
 * the `check`.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { relative, sep } from 'node:path';

/** The job that takes every project no other job names. */
const REST = 'rest';

const JOBS = {
  web: ['@solarhr/web'],
  core: [
    'repo',
    '@solarhr/core',
    '@solarhr/db',
    '@solarhr/worker',
    '@solarhr/ui',
    '@solarhr/rules',
    '@solarhr/payroll',
  ],
  payroll: [
    '@solarhr/module-payroll-run',
    '@solarhr/module-payroll-outputs',
    '@solarhr/module-statutory',
    '@solarhr/module-tax-declarations',
    '@solarhr/module-period-close',
    '@solarhr/module-compensation',
    '@solarhr/module-incentives',
    '@solarhr/module-loans',
  ],
  demo: [
    '@solarhr/module-demo',
    '@solarhr/module-home',
    '@solarhr/module-reports',
    '@solarhr/module-go-live',
    '@solarhr/module-backup',
    '@solarhr/module-helpdesk',
    '@solarhr/module-engagement',
    '@solarhr/module-learning',
    '@solarhr/module-performance',
  ],
  people: [
    '@solarhr/module-settlements',
    '@solarhr/module-offboarding',
    '@solarhr/module-people',
    '@solarhr/module-movements',
    '@solarhr/module-org',
    '@solarhr/module-assets',
  ],
  [REST]: [],
};

const root = process.cwd();
const fail = (lines) => {
  for (const line of lines) console.error(`::error::${line}`);
  process.exit(1);
};

/** Every test file Vitest would run, as a path from the repository root, with its project. */
function readListing(path) {
  const raw = readFileSync(path, 'utf8');
  let entries;
  try {
    entries = JSON.parse(raw);
  } catch {
    fail([`${path} is not JSON. It begins: ${raw.slice(0, 300).replace(/\s+/g, ' ')}`]);
  }
  if (!Array.isArray(entries) || entries.length === 0) fail([`${path} lists no test file.`]);
  return entries.map((entry) => {
    const file = typeof entry === 'string' ? entry : entry.file;
    const project = typeof entry === 'string' ? undefined : entry.projectName;
    if (typeof file !== 'string') {
      fail([`An entry of ${path} names no file: ${JSON.stringify(entry).slice(0, 200)}`]);
    }
    return { file: relative(root, file).split(sep).join('/'), project };
  });
}

/** Each job's projects, with `rest` filled from the listing. Fails on a project in two jobs or in none. */
function assign(listing) {
  const problems = [];
  const known = [...new Set(listing.map((entry) => entry.project))];
  if (known.includes(undefined)) {
    const some = listing.filter((entry) => entry.project === undefined).slice(0, 3);
    problems.push(
      `The listing gives no project for ${some.map((entry) => entry.file).join(', ')}: this script needs Vitest's project names.`,
    );
  }
  const named = new Map();
  for (const [job, projects] of Object.entries(JOBS)) {
    for (const project of projects) {
      if (named.has(project)) {
        problems.push(`Project ${project} is named in two jobs: ${named.get(project)} and ${job}.`);
      }
      named.set(project, job);
      if (!known.includes(project)) {
        problems.push(`Job ${job} names ${project}, which has no test file (renamed or removed?).`);
      }
    }
  }
  const jobs = Object.fromEntries(
    Object.entries(JOBS).map(([job, projects]) => [
      job,
      job === REST ? known.filter((project) => project && !named.has(project)).sort() : projects,
    ]),
  );
  return { jobs, problems };
}

/** Test files git tracks (Playwright's `.spec.ts` files are the browser tests, not these). */
function trackedTestFiles() {
  return execFileSync('git', ['ls-files'], { encoding: 'utf8', maxBuffer: 64_000_000 })
    .split('\n')
    .filter((file) => /\.test\.[cm]?[jt]sx?$/.test(file));
}

function check(listingPath) {
  const listing = readListing(listingPath);
  const { jobs, problems } = assign(listing);
  const jobOf = new Map();
  for (const [job, projects] of Object.entries(jobs)) {
    for (const project of projects) jobOf.set(project, job);
  }
  // How many jobs run each file: one, unless two projects include it or its project is in no job.
  const runs = new Map();
  for (const { file, project } of listing) {
    const list = runs.get(file) ?? [];
    list.push(jobOf.get(project) ?? `no job (project ${project})`);
    runs.set(file, list);
  }
  for (const [file, list] of runs) {
    if (list.length > 1)
      problems.push(`${file} would run ${list.length} times: ${list.join(', ')}.`);
    else if (list[0].startsWith('no job')) problems.push(`${file} is in ${list[0]}.`);
  }
  // A test file no project includes would be listed nowhere and run nowhere.
  const tracked = trackedTestFiles();
  for (const file of tracked) {
    if (!runs.has(file)) problems.push(`${file} is a test file that no Vitest project includes.`);
  }
  for (const file of runs.keys()) {
    if (!tracked.includes(file))
      problems.push(`${file} is listed by Vitest but not tracked by git.`);
  }

  const rows = Object.entries(jobs).map(([job, projects]) => {
    const files = listing.filter((entry) => projects.includes(entry.project)).length;
    return { job, files, projects };
  });
  const total = rows.reduce((sum, row) => sum + row.files, 0);
  const table = [
    '| Job | Test files | Projects |',
    '| --- | --- | --- |',
    ...rows.map((row) => `| ${row.job} | ${row.files} | ${row.projects.join(', ')} |`),
    `| all | ${total} | ${tracked.length} test files tracked, ${runs.size} listed by Vitest |`,
  ].join('\n');
  console.log(table);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${table}\n`);
  const counts = rows.map((row) => `${row.job} ${row.files}`).join(', ');
  if (problems.length) fail(problems.slice(0, 40));
  console.log(
    `::notice title=Every test file in exactly one job::${total} files in ${rows.length} jobs (${counts}); ${tracked.length} tracked, ${runs.size} listed.`,
  );
}

function flags(job, listingPath) {
  const { jobs, problems } = assign(readListing(listingPath));
  if (problems.length) fail(problems);
  const projects = jobs[job];
  if (!projects) fail([`Unknown job: ${job}. Known: ${Object.keys(jobs).join(' ')}`]);
  // A job with nothing to run is a mistake in the table above, not a pass.
  if (projects.length === 0)
    fail([`Job ${job} has no project: remove it from the table or give it one.`]);
  console.log(projects.map((project) => `--project=${project}`).join(' '));
}

function matrix() {
  const line = `matrix=${JSON.stringify({ include: Object.keys(JOBS).map((job) => ({ job })) })}`;
  console.log(line);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${line}\n`);
}

/** The package a test file belongs to, as a short folder name. */
function packageOf(file) {
  const parts = file.split('/');
  if (parts[0] === 'packages' && parts[1] === 'modules') return `modules/${parts[2]}`;
  if (parts[0] === 'packages' || parts[0] === 'apps') return `${parts[0]}/${parts[1]}`;
  return parts[0];
}

function times(job, resultsPath) {
  let results;
  try {
    results = JSON.parse(readFileSync(resultsPath, 'utf8'));
  } catch {
    console.log(`::notice title=Durations, ${job}::No results file: the tests did not finish.`);
    return;
  }
  const files = (results.testResults ?? []).map((result) => ({
    file: relative(root, result.name).split(sep).join('/'),
    seconds: Math.max(0, (result.endTime - result.startTime) / 1000),
  }));
  const byPackage = new Map();
  for (const { file, seconds } of files) {
    byPackage.set(packageOf(file), (byPackage.get(packageOf(file)) ?? 0) + seconds);
  }
  const sum = files.reduce((total, entry) => total + entry.seconds, 0);
  const starts = (results.testResults ?? []).map((result) => result.startTime);
  const ends = (results.testResults ?? []).map((result) => result.endTime);
  const clock = files.length ? (Math.max(...ends) - Math.min(...starts)) / 1000 : 0;
  const whole = (seconds) => `${Math.round(seconds)} s`;
  const packages = [...byPackage].sort((a, b) => b[1] - a[1]);
  const slowest = [...files].sort((a, b) => b.seconds - a.seconds).slice(0, 12);
  const text = [
    `${files.length} files, ${whole(clock)} on the clock, ${whole(sum)} added up (files run side by side).`,
    `By package: ${packages.map(([name, seconds]) => `${name} ${whole(seconds)}`).join('; ')}`,
    `Slowest files: ${slowest.map((entry) => `${entry.file} ${whole(entry.seconds)}`).join('; ')}`,
  ];
  console.log(text.join('\n'));
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      [
        `### Durations, ${job}`,
        '',
        text[0],
        '',
        '| Package | Seconds added up |',
        '| --- | --- |',
        ...packages.map(([name, seconds]) => `| ${name} | ${Math.round(seconds)} |`),
        '',
        '| Slowest files | Seconds |',
        '| --- | --- |',
        ...slowest.map((entry) => `| ${entry.file} | ${Math.round(entry.seconds)} |`),
        '',
      ].join('\n'),
    );
  }
  // One notice the annotations API can return without a signed-in reader.
  console.log(`::notice title=Durations, ${job}::${text.join('%0A').slice(0, 3800)}`);
}

const [command, first, second] = process.argv.slice(2);
if (command === 'matrix') matrix();
else if (command === 'check' && first) check(first);
else if (command === 'flags' && first && second) flags(first, second);
else if (command === 'times' && first && second) times(first, second);
else
  fail([
    'Usage: test-jobs.mjs matrix | check <listing> | flags <job> <listing> | times <job> <results>',
  ]);
