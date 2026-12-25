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

/** The footer line sits inside the side margins: its inset follows them. */
function footerStyle(page?: PageSpec | undefined): string {
  const { left, right } = pageMargins(page);
  const inset = left === right ? `0 ${left}mm` : `0 ${right}mm 0 ${left}mm`;
  return `font-family: Arial, Helvetica, sans-serif; font-size: 8px; color: #6E6E73; width: 100%; padding: ${inset}; display: flex; justify-content: space-between;`;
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
 * The margins and the running header and footer. With no margins and no header lines this is exactly
 * what the renderer always passed: a letter's margins, an empty header, and the page number at the
 * foot.
 */
export function pdfFrame(input: {
  footerLeft?: string | undefined;
  page?: PageSpec | undefined;
  header?: Parameters<PdfRenderer['render']>[0]['header'];
}) {
  const right = input.header?.right ?? [];
  const style = footerStyle(input.page);
  return {
    headerTemplate: right.length
      ? `<div style="${style} flex-direction: column; align-items: flex-end;">${right.map((line) => `<span>${escapeHtml(line)}</span>`).join('')}<span>${PAGE_NUMBER}</span></div>`
      : '<div></div>',
    footerTemplate: `<div style="${style}"><span>${escapeHtml(input.footerLeft ?? '')}</span><span>${right.length ? '' : PAGE_NUMBER}</span></div>`,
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
        ...pdfFrame({ footerLeft, page: pageSpec, header }),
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
