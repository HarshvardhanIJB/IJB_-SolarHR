import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, hydrated, test, type Page } from '../auth/fixtures';
import { PEOPLE, siteCookie } from './env';

/*
 * A measurement, not a check of the product: which screens show an empty message to which demo
 * sign-in after the release step's demo story (project `demo-tour`, its own database).
 *
 * Each sign-in opens every screen it can reach: the sidebar and top bar links (on a phone the tab bar
 * and the "More" list), the links in the page itself (home cards, settings), and the first record of
 * each kind it meets (a link to a page with an id in its address, or else the first table row). On
 * each screen it clicks every tab, saved view and segmented option in the page, one after another.
 * Nothing is submitted. After each step it notes what is empty:
 *   - every visible `[data-empty]` (the design system's EmptyState), by its heading;
 *   - smaller plain-text empties: visible text in the page that equals an English message which reads
 *     as "nothing here" (it starts with "No ", "Nothing", "None ", "Not yet", "You have no", "There are
 *     no" and the like, or ends in " yet"). Buttons, links, labels, tabs, form fields, value cells of
 *     tables with several columns and description values (`dd`) are left out: there "No band" is a value,
 *     not an empty screen. Messages with plural or select forms are left out; `{name}` matches any text.
 *
 * Output: each sign-in's test writes what it found to a file; the last test gathers the files into
 * compact lines ("screen | views | text | sign-ins") and shows them as GitHub annotations, which can be
 * read without a sign-in: GitHub keeps about 4 KB of each and 10 of each kind per step, so the lines
 * are cut into pieces: the first ones fail this test, the next are warnings, then notices. Each
 * sign-in has a time budget; screens it could not open in time are listed.
 */

test.skip(!process.env.E2E_DEMO_BASE, 'The sweep runs with --project=demo-tour');
// The sign-ins run side by side; the summary is declared last, so it starts after all of them.
test.describe.configure({ mode: 'parallel', retries: 0 });

const MINUTE = 60_000;
/** Sign-ins with many screens are split: their navigation entries are shared out by position. */
const PARTS: Record<string, number> = {
  hradmin: 4,
  admin: 3,
  hrexec: 2,
  payroll: 3,
  payrollexec: 2,
  director: 2,
};
/** Time each test may spend opening screens (the first part of a sign-in also does the phone pass). */
const BUDGET = 3.25 * MINUTE;
const PHONE_SHARE = 0.2;
/** Tabs and options clicked on one screen at most; links followed from the navigation at most. */
const MAX_CONTROLS = 16;
const MAX_DEPTH = 3;
const CANDIDATE_SCREENS = [
  '/candidate',
  '/candidate/applications',
  '/candidate/onboarding',
  '/candidate/welcome',
  '/careers',
];
/** Pages that make or change something, or sign in: not opened. */
const SKIPPED_SEGMENTS = new Set([
  'new',
  'edit',
  'import',
  'upload',
  'signoff',
  'assist',
  'stress',
  'apply',
  'sign-in',
  'reset-password',
  'two-factor',
  'setup-two-factor',
]);
const AREAS = /^\/(staff|candidate|careers)(\/|$)/;
const CONTROLS = 'main [role="tab"], main [role="radio"]';
const SETTINGS = /\/(settings|security|policy|policies)(\/|$)/;

interface Row {
  screen: string;
  view: string;
  text: string;
}
interface Report {
  person: string;
  part: number;
  status: 'running' | 'done' | 'crashed';
  rows: Row[];
  screens: string[];
  unreached: string[];
  errors: string[];
}
interface Control {
  index: number;
  kind: string;
  key: string;
  name: string;
  selected: boolean;
  usable: boolean;
}
interface Item {
  path: string;
  depth: number;
}

/* ------------------------------------------------------------------ what counts as empty */

