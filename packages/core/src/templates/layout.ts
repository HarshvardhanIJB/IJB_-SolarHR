import { z } from 'zod';
import { escapeHtml } from './html';

/*
 * The print layout around a merged letter body: letterhead, logo, letter number, page rules. The
 * page is A4 portrait unless the caller (or the template's options) says another size or orientation.
 * Pure string building (no fonts read, no browser). Everything inserted is escaped; images come in
 * as data URIs so rendering never fetches anything. A strict CSP is set as a second line of defence.
 */

const marginMm = z.number().min(0).max(60);

/** Paper sizes the renderer prints. */

export const pageSpecSchema = z.strictObject({
  size: z.enum(['A4', 'A3']).optional(),
  orientation: z.enum(['portrait', 'landscape']).optional(),
  /**
   * Margins in millimetres, all four together; all zero prints to the edge (full bleed). The
   * running foot line (and the page number in it) needs a bottom margin of at least 12.5 mm to sit
   * 10 mm clear of the paper's edge: under that, no foot line is printed, and a render that asks
   * for page numbers is refused. Header lines need 10 mm plus 2.5 mm per line and the page number.
   */
  marginMm: z
    .strictObject({ top: marginMm, right: marginMm, bottom: marginMm, left: marginMm })
    .optional(),
});

export type PageSpec = z.infer<typeof pageSpecSchema>;
export type PageSize = NonNullable<PageSpec['size']>;
export type PageOrientation = NonNullable<PageSpec['orientation']>;

/** The page a document prints on: A4 portrait unless stated. */
export function resolvePage(page?: PageSpec | undefined): {
  size: PageSize;
  orientation: PageOrientation;
} {
  return { size: page?.size ?? 'A4', orientation: page?.orientation ?? 'portrait' };
}

