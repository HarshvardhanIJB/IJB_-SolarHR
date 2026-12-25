import { PDFDocument, StandardFonts } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { buildEvidencePdf, printableText, type SignatureEvidence } from './evidence';

const evidence: SignatureEvidence = {
  reference: 'ESG-KTWB-ZHQD-XNPL',
  documentTitle: 'Appointment letter',
  signerName: 'आशा Demo',
  roleLabel: 'Employee',
  method: 'typed',
  signedAt: new Date('2026-12-01T05:30:00Z'),
  typedName: 'आशा Demo',
  ipAddress: '203.0.113.7',
  userAgent: 'Test browser',
  consentText: 'I agree to sign this document electronically.',
  docSha256Before: 'a'.repeat(64),
  docSha256After: 'b'.repeat(64),
};

describe('signature evidence', () => {
  it('never puts a question mark for a character the font lacks', async () => {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    expect(printableText(font, 'आशा Demo')).toEqual({
      text: '[U+0906][U+0936][U+093E] Demo',
      lossless: false,
    });
    expect(printableText(font, 'Zoë Demo?')).toEqual({ text: 'Zoë Demo?', lossless: true });
  });

  it('makes the same bytes for the same signature, so a listed hash stays true', async () => {
    const first = await buildEvidencePdf(evidence);
    const second = await buildEvidencePdf(evidence);
    expect(Buffer.from(first).equals(Buffer.from(second))).toBe(true);
    expect((await PDFDocument.load(first)).getPageCount()).toBeGreaterThanOrEqual(1);
  });
});