const MESSAGES_DIR = join(import.meta.dirname, '..', '..', 'messages', 'en');
const EMPTY_START =
  /^(No |Nothing|None |Not yet|Not started yet|No one |Nobody |You have no |You don't have |You haven't |There are no |There is no |There's nothing)/;
const EMPTY_END = / yet\.?$/;

const escapeRegExp = (text: string) => text.replace(/[.*+?^$()|[\]\\]/g, '\\$&');

/** The English messages that read as "nothing here": exact strings, and patterns for `{name}` ones. */
function emptyPhrases(): { exact: string[]; patterns: string[] } {
  const exact = new Set<string>();
  const patterns = new Set<string>();
  const walk = (value: unknown) => {
    if (typeof value === 'string') {
      const text = value.replace(/\s+/g, ' ').trim();
      if (!(EMPTY_START.test(text) || EMPTY_END.test(text))) return;
      if (text.length > 160 || text.endsWith('?') || text.includes('<')) return;
      if (!text.includes('{')) {
        exact.add(text);
        return;
      }
      // Plural and select forms ({count, plural, ...}) are left out.
      if (/\{[^}]*,/.test(text)) return;
      patterns.add(
        text
          .split(/\{[^}]*\}/)
          .map(escapeRegExp)
          .join('.+?'),
      );
    } else if (value && typeof value === 'object') {
      for (const inner of Object.values(value)) walk(inner);
    }
  };
  for (const file of readdirSync(MESSAGES_DIR)) {
    if (file.endsWith('.json')) walk(JSON.parse(readFileSync(join(MESSAGES_DIR, file), 'utf8')));
  }
  return { exact: [...exact], patterns: [...patterns] };
}

/** Visible empties in the page and in an open panel: EmptyState headings and empty messages. */
async function findEmpties(
  page: Page,
  phrases: { exact: string[]; patterns: string[] },
): Promise<string[]> {
  return page.evaluate(({ exact, patterns }) => {
    const known = new Set(exact);
    const regexes = patterns.map((source) => new RegExp(`^${source}$`));
    const clean = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim();
    const visible = (el: Element) =>
      el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
    const out: string[] = [];
    const add = (text: string) => {
      const short = text.length > 100 ? `${text.slice(0, 97)}...` : text;
      if (short && !out.includes(short)) out.push(short);
    };
    const roots = [...document.querySelectorAll('main, [role="dialog"]')];
    for (const root of roots) {
      for (const el of root.querySelectorAll('[data-empty]')) {
        if (!visible(el)) continue;
        add(clean(el.querySelector('h1, h2, h3, h4')?.textContent ?? el.textContent));
      }
      for (const el of root.querySelectorAll('*')) {
        if (
          el.closest(
            '[data-empty], button, a, label, option, select, textarea, input, th, dd, [role="option"], [role="tab"], [role="radio"], [role="menuitem"], [role="combobox"], [aria-hidden="true"]',
          )
        ) {
          continue;
        }
        const text = clean(el.textContent);
        if (!text || text.length > 160) continue;
        if (!known.has(text) && !regexes.some((regex) => regex.test(text))) continue;
        // The innermost element carrying the text.
        if ([...el.children].some((child) => clean(child.textContent) === text)) continue;
        // A value cell of a table with several columns is data ("No band"), not an empty table.
        const cell = el.closest('td, [role="cell"]');
        if (cell && (cell.parentElement?.children.length ?? 0) > 1) continue;
        if (!visible(el)) continue;
        add(text);
      }
    }
    return out;
  }, phrases);
}

/* ------------------------------------------------------------------ the app's addresses */

const APP_DIR = join(import.meta.dirname, '..', '..', 'src', 'app');

/** Every page of the app as its address pattern (route groups left out), e.g. staff/people/[id]. */
function routePatterns(): string[][] {
  const out: string[][] = [];
  const walk = (dir: string, segments: string[]) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (entry.name.startsWith('_') || entry.name.startsWith('@')) continue;
        const group = /^\(.*\)$/.test(entry.name);
        walk(join(dir, entry.name), group ? segments : [...segments, entry.name]);
      } else if (entry.name === 'page.tsx') {
        out.push(segments);
      }
    }
  };
  walk(APP_DIR, []);
  return out;
}

const ROUTES = routePatterns();

/** The page pattern an address opens (the most specific one), or null. */
function routeOf(path: string): string | null {
  const parts = path.split('/').filter(Boolean);
  let best: string[] | null = null;
  let bestStatic = -1;
  for (const route of ROUTES) {
    if (route.length !== parts.length) continue;
    let statics = 0;
    let match = true;
    for (let i = 0; i < route.length; i += 1) {
      const segment = route[i]!;
      if (segment.startsWith('[')) continue;
      if (segment !== parts[i]) {
        match = false;
        break;
      }
      statics += 1;
    }
    if (match && statics > bestStatic) {
      best = route;
      bestStatic = statics;
    }
  }
  return best ? `/${best.join('/')}` : null;
}

