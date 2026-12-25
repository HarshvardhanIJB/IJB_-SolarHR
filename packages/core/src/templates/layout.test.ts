import { describe, expect, it } from 'vitest';
import { buildDocumentHtml, pageRule, pageSpecSchema, resolvePage } from './layout';

const input = {
  title: 'Letter',
  bodyHtml: '<p>Body</p>',
  entity: { legalName: 'Demo Helios Engineering Private Limited', addressLines: ['1 Test Road'] },
  letterNumber: 'OFR/DHE/26-27/0001',
  issueDateText: '19 Nov 2026',
  fontCss: '',
};

describe('page size and orientation', () => {
  it('is A4 portrait unless stated, with exactly the page rule the layout always had', () => {
    expect(resolvePage()).toEqual({ size: 'A4', orientation: 'portrait' });
    expect(pageRule()).toBe('@page { size: A4; margin: 0; }');
    expect(pageRule({})).toBe('@page { size: A4; margin: 0; }');
    expect(pageRule({ size: 'A4', orientation: 'portrait' })).toBe(
      '@page { size: A4; margin: 0; }',
    );
  });

  it('gives a letter the same HTML whether the page is left out or stated as A4 portrait', () => {
    const plain = buildDocumentHtml(input);
    expect(buildDocumentHtml({ ...input, page: undefined })).toBe(plain);
    expect(buildDocumentHtml({ ...input, page: { size: 'A4', orientation: 'portrait' } })).toBe(
      plain,
    );
    expect(plain).toContain('@page { size: A4; margin: 0; }');
  });

  it('writes the page a caller asks for', () => {
    expect(pageRule({ orientation: 'landscape' })).toBe('@page { size: A4 landscape; margin: 0; }');
    expect(pageRule({ size: 'A3' })).toBe('@page { size: A3; margin: 0; }');
    expect(pageRule({ size: 'A3', orientation: 'landscape' })).toBe(
      '@page { size: A3 landscape; margin: 0; }',
    );
    const html = buildDocumentHtml({ ...input, page: { size: 'A3', orientation: 'landscape' } });
    expect(html).toContain('@page { size: A3 landscape; margin: 0; }');
    expect(html).not.toContain('@page { size: A4; margin: 0; }');
  });

  it('accepts only the sizes and orientations the renderer prints', () => {
    expect(pageSpecSchema.safeParse({ size: 'A3', orientation: 'landscape' }).success).toBe(true);
    expect(pageSpecSchema.safeParse({ size: 'Letter' }).success).toBe(false);
    expect(pageSpecSchema.safeParse({ orientation: 'sideways' }).success).toBe(false);
    expect(pageSpecSchema.safeParse({ size: 'A4', margin: '0' }).success).toBe(false);
    const sides = { top: 18, right: 8, bottom: 14, left: 8 };
    expect(pageSpecSchema.safeParse({ marginMm: sides }).success).toBe(true);
    expect(pageSpecSchema.safeParse({ marginMm: { top: 18 } }).success).toBe(false);
    // Margins are the renderer's: the page rule and the letter's HTML stay as they were.
    expect(pageRule({ marginMm: sides })).toBe(pageRule());
  });
});
