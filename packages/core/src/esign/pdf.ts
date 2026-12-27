import {
  PDFDocument,
  PDFName,
  PDFString,
  rgb,
  StandardFonts,
  type PDFDict,
  type PDFFont,
  type PDFPage,
} from 'pdf-lib';

// pdf-lib keeps the document information dictionary private in its typings, but it is there.
const infoOf = (pdf: PDFDocument) => (pdf as unknown as { getInfoDict(): PDFDict }).getInfoDict();

/*
 * Stamps signatures onto a PDF and appends the certificate page. Always rebuilt from the original
 * (the version before the first signature) with every signature so far, so each signed version is
 * the original plus blocks plus one certificate page. The manifest in the PDF's info dictionary
 * lets `verifySignedDocument` compare the file with the database records.
 */

export const MANIFEST_KEY = 'SolarHRSignatureManifest';

export interface SignedEntry {
  orderNo: number;
  signerUserId: string;
  signerName: string;
  roleLabel: string;
  method: 'typed' | 'drawn';
  typedName: string | null;
  png: Buffer | null;
  artefactSha256: string;
  signedAt: Date;
  ipAddress: string | null;
  docSha256Before: string;
}

export interface StampInput {
  reference: string;
  title: string;
  /** SHA-256 of the original, before any signature. */
  originalSha256: string;
  consentText: string;
  placement: 'last_page' | 'own_page';
  entries: SignedEntry[];
}

export interface Manifest {
  v: 1;
  reference: string;
  originalSha256: string;
  signatures: { order: number; userId: string; before: string; artefact: string; at: string }[];
}

const INK = rgb(0.114, 0.114, 0.122);
const MUTED = rgb(0.431, 0.431, 0.451);
const RULE = rgb(0.78, 0.78, 0.8);
const A4: [number, number] = [595.28, 841.89];

/**
 * The text as the font can set it, losing nothing: a character the font lacks becomes `[U+XXXX]`,
 * never "?". `lossless` is true when nothing had to be replaced.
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

/** Said on a page that had to print code points. */
export const CODE_POINT_NOTE =
  'This page’s font cannot set every character. Each such character is printed as its code point in square brackets, for example [U+0930]. The stored record holds the text as it was entered.';

