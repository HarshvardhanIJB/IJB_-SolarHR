import { chromium, type Browser } from 'playwright-core';
import { escapeHtml } from '../templates/html';
import type { PdfRenderer } from '../templates/generate';
import { pageMargins, resolvePage, type PageSpec } from '../templates/layout';
import { offlineFontCss } from './fonts';

/*
 * HTML → PDF with headless Chromium (playwright-core, same version as the repo's @playwright/test
 * so the installed browser is reused). Runs in the worker or in tests only; the web app never
 * imports this module. The page is loaded with JavaScript off, and every request that is not a
 * data: URL is blocked and treated as an error: a template that tries to fetch something fails.
 */

export class RemoteResourceError extends Error {
  constructor(readonly url: string) {
    super('Rendering attempted to load a remote resource');
    this.name = 'RemoteResourceError';
  }
}

/**
 * What the renderer tells Chromium about the page. A4 portrait (the default) is exactly the call
 * the renderer always made: `format: 'A4'` and no `landscape` key.
 */
export function pdfPageOptions(page?: PageSpec | undefined): {
  format: 'A4' | 'A3';
  landscape?: true;
} {
  const { size, orientation } = resolvePage(page);
  return { format: size, ...(orientation === 'landscape' ? { landscape: true as const } : {}) };
}

export interface ChromiumPdfRenderer extends PdfRenderer {
  close(): Promise<void>;
}

/**
 * Running lines stay at least this far from the paper's edge (millimetres): many office printers
 * do not print the outer five or so, and Chromium itself draws them about 6 mm from the edge.
 */
export const FRAME_INSET_MM = 10;
/** The height of one running line (8 px text, tight line height), for what a margin must hold. */
export const FRAME_LINE_MM = 2.5;
/** How far Chromium's own placement is moved so the lines clear FRAME_INSET_MM (measured, see the margin tests). */
const FOOTER_LIFT_MM = 5;
const HEADER_DROP_MM = 5;

export class PageFrameError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PageFrameError';
  }
}

/** The running lines sit inside the side margins: their inset follows them. */
function frameStyle(page?: PageSpec | undefined, extra = ''): string {
  const { left, right } = pageMargins(page);
  const inset = left === right ? `0 ${left}mm` : `0 ${right}mm 0 ${left}mm`;
  return `font-family: Arial, Helvetica, sans-serif; font-size: 8px; line-height: ${FRAME_LINE_MM}mm; color: #6E6E73; width: 100%; padding: ${inset}; display: flex; justify-content: space-between;${extra}`;
}

/** The margins handed to Chromium, from the same source as the page rule. */
export function pdfMargin(page?: PageSpec | undefined): {
  top: string;
  right: string;
  bottom: string;
  left: string;
} {
  const m = pageMargins(page);
  return {
    top: `${m.top}mm`,
    right: `${m.right}mm`,
    bottom: `${m.bottom}mm`,
    left: `${m.left}mm`,
  };
}

const PAGE_NUMBER = 'Page <span class="pageNumber"></span> of <span class="totalPages"></span>';

/**
 * The margins and the running header and footer. With no header lines this is a letter's margins,
 * an empty header and the page number at the foot, now at least FRAME_INSET_MM from the edge.
 * A footer is drawn only where the bottom margin can hold it clear of the edge; with a margin too
 * small (a few millimetres, or none for full bleed) there is no running foot. Header lines that
 * the top margin cannot hold are an error, not silently dropped: the caller states a taller margin.
 */
export function pdfFrame(input: {
  footerLeft?: string | undefined;
  page?: PageSpec | undefined;
  header?: Parameters<PdfRenderer['render']>[0]['header'];
  pageNumbers?: boolean | undefined;
}) {
  const right = input.header?.right ?? [];
  const margins = pageMargins(input.page);
  if (right.length > 0) {
    const needed = FRAME_INSET_MM + (right.length + 1) * FRAME_LINE_MM;
    if (margins.top < needed) {
      throw new PageFrameError(
        `${right.length} header lines and the page number need a top margin of at least ${needed} mm; the page states ${margins.top} mm`,
      );
    }
  }
  const footerFits = margins.bottom >= FRAME_INSET_MM + FRAME_LINE_MM;
  if (input.pageNumbers === true && !footerFits) {
    throw new PageFrameError(
      `page numbers need a bottom margin of at least ${FRAME_INSET_MM + FRAME_LINE_MM} mm; the page states ${margins.bottom} mm`,
    );
  }
  const footerStyleText = frameStyle(
    input.page,
    ` padding-bottom: ${FOOTER_LIFT_MM}mm; box-sizing: border-box;`,
  );
  return {
    headerTemplate: right.length
      ? `<div style="${frameStyle(input.page, ` padding-top: ${HEADER_DROP_MM}mm; box-sizing: border-box; flex-direction: column; align-items: flex-end;`)}">${right.map((line) => `<span>${escapeHtml(line)}</span>`).join('')}<span>${PAGE_NUMBER}</span></div>`
      : '<div></div>',
    footerTemplate: footerFits
      ? `<div style="${footerStyleText}"><span>${escapeHtml(input.footerLeft ?? '')}</span><span>${right.length ? '' : PAGE_NUMBER}</span></div>`
      : '<div></div>',
    margin: pdfMargin(input.page),
  };
}

export function createChromiumPdfRenderer(
  options: {
    executablePath?: string;
    /** Extra browser flags (a container with a small memory limit passes its own). */
    args?: string[];
    /** Close the browser after each render that leaves none running (starts again on the next). */
    closeWhenIdle?: boolean;
  } = {},
): ChromiumPdfRenderer {
  let active = 0;
  let browser: Promise<Browser> | undefined;
  const launch = () =>
    (browser ??= chromium.launch({
      headless: true,
      ...(options.executablePath ? { executablePath: options.executablePath } : {}),
      ...(options.args ? { args: options.args } : {}),
    }));

  return {
    fontCss: offlineFontCss(),
    async render(input) {
      active += 1;
      try {
        return await renderOnce(input);
      } finally {
        active -= 1;
        if (options.closeWhenIdle && active === 0) await closeBrowser().catch(() => undefined);
      }
    },
    close: closeBrowser,
  };

  async function renderOnce({
    html,
    footerLeft,
    page: pageSpec,
    header,
    pageNumbers,
  }: Parameters<PdfRenderer['render']>[0]) {
    const instance = await launch();
    const context = await instance.newContext({
      javaScriptEnabled: false,
      serviceWorkers: 'block',
    });
    try {
      const page = await context.newPage();
      let blocked: string | undefined;
      await page.route('**/*', (route) => {
        const url = route.request().url();
        if (url.startsWith('data:') || url === 'about:blank') return route.continue();
        blocked ??= url;
        return route.abort();
      });
      await page.setContent(html, { waitUntil: 'load' });
      const pdf = await page.pdf({
        // A4 portrait unless the caller states another page: the call is then exactly what it was.
        ...pdfPageOptions(pageSpec),
        printBackground: true,
        displayHeaderFooter: true,
        ...pdfFrame({ footerLeft, page: pageSpec, header, pageNumbers }),
      });
      if (blocked) throw new RemoteResourceError(blocked);
      return Buffer.from(pdf);
    } finally {
      await context.close();
    }
  }

  async function closeBrowser() {
    if (browser) {
      const instance = await browser;
      browser = undefined;
      await instance.close();
    }
  }
}