/** The pattern of an address the sweep may open, or null (another site, a form, a sign-in page). */
function openable(path: string): string | null {
  const pattern = routeOf(path);
  if (!pattern || !AREAS.test(pattern)) return null;
  if (pattern.split('/').some((segment) => SKIPPED_SEGMENTS.has(segment))) return null;
  return pattern;
}

/** Same-site link addresses (paths only, in page order) under `selector`. */
async function linksIn(page: Page, selector: string): Promise<string[]> {
  const hrefs = await page
    .locator(selector)
    .evaluateAll((els) =>
      els
        .filter((el) => !el.hasAttribute('download') && el.getAttribute('target') !== '_blank')
        .map((el) => (el as HTMLAnchorElement).href),
    );
  const origin = new URL(page.url()).origin;
  const out: string[] = [];
  for (const href of hrefs) {
    let url: URL;
    try {
      url = new URL(href);
    } catch {
      continue;
    }
    if (url.origin !== origin || /\.\w{2,4}$/.test(url.pathname)) continue;
    const path = url.pathname.replace(/\/$/, '') || '/';
    if (!out.includes(path)) out.push(path);
  }
  return out;
}

/* ------------------------------------------------------------------ the sweep */

/** Waits for the page's data: hydration, the network, and no loading placeholders in the page. */
async function settled(page: Page) {
  await hydrated(page).catch(() => undefined);
  await page.waitForLoadState('networkidle', { timeout: 2_000 }).catch(() => undefined);
  await page
    .locator('main [aria-busy="true"]')
    .first()
    .waitFor({ state: 'detached', timeout: 6_000 })
    .catch(() => undefined);
  await page.waitForTimeout(300);
}

async function listControls(page: Page): Promise<Control[]> {
  return page.locator(CONTROLS).evaluateAll((els) =>
    els.map((el, index) => {
      const group = el.closest('[role="tablist"], [role="group"], [role="radiogroup"]');
      const name = (el.getAttribute('aria-label') || el.textContent || '')
        .replace(/\s+/g, ' ')
        .trim();
      const kind = el.getAttribute('role') ?? '';
      const state = el.getAttribute('data-state');
      return {
        index,
        kind,
        key: `${kind}|${group?.getAttribute('aria-label') ?? ''}|${name}`,
        name,
        selected:
          el.getAttribute('aria-selected') === 'true' ||
          el.getAttribute('aria-checked') === 'true' ||
          state === 'active' ||
          state === 'on',
        // Choices in a form (an exit interview's answers) are answers, not views.
        usable:
          !(kind === 'radio' && el.closest('form, fieldset')) &&
          el.getClientRects().length > 0 &&
          !el.hasAttribute('disabled') &&
          el.getAttribute('aria-disabled') !== 'true',
      };
    }),
  );
}

/** The chosen tabs and options on screen, e.g. "Runs / Draft", as the row's view. */
async function viewOf(page: Page): Promise<string> {
  const chosen = (await listControls(page))
    .filter((c) => c.usable && c.selected)
    .map((c) => c.name);
  const view = chosen.join(' / ') || '-';
  return view.length > 60 ? `${view.slice(0, 57)}...` : view;
}

const firstLine = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).split('\n')[0]!.slice(0, 160);

const reportsDir = () => join(test.info().project.outputDir, 'demo-empty');
const reportFile = (person: string, part: number) => join(reportsDir(), `${person}-${part}.json`);

class Sweep {
  readonly report: Report;
  private readonly phrases = emptyPhrases();
  private readonly seenPaths = new Set<string>();
  private readonly seenRecords = new Set<string>();
  private queue: Item[] = [];
  private cursor = 0;
  private deadline = 0;

  constructor(
    private readonly page: Page,
    person: string,
    private readonly part: number,
    private readonly parts: number,
  ) {
    this.report = {
      person,
      part,
      status: 'running',
      rows: [],
      screens: [],
      unreached: [],
      errors: [],
    };
  }

  save() {
    mkdirSync(reportsDir(), { recursive: true });
    writeFileSync(reportFile(this.report.person, this.part), JSON.stringify(this.report));
  }

  private late() {
    return Date.now() > this.deadline;
  }

  private path() {
    return new URL(this.page.url()).pathname.replace(/\/$/, '') || '/';
  }

  private async record(view: string) {
    const screen = routeOf(this.path()) ?? this.path();
    for (const text of await findEmpties(this.page, this.phrases)) {
      const known = this.report.rows.some(
        (r) => r.screen === screen && r.view === view && r.text === text,
      );
      if (!known) this.report.rows.push({ screen, view, text });
    }
  }

