/*
 * Test-only: loaded with `node --import` by the web server and by every Playwright worker when the suite
 * runs with E2E_PIN_NOW (see playwright.config.ts and docs/handoffs/test-date-proofing.md). It makes `new
 * Date()` and `Date.now()` report a chosen instant that keeps moving at the real speed, so the whole suite
 * can be run "as if it were" a Sunday, the first of a month just after midnight, and so on, with no change
 * to the product and no clock helper in any package. A date given explicitly is never touched.
 *
 * E2E_PIN_NOW_MS is the pinned instant when the run began and E2E_PIN_REAL_MS the real instant at that
 * moment (both set once by the config, so every process agrees on the offset).
 */
import { createRequire } from 'node:module';

const pinned = Number(process.env.E2E_PIN_NOW_MS);
const real = Number(process.env.E2E_PIN_REAL_MS);

if (Number.isFinite(pinned) && Number.isFinite(real) && process.env.NODE_ENV !== 'production') {
  const RealDate = Date;
  const offset = pinned - real;
  const shifted = () => RealDate.now() + offset;
  // The storage server (MinIO) refuses a signed address whose signing time is far from its own clock, which
  // is the real one: whatever the AWS SDK signs is signed with the real time.
  const signing = /signature-v4|request-presigner|@smithy|@aws-sdk/;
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
