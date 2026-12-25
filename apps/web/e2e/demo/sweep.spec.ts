import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Request, Response } from '@playwright/test';
import { expect, hydrated, test, type Page } from '../auth/fixtures';
import { PEOPLE, siteCookie } from './env';
import { allowedFor } from './sweep-allowed';

/*
 * The sweep of empty screens (project and GitHub group `demo-sweep`, never part of `demo`): which
 * screens show an empty message to which demo sign-in after the release step's demo story, on its own
 * untouched database. Any empty message that `sweep-allowed.ts` does not allow fails, and so does a
 * screen the sign-in could not open in its time.
 *
 * Each sign-in opens every screen it can reach: the sidebar and top bar links (on a phone the tab bar
 * and the "More" list), the links in the page itself (home cards, settings), and the first record of
 * each kind it meets (a link to a page with an id in its address, or else the first table row). On
 * each screen it clicks every tab, saved view and segmented option in the page, one after another.
 * Nothing is submitted. After each step it notes what is empty:
 *   - every visible `[data-empty]` (the design system's EmptyState carries it: a contract this test
 *     relies on), by its heading;
 *   - smaller plain-text empties: visible text in the page that equals an English message which reads
 *     as "nothing here" (it starts with "No ", "Nothing", "None ", "Not yet", "You have no", "There are
 *     no" and the like, or ends in " yet"). Buttons, links, labels, tabs, form fields, value cells of
 *     tables with several columns and description values (`dd`) are left out: there "No band" is a value,
 *     not an empty screen. Messages with plural or select forms are left out; `{name}` matches any text.
 *
 * E2E_SWEEP_PEOPLE (space-separated keys) picks the sign-ins of one lane; they run side by side.
 * E2E_SWEEP_MINUTES is each sign-in's time. What fails is printed as compact lines ("screen | views |
 * text"), in pieces GitHub keeps whole (about 4 KB each).
 */

test.skip(!process.env.E2E_DEMO_BASE, 'The sweep runs with --project=demo-sweep');
test.describe.configure({ mode: 'parallel', retries: 0 });

const MINUTE = 60_000;
/** Time each sign-in may spend opening screens (the last part of it is the phone pass). */
const BUDGET = (Number(process.env.E2E_SWEEP_MINUTES) || 30) * MINUTE;
const PHONE_SHARE = 0.15;
/** Tabs and options clicked on one screen at most; links followed from the navigation at most. */
const MAX_CONTROLS = 24;
const MAX_DEPTH = 4;
const WANTED = (process.env.E2E_SWEEP_PEOPLE ?? '').split(/[\s,]+/).filter(Boolean);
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
  /** The page whose link led here ("navigation" for the sidebar, top bar and phone bar). */
  from: string;
  /** On a record's own page or panel: its heading, so the record can be found. */
  about: string;
}
interface Report {
  person: string;
  rows: Row[];
  /** Requests the screens made that the server answered with an error (refusals left out). */
  failed: string[];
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
  from?: string;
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

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

/** What the Next processes hold, largest first (the sweep's own server is among them). */
function serverMemory(): string {
  try {
    const sizes = execFileSync('ps', ['-axo', 'rss=,command='], {
      encoding: 'utf8',
      maxBuffer: 4_000_000,
    })
      .split('\n')
      .filter((line) => /next-server|next dev/.test(line))
      .map((line) => Math.round(parseInt(line, 10) / 1024))
      .sort((a, b) => b - a);
    return sizes.length ? `${sizes.slice(0, 3).join(' + ')} MB` : 'not found';
  } catch {
    return 'unknown';
  }
}

class Sweep {
  readonly report: Report;
  private readonly phrases = emptyPhrases();
  private readonly seenPaths = new Set<string>();
  private readonly seenRecords = new Set<string>();
  private queue: Item[] = [];
  /** API calls under way. */
  private readonly pending = new Set<Request>();
  private started = 0;
  /** How long each screen took to open, and the one being opened now. */
  private readonly times: { path: string; ms: number }[] = [];
  private opening: { path: string; at: number } | null = null;
  /** Where the screen being looked at was linked from. */
  private from = 'navigation';
  private cursor = 0;
  private deadline = 0;

