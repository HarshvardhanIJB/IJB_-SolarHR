/*
 * The test jobs of .github/workflows/check.yml: which test files run in which job, the proof that every
 * test file runs in exactly one job, and each job's suite durations.
 *
 *   node .github/scripts/test-jobs.mjs matrix                         the jobs, for the workflow's matrix
 *   node .github/scripts/test-jobs.mjs check <listing>                fails unless every file is in one job
 *   node .github/scripts/test-jobs.mjs flags <job> <listing>          the job's arguments for `vitest run`
 *   node .github/scripts/test-jobs.mjs verify <job> <listing> <own>   fails unless Vitest picks the job's files
 *   node .github/scripts/test-jobs.mjs times <job> <results>          the job's durations, slowest first
 *
 * <listing> is the output of `vitest list --filesOnly --json` (every test file with its project), <own>
 * the same with the job's arguments, and <results> the file Vitest's `json` reporter writes.
 *
 * The table below names, for each job, whole Vitest projects (one per package, see vitest.config.ts) and
 * single test files (a path from the repository root). A file named on its own runs in that job; every
 * other file runs in the job that names its project; whatever is left runs in `rest`, so a new package
 * needs no line here. Naming a file or a project twice, or one that does not exist, fails the `check`.
 *
 * To rebalance: read the "Durations" notices of a run and move a name. Slow suites are kept apart: the
 * demo story, its three dates, the web routers, the payroll run and its outputs.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { relative, sep } from 'node:path';

/** The job that takes every file no other job names, by itself or by its project. */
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
  people: [
    '@solarhr/module-settlements',
    '@solarhr/module-offboarding',
    '@solarhr/module-people',
    '@solarhr/module-movements',
    '@solarhr/module-org',
    '@solarhr/module-assets',
  ],
  home: [
    '@solarhr/module-home',
    '@solarhr/module-reports',
    '@solarhr/module-go-live',
    '@solarhr/module-backup',
    '@solarhr/module-helpdesk',
    '@solarhr/module-engagement',
    '@solarhr/module-learning',
    '@solarhr/module-performance',
  ],
  // The demo package, in parts. These two files run the whole story several times over: on the run of
  // 25 Dec 2026 they took 18 and 21 minutes side by side in one job, and everything else in the package
  // under two minutes.
  'demo-story': ['packages/modules/demo/src/story/story.int.test.ts'],
  'demo-dates': ['packages/modules/demo/src/story/story-dates.int.test.ts'],
  demo: ['@solarhr/module-demo'],
  [REST]: [],
};

const root = process.cwd();
const fail = (lines) => {
  for (const line of lines) console.error(`::error::${line}`);
  process.exit(1);
};
const isFile = (name) => /\.test\.[cm]?[jt]sx?$/.test(name);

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

/**
 * Each job's files. A file goes to the job that names it, else to the job that names its project, else
 * to `rest`: one job for every file, by construction. What can still go wrong is reported: a name used
 * twice, a name that matches nothing, a file listed under two projects, a job left with no file.
 */
function assign(listing) {
  const problems = [];
  if (listing.some((entry) => entry.project === undefined)) {
    const some = listing.filter((entry) => entry.project === undefined).slice(0, 3);
    problems.push(
      `The listing gives no project for ${some.map((entry) => entry.file).join(', ')}: this script needs Vitest's project names.`,
    );
  }
  const projects = new Set(listing.map((entry) => entry.project));
  const files = new Set(listing.map((entry) => entry.file));
  const jobOfName = new Map();
  for (const [job, names] of Object.entries(JOBS)) {
    for (const name of names) {
      if (jobOfName.has(name)) {
        problems.push(`${name} is named in two jobs: ${jobOfName.get(name)} and ${job}.`);
      }
      jobOfName.set(name, job);
      if (!(isFile(name) ? files : projects).has(name)) {
        problems.push(
          `Job ${job} names ${name}, which Vitest does not list (renamed or removed?).`,
        );
      }
    }
  }
  const jobs = Object.fromEntries(Object.keys(JOBS).map((job) => [job, { files: [] }]));
  const seen = new Map();
  for (const { file, project } of listing) {
    const job = jobOfName.get(file) ?? jobOfName.get(project) ?? REST;
    jobs[job].files.push({ file, project });
    if (seen.has(file)) {
      problems.push(
        `${file} is listed under two projects (${seen.get(file)} and ${project}): it would run twice.`,
      );
    }
    seen.set(file, project);
  }
  for (const [job, entry] of Object.entries(jobs)) {
    entry.projects = [...new Set(entry.files.map((item) => item.project))].sort();
    // Whole projects can be asked for by name. A job that holds only part of a project asks for its
    // files one by one.
    entry.whole = entry.projects.every(
      (project) =>
        listing.filter((item) => item.project === project).length ===
        entry.files.filter((item) => item.project === project).length,
    );
    // A job with nothing to run is a mistake in the table above, not a pass.
    if (entry.files.length === 0) {
      problems.push(`Job ${job} has no test file: remove it from the table or give it one.`);
    }
  }
  return { jobs, problems };
}

