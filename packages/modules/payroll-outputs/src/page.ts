/* eslint-disable solarhr-design/no-raw-design-values -- a printed page: white paper in either theme. */

/**
 * A page as the screen shows it: white paper with the printed page's margins, whatever the app's
 * theme (the printed file gets its margins from the printer).
 */
export function previewPage(html: string): string {
  return html.replace(
    '</head>',
    '<style>html{background:#fff}body{padding:16mm 18mm}</style></head>',
  );
}

/** A page to print from the browser: the printed page's margins, on paper and on screen. */
export function printPage(html: string): string {
  return previewPage(html).replace(
    '</head>',
    '<style>@page{margin:14mm 16mm}@media print{body{padding:0}}</style></head>',
  );
}
