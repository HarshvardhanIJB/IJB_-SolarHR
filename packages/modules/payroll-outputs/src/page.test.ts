import { describe, expect, it } from 'vitest';
import { previewPage } from './page';

/* The page the browser shows and prints, as against the file the renderer draws. */
describe('a page for the browser', () => {
  const html = previewPage('<html><head></head><body><p>x</p></body></html>');

  it('carries the typeface the PDFs are set in, as data and nothing to fetch', () => {
    expect(html).toContain("font-family: 'Inter'");
    expect(html).toContain('src: url(data:font/woff2;base64,');
    expect(html).not.toContain('url(http');
  });

  it('keeps the layout’s margins on screen, where no page rule gives them', () => {
    expect(html).toContain('body{padding:16mm 18mm 24mm 18mm}');
  });
});