  async run() {
    const start = Date.now();
    const candidate = this.report.person === 'candidate';
    await this.signIn();
    const navigation = candidate ? await this.candidateNavigation() : await this.navigation();
    for (const path of navigation) this.seenPaths.add(path);
    this.queue = navigation
      .filter((_, i) => i % this.parts === this.part)
      .map((path) => ({ path, depth: 0 }));
    const phone = this.part === 0;
    this.deadline = start + BUDGET * (phone ? 1 - PHONE_SHARE : 1);
    for (this.cursor = 0; this.cursor < this.queue.length; this.cursor += 1) {
      const item = this.queue[this.cursor]!;
      if (this.late()) {
        this.report.unreached.push(item.path);
        continue;
      }
      try {
        await this.visit(item);
      } catch (error) {
        this.report.errors.push(`${item.path}: ${firstLine(error)}`);
      }
      this.save();
    }
    if (phone) {
      this.deadline = start + BUDGET;
      await this.phonePass(candidate ? navigation : null);
    }
  }

  private async signIn() {
    const key = this.report.person;
    await this.page.goto('/staff/sign-in');
    await this.page.locator(`[data-demo-person="${key}"]`).click();
    await expect(this.page).toHaveURL(key === 'candidate' ? /\/candidate$/ : /\/staff$/);
    await settled(this.page);
  }

  /** The sidebar and top bar entries, in order, that the sweep may open. */
  private async navigation(): Promise<string[]> {
    const links = await linksIn(
      this.page,
      'aside[data-sh-chrome] a[href], header[data-sh-chrome] a[href]',
    );
    return ['/staff', ...links].filter((p, i, all) => openable(p) && all.indexOf(p) === i);
  }

  private async candidateNavigation(): Promise<string[]> {
    const links = await linksIn(this.page, 'header a[href], main a[href]');
    return [...CANDIDATE_SCREENS, ...links].filter(
      (p, i, all) => openable(p) && all.indexOf(p) === i,
    );
  }

  private async visit(item: Item) {
    await this.page.goto(item.path, { timeout: 60_000 });
    await settled(this.page);
    const at = this.path();
    this.report.screens.push(at === item.path ? at : `${item.path}>${at}`);
    await this.record(await viewOf(this.page));
    const records = item.depth < MAX_DEPTH ? await this.discover(item) : 0;
    // A settings page may save an option as soon as it is chosen: its options are left alone.
    if (SETTINGS.test(at)) return;
    await this.clickControls();
    if (records === 0 && item.depth < MAX_DEPTH) await this.openFirstRow();
  }

  /**
   * Links in the page: the first record of each kind is opened next (with its tabs), other screens
   * join the end of the queue. Returns how many records were queued.
   */
  private async discover(item: Item): Promise<number> {
    const records: Item[] = [];
    for (const path of await linksIn(this.page, 'main a[href]')) {
      const pattern = openable(path);
      if (!pattern) continue;
      if (pattern.includes('[')) {
        if (this.seenRecords.has(pattern)) continue;
        this.seenRecords.add(pattern);
        records.push({ path, depth: item.depth + 1 });
      } else if (!this.seenPaths.has(path)) {
        this.seenPaths.add(path);
        this.queue.push({ path, depth: item.depth + 1 });
      }
    }
    this.queue.splice(this.cursor + 1, 0, ...records);
    return records.length;
  }

  /** Clicks each tab, saved view and option in the page once (options before tabs). */
  private async clickControls() {
    const done = new Set<string>();
    for (let step = 0; step < MAX_CONTROLS && !this.late(); step += 1) {
      const controls = (await listControls(this.page)).filter((c) => c.usable);
      for (const c of controls) if (c.selected) done.add(c.key);
      const open = controls.filter((c) => !done.has(c.key));
      const next = open.find((c) => c.kind === 'radio') ?? open[0];
      if (!next) return;
      done.add(next.key);
      try {
        await this.page.locator(CONTROLS).nth(next.index).click({ timeout: 5_000 });
      } catch {
        continue;
      }
      await settled(this.page);
      await this.record(await viewOf(this.page));
    }
  }

