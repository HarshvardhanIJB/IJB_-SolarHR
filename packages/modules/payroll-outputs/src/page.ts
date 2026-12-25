/* eslint-disable solarhr-design/no-raw-design-values -- a printed page: white paper in either theme. */
import { offlineFontCss } from '@solarhr/core/pdf/fonts';
import { escapeText, marginsOf, type PageFields } from './pure';

/**
 * A page as the screen shows it and the browser prints it: white paper whatever the app's theme,
 * the layout's margins as padding on screen (on paper the page rule gives them), and the layout's
 * running lines at the top. It carries the typeface the stored PDFs are set in, so its lines break
 * as theirs do, whatever fonts the machine has. The browser cannot number the pages; the stored file
 * does.
 */
export function previewPage(html: string, layout: PageFields = {}): string {
  const m = marginsOf(layout);
  const lines = layout.pageLines?.length
    ? `<div style="text-align:right;font-size:8pt;color:#6E6E73">${layout.pageLines.map(escapeText).join('<br>')}</div>`
    : '';
  return html
    .replace(
      '</head>',
      `<style>${offlineFontCss()}</style><style>html{background:#fff}body{padding:${m.top}mm ${m.right}mm ${m.bottom}mm ${m.left}mm}@media print{body{padding:0}}</style></head>`,
    )
    .replace('<body>', `<body>${lines}`);
}
