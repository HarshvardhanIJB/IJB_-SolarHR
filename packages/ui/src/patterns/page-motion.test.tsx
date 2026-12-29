import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

// The page-change transition is replaced by a marker, so the test sees where it is applied.
vi.mock('../motion/primitives', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  PageTransition: ({ children }: { children: React.ReactNode }) => (
    <div data-page-transition="">{children}</div>
  ),
}));

import { PageSkeleton } from './layouts';
import { Page } from './page';

describe('page-change transition (docs/DESIGN.md, Navigation rules)', () => {
  it('a page enters with the page-change transition', () => {
    expect(renderToStaticMarkup(<Page>content</Page>)).toContain('data-page-transition');
  });

  it('a loading skeleton has no transition of its own, so one navigation plays one entrance', () => {
    for (const kind of ['collection', 'record', 'dashboard', 'board'] as const) {
      const html = renderToStaticMarkup(<PageSkeleton kind={kind} label="Loading" />);
      expect(html).not.toContain('data-page-transition');
      // It keeps the page's own frame, so nothing moves when the content replaces it.
      expect(html).toContain('max-w-(--container-content)');
    }
  });
});
