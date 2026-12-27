import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { fontDirectory, offlineFontCss } from './fonts';

/* The typeface of documents, read by the same function the PDF renderer and the web pages use. */
describe('the document font', () => {
  it('is read into the page as two faces of data', () => {
    const css = offlineFontCss();
    const faces = [...css.matchAll(/data:font\/woff2;base64,([A-Za-z0-9+/=]+)/g)];
    expect(faces).toHaveLength(2);
    for (const [, data] of faces) expect(data!.length).toBeGreaterThan(10_000);
  });

  it('is found from the web app’s folder when a bundler has moved the module', () => {
    const repository = join(dirname(fileURLToPath(import.meta.url)), '../../../..');
    const directory = fontDirectory('webpack://bundled/fonts.js', join(repository, 'apps/web'));
    expect(directory).toBe(
      join(repository, 'packages/core/node_modules/@fontsource-variable/inter/files'),
    );
  });

  it('says where it looked when it is nowhere', () => {
    expect(() => fontDirectory('webpack://bundled/fonts.js', '/nowhere')).toThrow(
      'not where it was looked for',
    );
  });
});