  /** A list without record links: the first table row, opened as a page or a panel. */
  private async openFirstRow() {
    if (this.late()) return;
    const row = this.page.locator('main tr[data-row]').filter({ visible: true }).first();
    if ((await row.count()) === 0) return;
    const before = this.path();
    try {
      await row.click({ timeout: 5_000 });
    } catch {
      return;
    }
    await this.page.waitForTimeout(800);
    await settled(this.page);
    const after = this.path();
    if (after !== before) {
      const pattern = openable(after);
      if (!pattern || this.seenRecords.has(pattern) || this.seenPaths.has(after)) return;
      this.seenRecords.add(pattern);
      this.report.screens.push(after);
      await this.record(await viewOf(this.page));
      await this.clickControls();
      return;
    }
    const panel = this.page.locator('[role="dialog"]').filter({ visible: true });
    if ((await panel.count()) > 0) {
      await this.record('first row (panel)');
      await this.page.keyboard.press('Escape');
    }
  }

  /** The phone's own navigation (tab bar and "More"), each screen once, as first shown. */
  private async phonePass(candidateScreens: string[] | null) {
    const page = this.page;
    await page.setViewportSize({ width: 390, height: 844 });
    try {
      let screens = candidateScreens;
      if (!screens) {
        await page.goto('/staff', { timeout: 60_000 });
        await settled(page);
        const bar = await linksIn(page, 'nav[data-sh-chrome] a[href]');
        const more = page.getByRole('button', { name: 'More', exact: true });
        let extra: string[] = [];
        if (await more.isVisible()) {
          await more.click();
          await page.getByRole('dialog').waitFor({ timeout: 5_000 });
          extra = await linksIn(page, '[role="dialog"] a[href]');
          await page.keyboard.press('Escape');
        }
        screens = [...bar, ...extra].filter((p, i, all) => openable(p) && all.indexOf(p) === i);
      }
      for (const path of screens) {
        if (this.late()) {
          this.report.unreached.push(`phone ${path}`);
          continue;
        }
        try {
          await page.goto(path, { timeout: 60_000 });
          await settled(page);
          await this.record('phone');
        } catch (error) {
          this.report.errors.push(`phone ${path}: ${firstLine(error)}`);
        }
        this.save();
      }
    } finally {
      await page.setViewportSize({ width: 1440, height: 900 });
    }
  }
}

/* ------------------------------------------------------------------ the tests */

test.beforeEach(async ({ context, baseURL }) => {
  await context.addCookies([siteCookie(baseURL!)]);
});

const partsOf = (person: string) => PARTS[person] ?? 1;

for (const [person] of PEOPLE) {
  const parts = partsOf(person);
  for (let part = 0; part < parts; part += 1) {
    test(`${person} (${part + 1} of ${parts}) opens every screen and notes the empty ones`, async ({
      page,
    }) => {
      test.setTimeout(BUDGET + 4 * MINUTE);
      const sweep = new Sweep(page, person, part, parts);
      sweep.save();
      try {
        await sweep.run();
        sweep.report.status = 'done';
      } catch (error) {
        // Reported in the summary with what was found before it (one failure message for all).
        sweep.report.status = 'crashed';
        sweep.report.errors.push(`crashed: ${firstLine(error)}`);
      } finally {
        sweep.save();
      }
    });
  }
}

function readReport(person: string, part: number): Report | null {
  const file = reportFile(person, part);
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as Report;
  } catch {
    return null;
  }
}

interface Gathered {
  rows: Row[];
  heading: string;
  unreached: string[];
  errors: string[];
}

/** One sign-in's parts together: its rows (a phone row the desktop also found is dropped) and a heading. */
function gather(person: string, reports: (Report | null)[]): Gathered {
  const rows: Row[] = [];
  const screens: string[] = [];
  const unreached: string[] = [];
  const errors: string[] = [];
  const states: string[] = [];
  for (const [part, report] of reports.entries()) {
    if (!report) {
      states.push(`part ${part + 1}: no report`);
      continue;
    }
    if (report.status !== 'done') states.push(`part ${part + 1}: ${report.status}`);
    for (const row of report.rows) {
      if (
        !rows.some((r) => r.screen === row.screen && r.view === row.view && r.text === row.text)
      ) {
        rows.push(row);
      }
    }
    screens.push(...report.screens.filter((s) => !screens.includes(s)));
    unreached.push(
      ...report.unreached.map((path) => path.replace(/[^ ]+$/, (p) => routeOf(p) ?? p)),
    );
    errors.push(...report.errors);
  }
  const kept = rows.filter(
    (row) =>
      row.view !== 'phone' ||
      !rows.some((r) => r.view !== 'phone' && r.screen === row.screen && r.text === row.text),
  );
  const empties = new Set(kept.map((r) => `${r.screen}|${r.text}`)).size;
  const heading = `${person}: ${empties} empty, ${screens.length} opened, ${unreached.length} not reached, ${errors.length} errors${states.length ? ` (${states.join('; ')})` : ''}`;
  return { rows: kept, heading, unreached, errors };
}

