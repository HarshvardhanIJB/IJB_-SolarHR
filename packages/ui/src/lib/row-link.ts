/** A table row that stands for a page: the clicks that open it in a new tab, as a link would. */

export interface RowClick {
  /** 0 the main button, 1 the middle one. */
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  target: EventTarget | null;
}

/** Controls inside a row keep their own clicks. */
const OWN_CLICK = 'a, button, input, label, select, textarea, [role="checkbox"], [role="menuitem"]';

export function newTabHref(click: RowClick, href: string | null | undefined): string | null {
  if (!href) return null;
  const asked = click.button === 1 || click.metaKey || click.ctrlKey || click.shiftKey;
  if (!asked || (click.button !== 0 && click.button !== 1)) return null;
  const target = click.target as { closest?: (selector: string) => unknown } | null;
  return target?.closest?.(OWN_CLICK) ? null : href;
}
