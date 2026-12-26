import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/*
 * Offline fonts for PDF rendering: Inter (the design system's fallback face, self-hosted through
 * @fontsource-variable/inter) embedded as data URIs. Nothing is fetched while rendering.
 */

const FILES = 'node_modules/@fontsource-variable/inter/files';

/**
 * Where the font files are, by fixed paths and no `require`: a bundler rewrites module resolution,
 * and a production build of the web app must find them as the worker does. First beside this
 * package's source; then from the folder the web app runs in (`apps/web`).
 */
export function fontDirectory(moduleUrl = import.meta.url, cwd = process.cwd()): string {
  const beside = moduleUrl.startsWith('file:')
    ? [join(dirname(fileURLToPath(moduleUrl)), '../..', FILES)]
    : [];
  const candidates = [...beside, join(cwd, '../../packages/core', FILES)];
  const found = candidates.find((directory) => existsSync(directory));
  if (!found)
    throw new Error(`The document font is not where it was looked for: ${candidates.join(', ')}`);
  return found;
}

let cached: string | undefined;

export function offlineFontCss(): string {
  if (cached) return cached;
  const faces = [
    {
      file: 'inter-latin-wght-normal.woff2',
      range:
        'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD',
    },
    {
      file: 'inter-latin-ext-wght-normal.woff2',
      range:
        'U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF',
    },
  ];
  const directory = fontDirectory();
  cached = faces
    .map(({ file, range }) => {
      const data = readFileSync(join(directory, file)).toString('base64');
      return `@font-face { font-family: 'Inter'; font-style: normal; font-weight: 100 900; font-display: block; src: url(data:font/woff2;base64,${data}) format('woff2'); unicode-range: ${range}; }`;
    })
    .join('\n');
  return cached;
}