function utc(date: Date): string {
  return `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

/** Lines of at most `width`: by words, and inside a word that is wider than a whole line. */
export function wrapLines(font: PDFFont, text: string, size: number, width: number): string[] {
  const fits = (value: string) => font.widthOfTextAtSize(value, size) <= width;
  const lines: string[] = [];
  let line = '';
  for (const word of printableText(font, text).text.split(/ +/)) {
    const joined = line ? `${line} ${word}` : word;
    if (fits(joined)) {
      line = joined;
      continue;
    }
    if (line) lines.push(line);
    line = '';
    for (const char of word) {
      if (line && !fits(line + char)) {
        lines.push(line);
        line = '';
      }
      line += char;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/**
 * A name in a signature box, where there is room for one short line: as it is, or a pointer to the
 * certificate page, which prints it whole. Never cut in the middle of a code point.
 */
function boxed(font: PDFFont, text: string, length: number): string {
  const printed = printableText(font, text);
  return printed.lossless ? printed.text.slice(0, length) : 'Name: see the certificate page';
}

async function drawBlock(
  pdf: PDFDocument,
  page: PDFPage,
  entry: SignedEntry,
  x: number,
  y: number,
  width: number,
  fonts: { regular: PDFFont; bold: PDFFont; script: PDFFont },
) {
  page.drawText('Signed electronically', {
    x,
    y: y + 78,
    size: 7,
    font: fonts.regular,
    color: MUTED,
  });
  if (entry.method === 'drawn' && entry.png) {
    const image = await pdf.embedPng(entry.png);
    const scale = Math.min((width - 10) / image.width, 40 / image.height);
    page.drawImage(image, {
      x,
      y: y + 34,
      width: image.width * scale,
      height: image.height * scale,
    });
  } else {
    page.drawText(boxed(fonts.script, entry.typedName ?? entry.signerName, 30), {
      x,
      y: y + 42,
      size: 17,
      font: fonts.script,
      color: INK,
    });
  }
  page.drawLine({
    start: { x, y: y + 32 },
    end: { x: x + width - 10, y: y + 32 },
    thickness: 0.6,
    color: INK,
  });
  page.drawText(boxed(fonts.bold, entry.signerName, 34), {
    x,
    y: y + 21,
    size: 8.5,
    font: fonts.bold,
    color: INK,
  });
  page.drawText(boxed(fonts.regular, entry.roleLabel, 38), {
    x,
    y: y + 11,
    size: 7.5,
    font: fonts.regular,
    color: MUTED,
  });
  page.drawText(utc(entry.signedAt), { x, y: y + 2, size: 7.5, font: fonts.regular, color: MUTED });
}

export async function buildSignedPdf(original: Uint8Array, input: StampInput): Promise<Uint8Array> {
  const pdf = await PDFDocument.load(original);
  const fonts = {
    regular: await pdf.embedFont(StandardFonts.Helvetica),
    bold: await pdf.embedFont(StandardFonts.HelveticaBold),
    script: await pdf.embedFont(StandardFonts.TimesRomanItalic),
    mono: await pdf.embedFont(StandardFonts.Courier),
  };

  // Signature blocks: three to a row, at the foot of the last page or on a page of their own.
  const pages = pdf.getPages();
  const blockPage = input.placement === 'own_page' ? pdf.addPage(A4) : pages[pages.length - 1]!;
  const blockWidth = 170;
  const startX = 48;
  const baseY = input.placement === 'own_page' ? A4[1] - 200 : 64;
  if (input.placement === 'own_page') {
    blockPage.drawText('Signature page', {
      x: 48,
      y: A4[1] - 80,
      size: 16,
      font: fonts.bold,
      color: INK,
    });
    blockPage.drawText(printableText(fonts.regular, input.title).text.slice(0, 90), {
      x: 48,
      y: A4[1] - 100,
      size: 10,
      font: fonts.regular,
      color: MUTED,
    });
  }
  for (const [index, entry] of input.entries.entries()) {
    const column = index % 3;
    const row = Math.floor(index / 3);
    await drawBlock(
      pdf,
      blockPage,
      entry,
      startX + column * (blockWidth + 6),
      baseY + row * 96,
      blockWidth,
      fonts,
    );
  }

  // Certificate page.
  let cert = pdf.addPage(A4);
  let y = A4[1] - 64;
  const left = 48;
  const textWidth = A4[0] - 2 * left;
  let replaced = false;
  /** A new page when what comes next would run off this one. */
  const room = (height: number) => {
    if (y - height >= 48) return;
    cert = pdf.addPage(A4);
    y = A4[1] - 64;
  };
  const line = (text: string, size: number, font: PDFFont, color = INK, gap = 6) => {
    if (!printableText(font, text).lossless) replaced = true;
    for (const part of wrapLines(font, text, size, textWidth)) {
      room(size + gap);
      cert.drawText(part, { x: left, y, size, font, color });
      y -= size + gap;
    }
  };
  line('Certificate of electronic signature', 18, fonts.bold, INK, 10);
  line(`Reference ${input.reference}`, 11, fonts.bold);
  line(`Document: ${input.title}`, 10, fonts.regular, MUTED, 4);
  line(`SHA-256 of the document before any signature:`, 8.5, fonts.regular, MUTED, 2);
  cert.drawText(input.originalSha256, { x: left, y, size: 7.5, font: fonts.mono, color: INK });
  y -= 24;
  cert.drawLine({
    start: { x: left, y },
    end: { x: A4[0] - left, y },
    thickness: 0.6,
    color: RULE,
  });
  y -= 20;
  for (const entry of input.entries) {
    line(`${entry.orderNo}. ${entry.signerName}, ${entry.roleLabel}`, 10.5, fonts.bold, INK, 3);
    line(
      `Signed ${utc(entry.signedAt)} · ${entry.method === 'drawn' ? 'drawn signature' : `typed name "${entry.typedName}"`}${entry.ipAddress ? ` · IP ${entry.ipAddress}` : ''}`,
      8.5,
      fonts.regular,
      MUTED,
      2,
    );
    // The two hashes stay together.
    room(40);
    cert.drawText(`Document hash before signing: ${entry.docSha256Before}`, {
      x: left,
      y,
      size: 6.6,
      font: fonts.mono,
      color: MUTED,
    });
    y -= 12;
    cert.drawText(`Signature artefact hash:       ${entry.artefactSha256}`, {
      x: left,
      y,
      size: 6.6,
      font: fonts.mono,
      color: MUTED,
    });
    y -= 22;
  }
  cert.drawLine({
    start: { x: left, y },
    end: { x: A4[0] - left, y },
    thickness: 0.6,
    color: RULE,
  });
  y -= 18;
  line('Consent shown to each signer', 9, fonts.bold, INK, 3);
  line(input.consentText, 8.5, fonts.regular, MUTED, 3);
  y -= 8;
  line(
    'This is an in-house electronic signature recorded by SolarHR: each signer signed as their authenticated self. It is not a government-issued or third-party e-sign. The records can be re-checked with the reference above.',
    8,
    fonts.regular,
    MUTED,
    3,
  );

  if (replaced) {
    y -= 6;
    line(CODE_POINT_NOTE, 8, fonts.regular, MUTED, 3);
  }

  const manifest: Manifest = {
    v: 1,
    reference: input.reference,
    originalSha256: input.originalSha256,
    signatures: input.entries.map((entry) => ({
      order: entry.orderNo,
      userId: entry.signerUserId,
      before: entry.docSha256Before,
      artefact: entry.artefactSha256,
      at: entry.signedAt.toISOString(),
    })),
  };
  infoOf(pdf).set(PDFName.of(MANIFEST_KEY), PDFString.of(JSON.stringify(manifest)));
  pdf.setProducer('SolarHR');
  pdf.setModificationDate(new Date(input.entries.at(-1)!.signedAt));
  return pdf.save({ useObjectStreams: false });
}

/** Reads the manifest from a signed PDF; null when absent or unreadable. */
export async function readManifest(bytes: Uint8Array): Promise<Manifest | null> {
  try {
    const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
    const value = infoOf(pdf).get(PDFName.of(MANIFEST_KEY));
    if (!(value instanceof PDFString)) return null;
    const parsed = JSON.parse(value.decodeText()) as Manifest;
    return parsed.v === 1 ? parsed : null;
  } catch {
    return null;
  }
}
