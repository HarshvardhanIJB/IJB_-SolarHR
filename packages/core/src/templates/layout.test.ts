import { describe, expect, it } from 'vitest';
import {
  buildDocumentHtml,
  PAGE_MARGIN_MM,
  pageMargins,
  pageRule,
  pageSpecSchema,
  resolvePage,
} from './layout';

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
    expect(pageRule()).toBe('@page { size: A4; margin: 16mm 18mm 24mm 18mm; }');
    expect(pageRule({})).toBe('@page { size: A4; margin: 16mm 18mm 24mm 18mm; }');
    expect(pageRule({ size: 'A4', orientation: 'portrait' })).toBe(
      '@page { size: A4; margin: 16mm 18mm 24mm 18mm; }',
    );
  });

  it('gives a letter the same HTML whether the page is left out or stated as A4 portrait', () => {
    const plain = buildDocumentHtml(input);
    expect(buildDocumentHtml({ ...input, page: undefined })).toBe(plain);
    expect(buildDocumentHtml({ ...input, page: { size: 'A4', orientation: 'portrait' } })).toBe(
      plain,
    );
    expect(plain).toContain('@page { size: A4; margin: 16mm 18mm 24mm 18mm; }');
  });

  it('writes the page a caller asks for', () => {
    expect(pageRule({ orientation: 'landscape' })).toBe(
      '@page { size: A4 landscape; margin: 16mm 18mm 24mm 18mm; }',
    );
    expect(pageRule({ size: 'A3' })).toBe('@page { size: A3; margin: 16mm 18mm 24mm 18mm; }');
    expect(pageRule({ size: 'A3', orientation: 'landscape' })).toBe(
      '@page { size: A3 landscape; margin: 16mm 18mm 24mm 18mm; }',
    );
    const html = buildDocumentHtml({ ...input, page: { size: 'A3', orientation: 'landscape' } });
    expect(html).toContain('@page { size: A3 landscape; margin: 16mm 18mm 24mm 18mm; }');
    expect(html).not.toContain('@page { size: A4; margin: 16mm 18mm 24mm 18mm; }');
  });

  it('has one source for the margins: the default unless the page states others', () => {
    expect(pageMargins()).toEqual(PAGE_MARGIN_MM);
    expect(pageMargins({ marginMm: { top: 10, right: 12, bottom: 14, left: 16 } })).toEqual({
      top: 10,
      right: 12,
      bottom: 14,
      left: 16,
    });
    expect(pageRule({ marginMm: { top: 10, right: 12, bottom: 14, left: 16 } })).toBe(
      '@page { size: A4; margin: 10mm 12mm 14mm 16mm; }',
    );
    // Full bleed, for a layout that asks for it (a letterhead image to the edge).
    expect(pageRule({ marginMm: { top: 0, right: 0, bottom: 0, left: 0 } })).toBe(
      '@page { size: A4; margin: 0; }',
    );
  });

  it('accepts only the sizes and orientations the renderer prints', () => {
    expect(pageSpecSchema.safeParse({ size: 'A3', orientation: 'landscape' }).success).toBe(true);
    expect(pageSpecSchema.safeParse({ size: 'Letter' }).success).toBe(false);
    expect(pageSpecSchema.safeParse({ orientation: 'sideways' }).success).toBe(false);
    expect(pageSpecSchema.safeParse({ size: 'A4', margin: '0' }).success).toBe(false);
    const sides = { top: 10, right: 10, bottom: 10, left: 10 };
    expect(pageSpecSchema.safeParse({ marginMm: sides }).success).toBe(true);
    expect(pageSpecSchema.safeParse({ marginMm: { ...sides, top: 61 } }).success).toBe(false);
    expect(pageSpecSchema.safeParse({ marginMm: { ...sides, left: -1 } }).success).toBe(false);
    expect(pageSpecSchema.safeParse({ marginMm: { top: 10 } }).success).toBe(false);
  });
});
