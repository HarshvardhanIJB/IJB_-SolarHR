import { describe, expect, it } from 'vitest';
import { simplePdf } from './pdf';

const text = (bytes: Uint8Array) => Buffer.from(bytes).toString('latin1');

describe('the small PDF the module makes for reports and demo policies', () => {
  it('is a well-formed PDF with its cross-reference table', () => {
    const out = text(simplePdf('Joining report', ['Name: Demo Person', 'Place: Demo Branch']));
    expect(out.startsWith('%PDF-1.4')).toBe(true);
    expect(out.trimEnd().endsWith('%%EOF')).toBe(true);
    expect(out).toContain('(Name: Demo Person) Tj');
    const start = Number(/startxref\n(\d+)/.exec(out)![1]);
    expect(out.slice(start, start + 4)).toBe('xref');
  });
  it('escapes brackets and replaces what the standard font cannot print', () => {
    const out = text(simplePdf('A (title)', ['Back\\slash and नमस्ते']));
    expect(out).toContain('(A \\(title\\))');
    expect(out).toContain('Back\\\\slash and ??????');
  });
  it('adds pages when the text is long', () => {
    const paragraphs = Array.from(
      { length: 120 },
      (_, i) => `Paragraph ${i} with some words to fill a line.`,
    );
    const out = text(simplePdf('Long', paragraphs));
    expect(/\/Count (\d+)/.exec(out)![1]).not.toBe('1');
  });
});
