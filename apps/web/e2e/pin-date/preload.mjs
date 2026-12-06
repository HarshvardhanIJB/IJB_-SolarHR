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
const pinned = Number(process.env.E2E_PIN_NOW_MS);
const real = Number(process.env.E2E_PIN_REAL_MS);

if (Number.isFinite(pinned) && Number.isFinite(real) && process.env.NODE_ENV !== 'production') {
  const RealDate = Date;
  const offset = pinned - real;
  const shifted = () => RealDate.now() + offset;
  globalThis.Date = new Proxy(RealDate, {
    construct(target, args, newTarget) {
      return args.length === 0
        ? Reflect.construct(target, [shifted()], newTarget)
        : Reflect.construct(target, args, newTarget);
    },
    apply() {
      return new RealDate(shifted()).toString();
    },
    get(target, property, receiver) {
      if (property === 'now') return shifted;
      return Reflect.get(target, property, receiver);
    },
  });
}
