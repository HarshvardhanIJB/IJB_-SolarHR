import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { MENU_SHORTCUT_CLASS } from '../components/menu';
import { revealStep, WIZARD_FOOTER_CLASS } from './layouts';

/** A relative colour value from tokens.css, read from the block that starts with `selector`. */
function token(block: string, name: string): string {
  const m = new RegExp(`--sh-${name}:\\s*(#[0-9a-f]{6})`, 'i').exec(block);
  if (!m) throw new Error(`token ${name} not found`);
  return m[1]!;
}
function luminance(hex: string): number {
  const c = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

describe('wizard footer at 360 px', () => {
  it('wraps, with the primary action above Back, instead of overflowing the card', () => {
    // Back (about 90 px) and a large "Submit application" (about 230 px) need 330 px; the card
    // has 360 - 2 * 16 (page) - 2 * 20 (card padding) = 288 px.
    expect(WIZARD_FOOTER_CLASS).toContain('flex-wrap-reverse');
    expect(WIZARD_FOOTER_CLASS).toContain('[&>:last-child]:ml-auto');
  });
});

describe('a new wizard step', () => {
  const card = (top: number) => ({
    getBoundingClientRect: () => ({ top }) as DOMRect,
    scrollIntoView: vi.fn(),
  });

  it('is scrolled back into view when its top is above the screen or under the header', () => {
    for (const top of [-600, 40]) {
      const c = card(top);
      revealStep(c);
      expect(c.scrollIntoView).toHaveBeenCalledWith({ block: 'start' });
    }
  });

  it('is brought into view also when the step has taken the focus itself', () => {
    const source = readFileSync(new URL('./layouts.tsx', import.meta.url), 'utf8');
    const reveal = source.indexOf('revealStep(card.current);');
    // Before the early return that leaves the focus alone.
    expect(reveal).toBeGreaterThan(0);
    expect(reveal).toBeLessThan(source.indexOf("!at.closest('footer')) return;"));
  });

  it('leaves the page where it is when the top already shows', () => {
    const c = card(200);
    revealStep(c);
    expect(c.scrollIntoView).not.toHaveBeenCalled();
  });
});

describe('shortcut hint in menus', () => {
  const css = readFileSync(new URL('../styles/tokens.css', import.meta.url), 'utf8');
  const light = css.slice(css.indexOf(':root {'), css.indexOf(":root[data-theme='dark']"));
  const dark = css.slice(
    css.indexOf(":root[data-theme='dark']"),
    css.indexOf(":root[data-theme='dark']") + 1500,
  );

  it('uses full-strength text, never a faded copy, on the key background', () => {
    expect(MENU_SHORTCUT_CLASS).toContain('text-text');
    expect(MENU_SHORTCUT_CLASS).not.toContain('opacity');
    // No key hint anywhere is a faded copy: a key has its own background, so opacity breaks 4.5:1.
    const here = fileURLToPath(new URL('..', import.meta.url));
    const showcase = fileURLToPath(
      new URL('../../../../apps/web/src/components/showcase', import.meta.url),
    );
    const faded: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (name.endsWith('.tsx') && !name.endsWith('.test.tsx'))
          if (/<Kbd[^>]*?opacity[^>]*?\/>/.test(readFileSync(path, 'utf8'))) faded.push(path);
      }
    };
    walk(here);
    walk(showcase);
    expect(faded).toEqual([]);
  });

  it('reaches 4.5:1 on the key background in light and dark', () => {
    expect(contrast(token(light, 'text'), token(light, 'surface-2'))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(token(dark, 'text'), token(dark, 'surface-2'))).toBeGreaterThanOrEqual(4.5);
  });
});

describe('the dark accent fill', () => {
  const css = readFileSync(new URL('../styles/tokens.css', import.meta.url), 'utf8');
  const blocks = [":root[data-theme='dark'] {", ':root:not([data-theme]) {'].map((start) =>
    css.slice(css.indexOf(start), css.indexOf('}', css.indexOf(start))),
  );

  it('carries white text at 4.5:1 and stands out from the surface at 3:1', () => {
    for (const block of blocks)
      for (const name of ['accent-fill', 'accent-fill-hover']) {
        expect(contrast(token(block, name), token(block, 'on-accent'))).toBeGreaterThanOrEqual(4.5);
        expect(contrast(token(block, name), token(block, 'surface'))).toBeGreaterThanOrEqual(3);
      }
  });
});
