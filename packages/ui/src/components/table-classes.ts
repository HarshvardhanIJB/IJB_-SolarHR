/** The look of a table cell, shared by `DataTable` and the static `Table` parts. Not exported. */
export const HEAD_CELL =
  'h-[32px] whitespace-nowrap border-b border-border px-3 text-caption font-medium text-text-2 first:pl-4 last:pr-4';

/** The density is read from the page, so a compact table is compact from the first paint. */
export const BODY_CELL =
  'h-[40px] whitespace-nowrap border-b border-border px-3 text-callout first:pl-4 last:pr-4 compact:h-[32px]';

export const FOOT_CELL =
  'h-[40px] whitespace-nowrap border-t border-border-strong px-3 text-left text-callout font-semibold first:pl-4 last:pr-4 compact:h-[32px]';

export const NUMBER_CELL = 'num text-right';
