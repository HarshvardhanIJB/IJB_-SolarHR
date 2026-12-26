/** The parts of "leave with unsaved changes" that need no React and no DOM. */

export interface LinkClick {
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  defaultPrevented: boolean;
}

export interface LinkInfo {
  /** Absolute URL, as `anchor.href` gives it. */
  href: string;
  target: string;
  download: boolean;
}

/**
 * Where a click on a link would take this tab inside the app (path, query and hash), or null when
 * the page stays: a new tab, a download, a jump within the page. Another origin is also null: that
 * unloads the page, which `beforeunload` already covers.
 */
export function inAppDestination(
  click: LinkClick,
  link: LinkInfo,
  currentHref: string,
): string | null {
  if (click.defaultPrevented || click.button !== 0) return null;
  if (click.metaKey || click.ctrlKey || click.shiftKey || click.altKey) return null;
  if (link.download || (link.target && link.target !== '_self')) return null;
  const to = new URL(link.href, currentHref);
  const from = new URL(currentHref);
  if (to.origin !== from.origin) return null;
  if (to.pathname === from.pathname && to.search === from.search) return null;
  return to.pathname + to.search + to.hash;
}

type LeaveGuard = (proceed: () => void) => void;

const guards: LeaveGuard[] = [];

const askListeners = new Set<() => void>();

/** Hear that the person is about to be asked, to close a menu or sheet the link was in. */
export function onLeaveAsked(listener: () => void): () => void {
  askListeners.add(listener);
  return () => void askListeners.delete(listener);
}

export function announceLeaveAsked(): void {
  askListeners.forEach((l) => l());
}

/** Register a form that has unsaved changes. Returns the way to take it off again. */
export function addLeaveGuard(guard: LeaveGuard): () => void {
  guards.push(guard);
  return () => {
    const i = guards.indexOf(guard);
    if (i >= 0) guards.splice(i, 1);
  };
}

/**
 * For navigation that is not a link (`router.push`, a shortcut, a palette command): runs `proceed`
 * at once when nothing is unsaved, otherwise after the person agrees to lose the changes.
 */
export function requestLeave(proceed: () => void): void {
  const guard = guards.at(-1);
  if (guard) guard(proceed);
  else proceed();
}
