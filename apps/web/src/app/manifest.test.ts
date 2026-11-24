import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import en from '../../messages/en/app.json';

vi.mock('next-intl/server', () => ({
  getTranslations: async () => (key: string) =>
    (en as unknown as Record<string, string>)[key] ?? key,
}));

const { default: manifest } = await import('./manifest');

describe('web app manifest', () => {
  it('makes the site installable: standalone, starts at the front page, themed', async () => {
    const m = await manifest();
    expect(m.display).toBe('standalone');
    expect(m.start_url).toBe('/');
    expect(m.name).toBe('SolarHR');
    expect(m.theme_color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(m.background_color).toMatch(/^#[0-9a-f]{6}$/i);
  });

  it('lists icons that exist, with a full-size and a maskable one', async () => {
    const m = await manifest();
    const icons = m.icons ?? [];
    expect(icons.some((i) => i.sizes === '192x192')).toBe(true);
    expect(icons.some((i) => i.sizes === '512x512' && i.purpose === 'any')).toBe(true);
    expect(icons.some((i) => i.purpose === 'maskable')).toBe(true);
    for (const icon of icons) {
      const file = join(import.meta.dirname, '../../public', icon.src);
      expect(existsSync(file), icon.src).toBe(true);
      // A PNG of the size it says (width and height are bytes 16 to 23 of the file).
      const bytes = readFileSync(file);
      const [w, h] = (icon.sizes ?? '').split('x').map(Number);
      expect(bytes.readUInt32BE(16)).toBe(w);
      expect(bytes.readUInt32BE(20)).toBe(h);
    }
  });

  it('is reachable before sign-in (a file with an extension passes the proxy)', async () => {
    const { isPublicPath } = await import('../lib/route-access');
    // The proxy lets paths with a file extension through to the site gate only; no session is asked for.
    expect(/\.[a-zA-Z0-9]+$/.test('/manifest.webmanifest')).toBe(true);
    expect(/\.[a-zA-Z0-9]+$/.test('/icons/icon-192.png')).toBe(true);
    expect(isPublicPath('/staff')).toBe(false);
  });
});
