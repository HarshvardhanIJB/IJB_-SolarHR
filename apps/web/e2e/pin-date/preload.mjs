/*
 * Test-only: loaded with `node --import` by the web server and by every Playwright worker when the suite
 * runs with E2E_PIN_NOW (see playwright.config.ts and docs/handoffs/test-date-proofing.md). It makes `new
 * Date()` and `Date.now()` report a chosen instant that keeps moving at the real speed, so the whole suite
 * can be run "as if it were" a Sunday, the first of a month just after midnight, and so on, with no change
 * to the product and no clock helper in any package. A date given explicitly is never touched.
 *
 * E2E_PIN_NOW_MS is the pinned instant when the run began and E2E_PIN_REAL_MS the real instant at that
 * moment (both set once by the config, so every process agrees on the offset).
 *
 * A production server (NODE_ENV=production) keeps the real clock, with one exception: the demo sweep on
 * GitHub opens a built app (`next start`), and its "six weeks on" lanes need the later date there too.
 * That takes all three of: E2E_BUILT_APP=true (set only by .github/workflows/e2e.yml), DEMO_MODE=true
 * (invented data only; a demo server refuses a database not marked as a demo one) and an APP_URL on this
 * machine itself (localhost). A hosted site has its public address in APP_URL (sign-in is refused from
 * any other), so no site people can reach meets the third. apps/web/src/pin-date-preload.test.ts runs
 * this file with each of the three missing.
 */
import { createRequire } from 'node:module';

const pinned = Number(process.env.E2E_PIN_NOW_MS);
const real = Number(process.env.E2E_PIN_REAL_MS);

const onThisMachine = (address) => {
  try {
    return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(address ?? '').hostname);
  } catch {
    return false;
  }
};
const allowed =
  process.env.NODE_ENV !== 'production' ||
  (process.env.E2E_BUILT_APP === 'true' &&
    process.env.DEMO_MODE === 'true' &&
    onThisMachine(process.env.APP_URL));

if (Number.isFinite(pinned) && Number.isFinite(real) && allowed) {
  const RealDate = Date;
  const offset = pinned - real;
  const shifted = () => RealDate.now() + offset;
  // The storage server (MinIO) refuses a signed address whose signing time is far from its own clock, which
  // is the real one: whatever the AWS SDK signs is signed with the real time. A dev server's stack names
  // the SDK's files; a built app's names only its own bundles, so the signer's two methods that read the
  // clock (`presign`, `signRequest`) are recognised by name as well.
  const signing = /signature-v4|request-presigner|@smithy|@aws-sdk|\.(presign|signRequest) \(/;
  const forSigning = () => {
    const limit = Error.stackTraceLimit;
    Error.stackTraceLimit = 8;
    const stack = new Error().stack ?? '';
    Error.stackTraceLimit = limit;
    return signing.test(stack);
  };
  globalThis.Date = new Proxy(RealDate, {
    construct(target, args, newTarget) {
      return args.length === 0 && !forSigning()
        ? Reflect.construct(target, [shifted()], newTarget)
        : Reflect.construct(target, args, newTarget);
    },
    apply() {
      return new RealDate(shifted()).toString();
    },
    get(target, property, receiver) {
      if (property === 'now') return () => (forSigning() ? RealDate.now() : shifted());
      return Reflect.get(target, property, receiver);
    },
  });

  // A production server whose clock is moved says so, once, on its error stream (Playwright copies that
  // into the test log): the date it now reads, so a run shows that the later date really held.
  if (process.env.NODE_ENV === 'production') {
    console.warn(`[pinned date] this process reads ${new Date().toISOString()} as now`);
  }

  // A page that is rendered on the server and again in the browser prints the same day only if both clocks
  // agree (a mismatch makes React rebuild the page). Every browser context a test worker opens therefore
  // gets the same pinned clock, running at the real speed (an init script that shifts `Date`). Only in test
  // workers, where Playwright is loaded; the web server has no use for it.
  try {
    if (process.env.E2E_PIN_BROWSER === 'off') throw new Error('browser clock left alone');
    const require = createRequire(import.meta.url);
    const core = createRequire(require.resolve('@playwright/test'))('playwright-core');
    const pinContext = async (context) => {
      // Only the date is moved (timers, animation frames and the focus handling that depends on them stay
      // real; Playwright's own fake clock changes them and breaks keyboard tests).
      await context.addInitScript((shift) => {
        const RealDate = Date;
        globalThis.Date = new Proxy(RealDate, {
          construct(target, args, newTarget) {
            return args.length === 0
              ? Reflect.construct(target, [RealDate.now() + shift], newTarget)
              : Reflect.construct(target, args, newTarget);
          },
          apply() {
            return new RealDate(RealDate.now() + shift).toString();
          },
          get(target, property, receiver) {
            if (property === 'now') return () => RealDate.now() + shift;
            return Reflect.get(target, property, receiver);
          },
        });
      }, offset);
      return context;
    };
    for (const type of [core.chromium, core.firefox, core.webkit]) {
      const proto = Object.getPrototypeOf(type);
      if (proto.__pinned) continue;
      proto.__pinned = true;
      const launch = proto.launch;
      proto.launch = async function (...args) {
        const browser = await launch.apply(this, args);
        const newContext = browser.newContext.bind(browser);
        browser.newContext = async (...a) => pinContext(await newContext(...a));
        return browser;
      };
      const persistent = proto.launchPersistentContext;
      proto.launchPersistentContext = async function (...args) {
        return pinContext(await persistent.apply(this, args));
      };
    }
  } catch {
    // Not a Playwright worker: nothing to do.
  }
}
