import { and, asc, eq, inArray } from '@solarhr/db/orm';
import { documents, signatures, signingRequests, signingRequestSigners, users } from '@solarhr/db';
import { PDFDocument, rgb, StandardFonts, type PDFFont, type PDFPage } from 'pdf-lib';
import type { ScopedSession } from '../access/scope';
import { loadReadable } from '../documents/service';
import { NotFoundError } from '../errors';

/*
 * The evidence page of one signature: who, when, how, the drawn image, from where, what was signed
 * and what the signer agreed to. It is a record of a signature, so it never stands a "?" in for a
 * character: what the PDF font cannot set is printed as its code point, and the page says so.
 */

export interface SignatureEvidence {
  /** The signing reference; null for a paper signature. */
  reference: string | null;
  documentTitle: string;
  signerName: string;
  roleLabel: string | null;
  method: 'typed' | 'drawn' | 'paper';
  signedAt: Date;
  typedName?: string | null;
  png?: Uint8Array | null;
  ipAddress?: string | null;
  userAgent?: string | null;
  consentText?: string | null;
  docSha256Before?: string | null;
  docSha256After?: string | null;
  /** Paper only: who filed the scan, its hash, and who checked it. */
  filedByName?: string | null;
  scanSha256?: string | null;
  verifiedByName?: string | null;
  verifiedAt?: Date | null;
}

const INK = rgb(0.114, 0.114, 0.122);
const MUTED = rgb(0.431, 0.431, 0.451);
const A4: [number, number] = [595.28, 841.89];
const LEFT = 56;
const WIDTH = A4[0] - 2 * LEFT;

/**
 * The text as the font can set it, losing nothing: a character the font lacks becomes `[U+XXXX]`.
 * `lossless` is true when nothing had to be replaced.
 */
export function printableText(font: PDFFont, text: string): { text: string; lossless: boolean } {
  const supported = new Set(font.getCharacterSet());
  let lossless = true;
  const out = [...text]
    .map((char) => {
      const code = char.codePointAt(0)!;
      if (code === 9 || code === 10 || code === 13) return ' ';
      if (supported.has(code)) return char;
      lossless = false;
      return `[U+${code.toString(16).toUpperCase().padStart(4, '0')}]`;
    })
    .join('');
  return { text: out, lossless };
}

const stamp = (at: Date) => `${at.toISOString().slice(0, 19).replace('T', ' ')} UTC`;

const METHOD_WORDS = {
  typed: 'Typed name, on screen',
  drawn: 'Drawn signature, on screen',
  paper: 'Signed on paper, scan filed',
};

export async function buildEvidencePdf(input: SignatureEvidence): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  // Fixed metadata: the same signature gives the same bytes, so its hash can be listed.
  pdf.setCreationDate(input.signedAt);
  pdf.setModificationDate(input.signedAt);
  pdf.setProducer('SolarHR');
  pdf.setCreator('SolarHR');
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  let page: PDFPage = pdf.addPage(A4);
  let y = A4[1] - 72;
  let replaced = false;

  const room = (height: number) => {
    if (y - height < 56) {
      page = pdf.addPage(A4);
      y = A4[1] - 72;
    }
  };
  /** Wraps by words, and inside a word that is wider than the line (a hash, a long device name). */
  const write = (value: string, size: number, font: PDFFont, color = INK) => {
    const printed = printableText(font, value);
    if (!printed.lossless) replaced = true;
    const fits = (text: string) => font.widthOfTextAtSize(text, size) <= WIDTH;
    const lines: string[] = [];
    let line = '';
    for (const word of printed.text.split(/ +/)) {
      const joined = line ? `${line} ${word}` : word;
      if (fits(joined)) {
        line = joined;
        continue;
      }
      if (line) lines.push(line);
      line = '';
      for (const char of word) {
        if (!fits(line + char)) {
          lines.push(line);
          line = '';
        }
        line += char;
      }
    }
    if (line) lines.push(line);
    for (const text of lines) {
      room(size + 5);
      page.drawText(text, { x: LEFT, y, size, font, color });
      y -= size + 5;
    }
  };
  const field = (label: string, value: string) => {
    room(34);
    write(label, 8, regular, MUTED);
    write(value, 10.5, regular);
    y -= 7;
  };

  write('Signature evidence', 18, bold);
  y -= 6;
  field('Document', input.documentTitle);
  if (input.reference) field('Signing reference', input.reference);
  field('Signer', input.signerName);
  if (input.roleLabel) field('Signed as', input.roleLabel);
  field('Method', METHOD_WORDS[input.method]);
  field(input.method === 'paper' ? 'Recorded at' : 'Signed at', stamp(input.signedAt));
  if (input.typedName) field('Name as typed', input.typedName);
  if (input.png) {
    const image = await pdf.embedPng(input.png);
    const scale = Math.min(260 / image.width, 90 / image.height, 1);
    room(image.height * scale + 24);
    write('Signature as drawn', 8, regular, MUTED);
    y -= image.height * scale;
    page.drawImage(image, {
      x: LEFT,
      y,
      width: image.width * scale,
      height: image.height * scale,
    });
    y -= 18;
  }
  if (input.method !== 'paper') {
    field('IP address', input.ipAddress ?? 'not recorded');
    field('Device', input.userAgent ?? 'not recorded');
    field('Document SHA-256 before signing', input.docSha256Before ?? 'not recorded');
    field('Document SHA-256 after signing', input.docSha256After ?? 'not recorded');
    field('What the signer agreed to', input.consentText ?? 'not recorded');
  } else {
    field('Scan filed by', input.filedByName ?? 'not recorded');
    field('Scan SHA-256', input.scanSha256 ?? 'not recorded');
    field(
      'Checked by',
      input.verifiedByName
        ? `${input.verifiedByName}${input.verifiedAt ? `, ${stamp(input.verifiedAt)}` : ''}`
        : 'not yet checked',
    );
    write(
      'The signature is on the paper the scan shows. No IP address or device is recorded for it.',
      9,
      regular,
      MUTED,
    );
  }
  if (replaced) {
    y -= 6;
    write(
      'This page’s font cannot set every character. Each such character is printed as its code point in square brackets, for example [U+0930]. The stored record holds the text as it was entered.',
      9,
      regular,
      MUTED,
    );
  }
  return pdf.save({ useObjectStreams: false });
}

