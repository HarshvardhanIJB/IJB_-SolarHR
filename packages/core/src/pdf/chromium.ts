import { chromium, type Browser } from 'playwright-core';
import { escapeHtml } from '../templates/html';
import type { PdfRenderer } from '../templates/generate';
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

export interface ChromiumPdfRenderer extends PdfRenderer {
  close(): Promise<void>;
}

const FOOTER_STYLE =
  'font-family: Arial, Helvetica, sans-serif; font-size: 8px; color: #6E6E73; width: 100%; padding: 0 18mm; display: flex; justify-content: space-between;';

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
    headerRight,
    page: paper,
  }: Parameters<PdfRenderer['render']>[0]) {
    const pageNumber = 'Page <span class="pageNumber"></span> of <span class="totalPages"></span>';
    const header = headerRight
      ? `<div style="${FOOTER_STYLE} flex-direction: column; align-items: flex-end;">${headerRight.map((line) => `<span>${escapeHtml(line)}</span>`).join('')}<span>${pageNumber}</span></div>`
      : '<div></div>';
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
        format: paper?.size ?? 'A4',
        landscape: paper?.landscape ?? false,
        printBackground: true,
        displayHeaderFooter: true,
        headerTemplate: header,
        footerTemplate: `<div style="${FOOTER_STYLE}"><span>${escapeHtml(footerLeft ?? '')}</span><span>${headerRight ? '' : pageNumber}</span></div>`,
        margin: paper
          ? { top: '18mm', right: '8mm', bottom: '14mm', left: '8mm' }
          : { top: '16mm', right: '18mm', bottom: '24mm', left: '18mm' },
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