/**
 * All findings as compact lines: one per screen and text, with the views it showed in and who saw it
 * ("screen | views | text | sign-ins"), then each sign-in's counts, screens not reached and errors.
 */
function describeAll(everyone: string[], gathered: Gathered[]): string[] {
  const merged: { screen: string; text: string; views: string[]; people: string[] }[] = [];
  gathered.forEach((g, i) => {
    for (const row of g.rows) {
      let line = merged.find((m) => m.screen === row.screen && m.text === row.text);
      if (!line) {
        line = { screen: row.screen, text: row.text, views: [], people: [] };
        merged.push(line);
      }
      if (!line.views.includes(row.view)) line.views.push(row.view);
      if (!line.people.includes(everyone[i]!)) line.people.push(everyone[i]!);
    }
  });
  merged.sort((a, b) => a.screen.localeCompare(b.screen) || a.text.localeCompare(b.text));
  const lines = merged.map((m) => {
    const views = m.views.join(', ');
    return `${m.screen} | ${views.length > 80 ? `${views.slice(0, 77)}...` : views} | ${m.text} | ${m.people.join(' ')}`;
  });
  for (const g of gathered) {
    lines.push(`## ${g.heading}`);
    for (let i = 0; i < g.unreached.length; i += 50) {
      lines.push(`not reached: ${g.unreached.slice(i, i + 50).join(' ')}`);
    }
    if (g.errors.length) lines.push(`errors: ${g.errors.join(' ;; ')}`);
  }
  return lines;
}

/** Lines packed into pieces of at most `size` characters (a longer line is cut). */
function pack(lines: string[], size: number): string[] {
  const pieces: string[] = [];
  let current = '';
  for (const raw of lines) {
    const line = raw.length > size ? `${raw.slice(0, size - 3)}...` : raw;
    if (current && current.length + line.length + 1 > size) {
      pieces.push(current);
      current = '';
    }
    current = current ? `${current}\n${line}` : line;
  }
  if (current) pieces.push(current);
  return pieces;
}

/** A GitHub workflow command on its own line of the step's output (warning or notice annotation). */
function annotate(kind: 'warning' | 'notice', title: string, message: string) {
  const data = message.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  const property = title.replace(/%/g, '%25').replace(/:/g, '%3A').replace(/,/g, '%2C');
  console.log(`\n::${kind} title=${property}::${data}`);
}

/** GitHub keeps about 4 KB of an annotation and 10 of each kind per step: the pieces stay below both. */
const PIECE = 3_300;
const ERROR_PIECES = 8;
const OTHER_PIECES = 8;

test('summary: the empty screens of every sign-in', async () => {
  test.setTimeout(BUDGET + 10 * MINUTE);
  const until = Date.now() + BUDGET + 8 * MINUTE;
  const everyone: string[] = PEOPLE.map(([person]) => person);
  const all = () =>
    everyone.map((person) =>
      Array.from({ length: partsOf(person) }, (_, part) => readReport(person, part)),
    );
  let reports = all();
  while (
    Date.now() < until &&
    reports.some((parts) => parts.some((r) => !r || r.status === 'running'))
  ) {
    await new Promise((resolve) => setTimeout(resolve, 5_000));
    reports = all();
  }
  const gathered = everyone.map((person, i) => gather(person, reports[i] ?? []));
  const pieces = pack(describeAll(everyone, gathered), PIECE);
  const count = (n: number) => `${n} of ${pieces.length}`;
  // Pieces 1-8 as failures of this test, 9-16 as warnings, 17-24 as notices.
  pieces.forEach((piece, i) => {
    if (i < ERROR_PIECES) {
      expect.soft(piece.length, `Empty screens ${count(i + 1)}:\n${piece}\n`).toBe(0);
    } else if (i < ERROR_PIECES + OTHER_PIECES) {
      annotate('warning', `Empty screens ${count(i + 1)}`, piece);
    } else if (i < ERROR_PIECES + 2 * OTHER_PIECES) {
      annotate('notice', `Empty screens ${count(i + 1)}`, piece);
    }
  });
  if (pieces.length > ERROR_PIECES + 2 * OTHER_PIECES) {
    expect.soft(pieces.length, 'Some pieces of the summary were not shown').toBe(0);
  }
});