/** Test files git tracks (Playwright's `.spec.ts` files are the browser tests, not these). */
function trackedTestFiles() {
  return execFileSync('git', ['ls-files'], { encoding: 'utf8', maxBuffer: 64_000_000 })
    .split('\n')
    .filter(isFile);
}

function check(listingPath) {
  const listing = readListing(listingPath);
  const { jobs, problems } = assign(listing);
  const listed = new Set(listing.map((entry) => entry.file));
  // A test file no project includes would be listed nowhere and run nowhere.
  const tracked = trackedTestFiles();
  for (const file of tracked) {
    if (!listed.has(file)) problems.push(`${file} is a test file that no Vitest project includes.`);
  }
  for (const file of listed) {
    if (!tracked.includes(file)) {
      problems.push(`${file} is listed by Vitest but not tracked by git.`);
    }
  }

  const rows = Object.entries(jobs).map(([job, entry]) => ({
    job,
    files: entry.files.length,
    what: entry.whole
      ? entry.projects.join(', ')
      : entry.files.map((item) => item.file.split('/').slice(-1)[0]).join(', '),
  }));
  const total = rows.reduce((sum, row) => sum + row.files, 0);
  const table = [
    '| Job | Test files | Projects, or the files of a project in parts |',
    '| --- | --- | --- |',
    ...rows.map((row) => `| ${row.job} | ${row.files} | ${row.what} |`),
    `| all | ${total} | ${tracked.length} test files tracked, ${listed.size} listed by Vitest |`,
  ].join('\n');
  console.log(table);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${table}\n`);
  }
  if (total !== listed.size) {
    problems.push(`The jobs hold ${total} files and Vitest lists ${listed.size}.`);
  }
  if (problems.length) fail(problems.slice(0, 40));
  const counts = rows.map((row) => `${row.job} ${row.files}`).join(', ');
  console.log(
    `::notice title=Every test file in exactly one job::${total} files in ${rows.length} jobs (${counts}); ${tracked.length} tracked, ${listed.size} listed.`,
  );
}

/** The job's part of the table, or the reasons it has none. */
function jobOf(job, listingPath) {
  const { jobs, problems } = assign(readListing(listingPath));
  if (problems.length) fail(problems);
  if (!jobs[job]) fail([`Unknown job: ${job}. Known: ${Object.keys(jobs).join(' ')}`]);
  return jobs[job];
}

function flags(job, listingPath) {
  const entry = jobOf(job, listingPath);
  const projects = entry.projects.map((project) => `--project=${project}`);
  const files = entry.whole ? [] : entry.files.map((item) => item.file);
  console.log([...projects, ...files].join(' '));
}

/** The files Vitest picks with the job's arguments must be the job's files, no more and no fewer. */
function verify(job, listingPath, ownPath) {
  const want = jobOf(job, listingPath)
    .files.map((item) => item.file)
    .sort();
  const have = readListing(ownPath)
    .map((entry) => entry.file)
    .sort();
  const problems = [
    ...want
      .filter((file) => !have.includes(file))
      .map((file) => `${file} is in job ${job} but Vitest would not run it.`),
    ...have
      .filter((file) => !want.includes(file))
      .map((file) => `Vitest would run ${file}, which is not in job ${job}.`),
    ...have
      .filter((file, index) => have.indexOf(file) !== index)
      .map((file) => `Vitest would run ${file} twice.`),
  ];
  if (problems.length) fail(problems.slice(0, 40));
  console.log(
    `::notice title=Files, ${job}::Vitest picks this job's ${want.length} test files, no more and no fewer.`,
  );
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

const [command, first, second, third] = process.argv.slice(2);
if (command === 'matrix') matrix();
else if (command === 'check' && first) check(first);
else if (command === 'flags' && first && second) flags(first, second);
else if (command === 'verify' && first && second && third) verify(first, second, third);
else if (command === 'times' && first && second) times(first, second);
else
  fail([
    'Usage: test-jobs.mjs matrix | check <listing> | flags <job> <listing> | verify <job> <listing> <own> | times <job> <results>',
  ]);
