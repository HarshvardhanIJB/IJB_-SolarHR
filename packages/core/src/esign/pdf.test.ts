import { describe, expect, it } from 'vitest';
import { samplePdf, TINY_PNG } from '../documents/test-files';
import { inspectPdf } from '../pdf/test-utils';
import { buildSignedPdf, readManifest, type SignedEntry } from './pdf';

const entry = (order: number, overrides: Partial<SignedEntry> = {}): SignedEntry => ({
  orderNo: order,
  signerUserId: `00000000-0000-4000-8000-00000000000${order}`,
  signerName: `Signer ${order} Demo`,
  roleLabel: order === 1 ? 'Candidate' : 'HR Administrator',
  method: 'typed',
  typedName: `Signer ${order} Demo`,
  png: null,
  artefactSha256: 'a'.repeat(64),
  signedAt: new Date('2026-11-19T07:00:00Z'),
  ipAddress: '203.0.113.9',
  docSha256Before: 'b'.repeat(64),
  ...overrides,
});

describe('signed PDF', () => {
  it('stamps blocks on the last page and appends one certificate page', async () => {
    const original = await samplePdf('Letter body');
    const signed = await buildSignedPdf(original, {
      reference: 'ESG-TEST000000000001',
      title: 'Offer letter',
      originalSha256: 'c'.repeat(64),
      consentText: 'I agree to sign this document electronically.',
      placement: 'last_page',
      entries: [entry(1), entry(2, { method: 'drawn', png: TINY_PNG, typedName: null })],
    });
    const pdf = await inspectPdf(signed);
    expect(pdf.pages).toBe(2);
    expect(pdf.pageTexts[0]).toContain('Signed electronically');
    expect(pdf.pageTexts[0]).toContain('Signer 1 Demo');
    expect(pdf.pageTexts[1]).toContain('Certificate of electronic signature');
    expect(pdf.pageTexts[1]).toContain('ESG-TEST000000000001');
    expect(pdf.images).toBeGreaterThanOrEqual(1);
    expect(await readManifest(signed)).toMatchObject({
      v: 1,
      reference: 'ESG-TEST000000000001',
      originalSha256: 'c'.repeat(64),
    });
    expect((await readManifest(signed))!.signatures).toHaveLength(2);
    expect(await readManifest(original)).toBeNull();
  });

  it('can put the signature blocks on a page of their own', async () => {
    const signed = await buildSignedPdf(await samplePdf('Letter body'), {
      reference: 'ESG-TEST000000000002',
      title: 'Policy',
      originalSha256: 'd'.repeat(64),
      consentText: 'I agree.',
      placement: 'own_page',
      entries: [entry(1)],
    });
    const pdf = await inspectPdf(signed);
    expect(pdf.pages).toBe(3); // original, signature page, certificate
    expect(pdf.pageTexts[1]).toContain('Signature page');
    expect(pdf.pageTexts[0]).not.toContain('Signed electronically');
  });

  it('breaks the certificate over pages when many long names would run off one', async () => {
    const long = 'अनन्या सुब्रमण्यम '.repeat(4);
    const signed = await buildSignedPdf(await samplePdf('x'), {
      reference: 'ESG-TEST000000000004',
      title: 'Letter',
      originalSha256: 'e'.repeat(64),
      consentText: 'I agree.',
      placement: 'last_page',
      entries: [1, 2, 3, 4, 5, 6].map((n) => entry(n, { signerName: long, typedName: long })),
    });
    const pdf = await inspectPdf(signed);
    expect(pdf.pages).toBeGreaterThan(2);
    // The last signer's hashes and the consent are on a page, not below one.
    expect(pdf.pageTexts.at(-1)).toContain('Consent shown to each signer');
  });

  it('prints what the font cannot draw as code points, never as a question mark', async () => {
    const signed = await buildSignedPdf(await samplePdf('x'), {
      reference: 'ESG-TEST000000000003',
      title: 'Letter',
      originalSha256: 'e'.repeat(64),
      consentText: 'I agree.',
      placement: 'last_page',
      entries: [entry(1, { signerName: 'अनन्या Demo', typedName: 'अनन्या Demo' })],
    });
    const pdf = await inspectPdf(signed);
    expect(pdf.pages).toBe(2);
    const certificate = pdf.pageTexts[1]!;
    expect(certificate).toContain('[U+0905]');
    expect(certificate).toContain('code point');
    expect(pdf.pageTexts.join(' ')).not.toContain('?');
  });
});