export interface PageMargins {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/**
 * The margins a document prints with, in millimetres: the ones it states, else the default. The
 * only place margins are decided: the CSS page rule and the renderer's call both read it, so they
 * cannot disagree (a page rule that said 0 once overrode the renderer's margins and every
 * document printed edge to edge).
 */
export function pageMargins(page?: PageSpec | undefined): PageMargins {
  return { ...(page?.marginMm ?? PAGE_MARGIN_MM) };
}

/** The CSS page rule, with the same margins the renderer is given. */
export function pageRule(page?: PageSpec | undefined): string {
  const { size, orientation } = resolvePage(page);
  const m = pageMargins(page);
  const margin =
    m.top === 0 && m.right === 0 && m.bottom === 0 && m.left === 0
      ? '0'
      : `${m.top}mm ${m.right}mm ${m.bottom}mm ${m.left}mm`;
  return `@page { size: ${size}${orientation === 'landscape' ? ' landscape' : ''}; margin: ${margin}; }`;
}

export interface LetterEntity {
  legalName: string;
  tradeName?: string | null;
  addressLines: string[];
  cin?: string | null;
}

export interface LayoutInput {
  title: string;
  bodyHtml: string;
  entity: LetterEntity;
  /** `data:image/png;base64,…` of the entity logo, when it has one. */
  logoDataUri?: string | null;
  /** Full-width letterhead image; replaces the text letterhead when present. */
  letterheadDataUri?: string | null;
  letterNumber?: string | null;
  issueDateText?: string | null;
  /**
   * How the top of the page is drawn. `letterhead` (the default): the letterhead image, or the logo
   * beside the name and address. `logo`: only the logo, with a rule under it (the name when there
   * is no logo). `logo_name`: the logo and the legal name, with a rule.
   */
  frame?: 'letterhead' | 'logo' | 'logo_name';
  /** `@font-face` rules for the offline fonts. */
  fontCss: string;
  /** Paper size and orientation; A4 portrait when left out. */
  page?: PageSpec | undefined;
}

// Print-only colours: letters print in black and grey regardless of the app theme.
const INK = '#1D1D1F';
const MUTED = '#6E6E73';
const RULE = '#C7C7CC';
const SOLAR = '#FF6A00';

export const PAGE_MARGIN_MM = { top: 16, right: 18, bottom: 24, left: 18 } as const;

const css = (fontCss: string, page?: PageSpec | undefined) => `
${fontCss}
${pageRule(page)}
* { box-sizing: border-box; }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { margin: 0; color: ${INK}; font-family: Inter, -apple-system, 'Segoe UI', Arial, sans-serif;
  font-size: 10.5pt; line-height: 1.55; font-variant-numeric: tabular-nums; }
.letterhead { display: flex; align-items: center; gap: 14px; border-bottom: 2px solid ${SOLAR};
  padding-bottom: 10px; margin-bottom: 18px; }
.letterhead img.logo { height: 44px; width: auto; }
.letterhead .name { font-size: 15pt; font-weight: 600; letter-spacing: -0.01em; }
.letterhead .address { font-size: 8.5pt; color: ${MUTED}; line-height: 1.4; }
.letterhead-image { width: 100%; margin-bottom: 14px; }
.letterhead.plain { border-bottom: 1px solid ${INK}; padding-bottom: 8px; margin-bottom: 12px; }
.meta { display: flex; justify-content: space-between; font-size: 9.5pt; color: ${MUTED}; margin-bottom: 16px; }
h1 { font-size: 15pt; font-weight: 600; margin: 0 0 10px; letter-spacing: -0.01em; }
h2 { font-size: 12pt; font-weight: 600; margin: 14px 0 6px; }
h3, h4 { font-size: 10.5pt; font-weight: 600; margin: 10px 0 4px; }
p { margin: 0 0 9px; orphans: 3; widows: 3; }
ul, ol { margin: 0 0 9px; padding-left: 20px; }
table { border-collapse: collapse; width: 100%; margin: 0 0 12px; }
th, td { border: 1px solid ${RULE}; padding: 5px 8px; text-align: left; vertical-align: top; }
th { background: #F5F5F7; font-weight: 600; }
blockquote { margin: 0 0 9px; padding-left: 12px; border-left: 3px solid ${RULE}; color: ${MUTED}; }
.subject { font-weight: 600; margin-bottom: 12px; }
.muted { color: ${MUTED}; }
.right { text-align: right; }
.center { text-align: center; }
.amount { font-variant-numeric: tabular-nums; white-space: nowrap; }
.label { color: ${MUTED}; }
.keep-together { break-inside: avoid; }
.page-break { break-before: page; }
.signature-area { margin-top: 28px; min-height: 90px; break-inside: avoid; }
.signature-line { border-top: 1px solid ${INK}; width: 200px; margin-top: 44px; padding-top: 4px; font-size: 9.5pt; }
`;

export function buildDocumentHtml(input: LayoutInput): string {
  const { entity } = input;
  const logo = input.logoDataUri ? `<img class="logo" alt="" src="${input.logoDataUri}">` : '';
  const plain =
    input.frame === 'logo'
      ? logo || `<div class="name">${escapeHtml(entity.tradeName || entity.legalName)}</div>`
      : `${logo}<div class="name">${escapeHtml(entity.legalName)}</div>`;
  const drawn = input.letterheadDataUri
    ? `<img class="letterhead-image" alt="" src="${input.letterheadDataUri}">`
    : `<div class="letterhead">${
        logo
      }<div><div class="name">${escapeHtml(entity.tradeName || entity.legalName)}</div>
<div class="address">${escapeHtml(entity.legalName)}${
        entity.cin ? ` · CIN ${escapeHtml(entity.cin)}` : ''
      }<br>${entity.addressLines.map(escapeHtml).join(', ')}</div></div></div>`;
  const letterhead =
    input.frame === 'logo' || input.frame === 'logo_name'
      ? `<div class="letterhead plain">${plain}</div>`
      : drawn;
  const meta =
    input.letterNumber || input.issueDateText
      ? `<div class="meta"><span>${input.letterNumber ? `Ref: ${escapeHtml(input.letterNumber)}` : ''}</span><span>${
          input.issueDateText ? `Date: ${escapeHtml(input.issueDateText)}` : ''
        }</span></div>`
      : '';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:">
<title>${escapeHtml(input.title)}</title>
<style>${css(input.fontCss, input.page)}</style></head>
<body>${letterhead}${meta}${input.bodyHtml}</body></html>`;
}