export interface RecordedSignature {
  id: string;
  documentId: string;
  evidence: SignatureEvidence;
}

/** The electronic signatures on a document, oldest first. Needs read access to the document. */
export async function listDocumentSignatures(
  s: ScopedSession,
  documentId: string,
): Promise<RecordedSignature[]> {
  await loadReadable(s, documentId);
  const rows = await s.tx
    .select({
      signature: signatures,
      reference: signingRequests.reference,
      title: signingRequests.title,
      roleLabel: signingRequestSigners.roleLabel,
    })
    .from(signatures)
    .innerJoin(signingRequests, eq(signingRequests.id, signatures.requestId))
    .innerJoin(signingRequestSigners, eq(signingRequestSigners.id, signatures.signerRowId))
    .where(and(eq(signatures.orgId, s.actor.orgId), eq(signingRequests.documentId, documentId)))
    .orderBy(asc(signatures.signedAt), asc(signatures.id));
  if (rows.length === 0) return [];
  const names = await s.tx
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(
      and(
        eq(users.orgId, s.actor.orgId),
        inArray(users.id, [...new Set(rows.map((row) => row.signature.signerUserId))]),
      ),
    );
  const nameOf = new Map(names.map((row) => [row.id, row.name]));
  return rows.map(({ signature, reference, title, roleLabel }) => ({
    id: signature.id,
    documentId,
    evidence: {
      reference,
      documentTitle: title,
      signerName: nameOf.get(signature.signerUserId) ?? '',
      roleLabel,
      method: signature.method,
      signedAt: signature.signedAt,
      typedName: signature.typedName,
      png: signature.artefactPng,
      ipAddress: signature.ipAddress,
      userAgent: signature.userAgent,
      consentText: signature.consentText,
      docSha256Before: signature.docSha256Before,
      docSha256After: signature.docSha256After,
    },
  }));
}

/** The evidence page of one signature, for someone who may read its document. Audited. */
export async function signatureEvidencePdf(
  s: ScopedSession,
  signatureId: string,
): Promise<{ bytes: Uint8Array; fileName: string }> {
  const [found] = await s.tx
    .select({ documentId: signingRequests.documentId })
    .from(signatures)
    .innerJoin(signingRequests, eq(signingRequests.id, signatures.requestId))
    .innerJoin(documents, eq(documents.id, signingRequests.documentId))
    .where(and(eq(signatures.orgId, s.actor.orgId), eq(signatures.id, signatureId)));
  if (!found) throw new NotFoundError();
  const all = await listDocumentSignatures(s, found.documentId);
  const one = all.find((row) => row.id === signatureId);
  if (!one) throw new NotFoundError();
  const bytes = await buildEvidencePdf(one.evidence);
  await s.audit({
    action: 'esign.evidence',
    entityType: 'documents.document',
    entityId: found.documentId,
    metadata: { signatureId, reference: one.evidence.reference },
  });
  return { bytes, fileName: `evidence-${one.evidence.reference}.pdf` };
}
