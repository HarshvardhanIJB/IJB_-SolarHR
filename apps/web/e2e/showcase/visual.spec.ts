import { expect, test } from '@playwright/test';
import { allPages } from './pages';
import { collectErrors, open, type Theme } from './helpers';
import { expectDayFirst, expectPickedDate } from '../shared/screen';

// Visual baselines: every component group, page pattern and signature screen, light and dark,
// at desktop (1440) and phone (360) widths. Run `pnpm test:e2e --update-snapshots` to refresh.
for (const theme of ['light', 'dark'] as Theme[]) {
  test.describe(`${theme} theme`, () => {
    for (const p of allPages) {
      test(`${p.name} renders without console errors`, async ({ page }) => {
        const errors = collectErrors(page);
        await open(page, p.path, theme);
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth,
        );
        expect(overflow, 'page must not scroll horizontally').toBeLessThanOrEqual(0);
        // Suite-wide 1 % tolerance. A tighter 0.1 % caught the stale verification baselines but
        // was not stable across three loaded runs; small but meaningful changes are guarded by
        // targeted geometry/contrast tests in defects.spec.ts instead.
        await expectDayFirst(page, `${p.name}-${theme}.png`);
        if (['components-pickers', 'patterns-wizard'].includes(p.name))
          await expectPickedDate(page);
        await expect(page).toHaveScreenshot(`${p.name}-${theme}.png`, { timeout: 20_000 });
        expect(errors, errors.join('\n')).toEqual([]);
      });
    }
  });
}