  constructor(
    private readonly page: Page,
    person: string,
  ) {
    this.report = { person, rows: [], screens: [], unreached: [], errors: [], failed: [] };
    // Every tRPC answer that is not a plain success: which procedure, its code and its message.
    page.on('response', (response) => void this.noteFailure(response));
    // Requests to the API still under way: a screen is read only once none is left.
    const api = (url: string) => new URL(url).pathname.startsWith('/api/trpc/');
    page.on('request', (request) => {
      if (api(request.url())) this.pending.add(request);
    });
    const done = (request: Request) => this.pending.delete(request);
    page.on('requestfinished', done);
    page.on('requestfailed', done);
  }

  private async noteFailure(response: Response) {
    const url = new URL(response.url());
    if (!url.pathname.startsWith('/api/trpc/') || response.status() === 200) return;
    const procedures = decodeURIComponent(url.pathname.slice('/api/trpc/'.length)).split(',');
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      // A body that is not JSON (a crash page): the status says enough.
    }
    const items = Array.isArray(body) ? body : [body];
    const screen = routeOf(this.path()) ?? this.path();
    items.forEach((item, i) => {
      const error = (item as { error?: { message?: string; data?: Record<string, unknown> } })
        ?.error;
      const code = String(error?.data?.['code'] ?? response.status());
      if (!error && response.status() < 400) return;
      // A refusal is the screen's own answer, not a failure.
      if (code === 'FORBIDDEN' || code === '403') return;
      const procedure = String(error?.data?.['path'] ?? procedures[i] ?? procedures.join(','));
      const person = this.report.person;
      const expected = EXPECTED_NOT_FOUND.some(
        (e) =>
          e.procedure === procedure &&
          e.screens.includes(screen) &&
          (!e.who || e.who.includes(person)),
      );
      if (expected) return;
      const message = (error?.message ?? '').slice(0, 160);
      const line = `request failed | ${screen} | ${procedure} | ${code} ${message}`.trim();
      if (!this.report.failed.includes(line)) this.report.failed.push(line);
    });
  }

  /**
   * The page's data is in: hydrated, no loading placeholder, and no API request under way for half
   * a second (a list shown before its query answered would read as empty). At most 20 seconds.
   */
  private async settle() {
    await settled(this.page);
    const until = Date.now() + 20_000;
    let quiet = 0;
    while (Date.now() < until && quiet < 500) {
      await this.page.waitForTimeout(100);
      quiet = this.pending.size === 0 ? quiet + 100 : 0;
    }
  }

  /** Opens a screen and waits for its data, keeping how long it took. */
  private async open(path: string) {
    this.opening = { path, at: Date.now() };
    await this.page.goto(path, { timeout: 60_000 });
    await this.settle();
    this.times.push({ path, ms: Date.now() - this.opening.at });
    this.opening = null;
  }

  /**
   * What was going on when a screen failed, so that a screen that once would not load can be
   * explained: how far in, what came before, what the server was still asked for and how it was.
   */
  private async facts(): Promise<string> {
    const facts = [`${((Date.now() - this.started) / MINUTE).toFixed(1)} min in`];
    facts.push(`${this.times.length} screens opened before`);
    if (this.opening) facts.push(`${seconds(Date.now() - this.opening.at)} on this load`);
    const took = (t: { path: string; ms: number }) => `${t.path} ${seconds(t.ms)}`;
    const last = this.times.at(-1);
    if (last) facts.push(`last ${took(last)}`);
    const slowest = this.slowest();
    if (slowest) facts.push(`slowest ${slowest}`);
    const waiting = [...this.pending].map((r) => new URL(r.url()).pathname.split('/').at(-1));
    if (waiting.length) facts.push(`waiting for ${waiting.slice(0, 4).join(' ')}`);
    const at = Date.now();
    const health = await this.page.request.get('/api/health', { timeout: 30_000 }).then(
      (r) => `${r.status()} in ${seconds(Date.now() - at)}`,
      () => 'gave no answer in 30 s',
    );
    facts.push(`health ${health}`, `server ${serverMemory()}`);
    this.opening = null;
    return facts.join('; ');
  }

