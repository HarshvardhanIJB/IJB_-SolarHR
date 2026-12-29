import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { allPages } from './pages';
import { rowsEntered } from '../shared/rows';
import { open } from './helpers';

// WCAG 2.2 AA automated sweep on every showcase page, both themes.
for (const theme of ['light', 'dark'] as const) {
  for (const p of allPages) {
    test(`axe AA: ${p.name} (${theme})`, async ({ page }) => {
      await open(page, p.path, theme);
      await rowsEntered(page);
      const results = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();
      const summary = results.violations.map(
        (v) =>
          `${v.id} (${v.impact}): ${v.nodes.length} node(s) — ${v.nodes
            .slice(0, 3)
            .map((n) => `${n.target.join(' ')} ${n.html.slice(0, 160)}`)
            .join(' | ')}`,
      );
      expect(summary, summary.join('\n')).toEqual([]);
    });
  }
}