  /** The three screens that took longest to open so far, with their times. */
  slowest(): string {
    const longest = [...this.times].sort((a, b) => b.ms - a.ms).slice(0, 3);
    return longest.map((t) => `${t.path} ${seconds(t.ms)}`).join(', ');
  }

  private late() {
    return Date.now() > this.deadline;
  }

  private path() {
    return new URL(this.page.url()).pathname.replace(/\/$/, '') || '/';
  }

  /** The heading of the open panel, else of the page. */
  private async heading(): Promise<string> {
    const headings = this.page.locator('[role="dialog"] h2, main h1').filter({ visible: true });
    const texts = await headings.allInnerTexts().catch(() => []);
    return (texts.at(-1) ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
  }

  private async record(view: string) {
    const screen = routeOf(this.path()) ?? this.path();
    const about = screen.includes('[') || view.includes('(panel)') ? await this.heading() : '';
    for (const text of await findEmpties(this.page, this.phrases)) {
      const known = this.report.rows.some(
        (r) => r.screen === screen && r.view === view && r.text === text && r.about === about,
      );
      if (!known) this.report.rows.push({ screen, view, text, from: this.from, about });
    }
  }

  async run() {
    const start = Date.now();
    this.started = start;
    const candidate = this.report.person === 'candidate';
    await this.signIn();
    const navigation = candidate ? await this.candidateNavigation() : await this.navigation();
    for (const path of navigation) this.seenPaths.add(path);
    this.queue = navigation.map((path) => ({ path, depth: 0 }));
    this.deadline = start + BUDGET * (1 - PHONE_SHARE);
    for (this.cursor = 0; this.cursor < this.queue.length; this.cursor += 1) {
      const item = this.queue[this.cursor]!;
      if (this.late()) {
        this.report.unreached.push(item.path);
        continue;
      }
      try {
        await this.visit(item);
      } catch (error) {
        this.report.errors.push(`${item.path}: ${firstLine(error)} [${await this.facts()}]`);
      }
    }
    this.deadline = start + BUDGET;
    await this.phonePass(candidate ? navigation : null);
  }

  private async signIn() {
    const key = this.report.person;
    await this.page.goto('/staff/sign-in');
    await this.page.locator(`[data-demo-person="${key}"]`).click();
    await expect(this.page).toHaveURL(key === 'candidate' ? /\/candidate$/ : /\/staff$/);
    await this.settle();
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
    this.from = item.from ?? 'navigation';
    await this.open(item.path);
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
    const here = routeOf(this.path()) ?? this.path();
    for (const path of await linksIn(this.page, 'main a[href]')) {
      const pattern = openable(path);
      if (!pattern) continue;
      if (pattern.includes('[')) {
        if (this.seenRecords.has(pattern)) continue;
        this.seenRecords.add(pattern);
        records.push({ path, depth: item.depth + 1, from: here });
      } else if (!this.seenPaths.has(path)) {
        this.seenPaths.add(path);
        this.queue.push({ path, depth: item.depth + 1, from: here });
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
      await this.settle();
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
    await this.settle();
    const after = this.path();
    if (after !== before) {
      const pattern = openable(after);
      if (!pattern || this.seenRecords.has(pattern) || this.seenPaths.has(after)) return;
      this.seenRecords.add(pattern);
      this.from = `first row of ${routeOf(before) ?? before}`;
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
    this.from = 'phone navigation';
    try {
      let screens = candidateScreens;
      if (!screens) {
        await page.goto('/staff', { timeout: 60_000 });
        await this.settle();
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
          await this.open(path);
          await this.record('phone');
        } catch (error) {
          this.report.errors.push(`phone ${path}: ${firstLine(error)} [${await this.facts()}]`);
        }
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

/** The allowed rows that are product faults, with where each was linked from. */
function faults(report: Report): string[] {
  const out: string[] = [];
  for (const row of report.rows) {
    if (!allowedFor(report.person, row)?.fault) continue;
    const line = `${row.screen} | ${row.text} | linked from ${row.from}`;
    if (!out.includes(line)) out.push(line);
  }
  return out.sort();
}

/** A notice annotation on its own line of the output (GitHub keeps about 4 KB of it). */
function notice(title: string, message: string) {
  const data = message.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  console.log(`\n::notice title=${title.replace(/[:,]/g, ' ')}::${data}`);
}

/**
 * Calls a screen makes that answer "not found" by design. Every other failed call is a failure: a 404
 * is also how a dead link or a missing record shows itself.
 */
const EXPECTED_NOT_FOUND: { procedure: string; screens: string[]; who?: string[]; why: string }[] =
  [
    {
      procedure: 'approvals.request.get',
      screens: ['/staff/people'],
      why: 'The list asks for the approval of a row whose request the sign-in may not open.',
    },
    ...[
      'attendance.me.month',
      'attendance.me.status',
      'periodClose.team.get',
      'leave.me.balances',
    ].map((procedure) => ({
      procedure,
      screens: [
        '/staff/attendance',
        '/staff/attendance/verification',
        '/staff/leave',
        '/staff/leave/requests',
        '/staff/leave/team',
      ],
      who: ['admin'],
      why: 'The system administrator is not an employee: their own attendance and leave do not exist.',
    })),
  ];

/** The texts of a screen that refuses the sign-in. */
const REFUSED = /have access to/;

/** GitHub keeps about 4 KB of an annotation: the pieces stay below it. */
const PIECE = 3_300;

/** What the sweep of one sign-in found that the allow-list does not allow, as compact lines. */
function unexpected(report: Report): string[] {
  const merged: {
    screen: string;
    text: string;
    views: string[];
    from: string[];
    about: string[];
  }[] = [];
  for (const row of report.rows) {
    if (allowedFor(report.person, row)) continue;
    let line = merged.find((m) => m.screen === row.screen && m.text === row.text);
    if (!line) {
      line = { screen: row.screen, text: row.text, views: [], from: [], about: [] };
      merged.push(line);
    }
    if (!line.views.includes(row.view)) line.views.push(row.view);
    if (!line.from.includes(row.from)) line.from.push(row.from);
    if (row.about && !line.about.includes(row.about)) line.about.push(row.about);
  }
  merged.sort((a, b) => a.screen.localeCompare(b.screen) || a.text.localeCompare(b.text));
  const lines = merged.map((m) => {
    const views = m.views.join(', ');
    const line = `${m.screen} | ${views.length > 80 ? `${views.slice(0, 77)}...` : views} | ${m.text}`;
    // A refused screen says where its link was, so the link can be found and taken away.
    if (REFUSED.test(m.text)) return `${line} | linked from ${m.from.join(', ')}`;
    return m.about.length ? `${line} | record: ${m.about.join(', ')}` : line;
  });
  if (report.unreached.length) {
    const unreached = report.unreached.map((path) =>
      path.replace(/[^ ]+$/, (p) => routeOf(p) ?? p),
    );
    lines.push(`not reached in time: ${unreached.join(' ')}`);
  }
  if (report.errors.length) lines.push(`errors: ${report.errors.join(' ;; ')}`);
  lines.push(...report.failed);
  return lines;
}

const everyone = PEOPLE.map(([person]) => person as string);
for (const person of WANTED.length ? everyone.filter((p) => WANTED.includes(p)) : everyone) {
  test(`${person} sees no empty screen the allow-list does not name`, async ({ page }) => {
    test.setTimeout(BUDGET + 6 * MINUTE);
    const sweep = new Sweep(page, person);
    try {
      await sweep.run();
    } catch (error) {
      sweep.report.errors.push(`crashed: ${firstLine(error)}`);
    }
    const known = faults(sweep.report);
    if (known.length) notice(`${person} product faults`, known.join('\n').slice(0, 3_300));
    const lines = unexpected(sweep.report);
    const opened = `${person}: ${sweep.report.screens.length} screens opened`;
    console.log(`${opened}, ${lines.length} line(s) not allowed`);
    // Said for a lane that passed too, so a run shows how long its slowest screens took to open.
    console.log(`${person}: slowest ${sweep.slowest() || 'none timed'}`);
    for (const [i, piece] of pack(lines, PIECE).entries()) {
      expect.soft(piece, `${opened}; not allowed (${i + 1}):\n${piece}\n`).toBe('');
    }
  });
}
