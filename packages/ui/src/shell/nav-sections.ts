'use client';

import { useCallback, useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react';

export const NAV_SECTIONS_STORAGE_KEY = 'solarhr-nav-sections';

/**
 * Whether every sidebar section starts open. False: only the one the page belongs to does. What the
 * person opens or closes themselves is remembered either way.
 */
export const SECTIONS_START_OPEN: boolean = false;

type Choices = Record<string, boolean>;

function readChoices(): Choices {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(NAV_SECTIONS_STORAGE_KEY) ?? '{}');
    if (!stored || typeof stored !== 'object') return {};
    return Object.fromEntries(
      Object.entries(stored).filter((entry): entry is [string, boolean] => {
        return typeof entry[1] === 'boolean';
      }),
    );
  } catch {
    return {};
  }
}

/**
 * Moves the sidebar's own list, at once and no further than it must, so the current page's link is in
 * view. By hand rather than with `scrollIntoView`, which may scroll the page as well.
 */
export function showCurrentLink(list: HTMLElement | null): void {
  const link = list?.querySelector('[aria-current="page"]')?.getBoundingClientRect();
  // No height: the list or the link's section is not shown.
  if (!list || !link?.height) return;
  const box = list.getBoundingClientRect();
  if (link.top < box.top) list.scrollTop -= box.top - link.top;
  else if (link.bottom > box.bottom) list.scrollTop += link.bottom - box.bottom;
}

/**
 * Inline script placed right after the sidebar's list: applies the stored choices and brings the current
 * link into view while the page is parsed, before the first paint, as the theme script does for the
 * theme. React then starts from its defaults and arrives at the same state in its first layout effect.
 */
export const navSectionsScript = `(function(){try{var c=JSON.parse(localStorage.getItem('${NAV_SECTIONS_STORAGE_KEY}')||'{}');document.querySelectorAll('[data-nav-section]').forEach(function(b){var o=c[b.getAttribute('data-nav-section')];if(typeof o!=='boolean')return;b.setAttribute('aria-expanded',String(o));var l=document.getElementById(b.getAttribute('aria-controls'));if(l)l.hidden=!o;});}catch(e){}try{var n=document.querySelector('[data-nav-list]'),k=n&&n.querySelector('[aria-current="page"]');if(k){var a=k.getBoundingClientRect(),b=n.getBoundingClientRect();if(a.height&&a.bottom>b.bottom)n.scrollTop+=a.bottom-b.bottom;}}catch(e){}})();`;

/**
 * The section that opens when no link is the current page (a record's page under a list whose link is
 * matched exactly): the one holding the link whose address is the longest start of the path, whole
 * segments only; the first section when none is. This never marks a link as current.
 */
export function sectionForPath(
  pathname: string,
  sections: readonly { id: string; items: readonly { href: string }[] }[],
): string | undefined {
  let best = sections[0]?.id;
  let longest = 0;
  for (const section of sections) {
    for (const { href } of section.items) {
      const within =
        pathname === href || pathname.startsWith(href.endsWith('/') ? href : `${href}/`);
      if (!within || href.length <= longest) continue;
      best = section.id;
      longest = href.length;
    }
  }
  return best;
}

const neverChanges = () => () => {};

/**
 * True on the server and while React takes over its page, false once it has and on a page React draws
 * itself. The inline script belongs to the first two only: React never runs one it draws.
 */
export function useServerDrawn(): boolean {
  return useSyncExternalStore(
    neverChanges,
    () => false,
    () => true,
  );
}

const useBrowserLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

/** Which sidebar sections are open. `ready` once the stored choices have been applied. */
export function useNavSections(sections: { id: string; current: boolean }[]) {
  const [choices, setChoices] = useState<Choices | null>(null);
  useBrowserLayoutEffect(() => setChoices(readChoices()), []);

  const startsOpen = (id: string) =>
    SECTIONS_START_OPEN || sections.some((section) => section.id === id && section.current);
  const isOpen = (id: string) => choices?.[id] ?? startsOpen(id);

  const choose = useCallback((id: string, open: boolean) => {
    setChoices((before) => {
      const next = { ...before, [id]: open };
      try {
        localStorage.setItem(NAV_SECTIONS_STORAGE_KEY, JSON.stringify(next));
      } catch {
        /* storage unavailable: the choice still holds for this page */
      }
      return next;
    });
  }, []);

  return { ready: choices !== null, isOpen, toggle: (id: string) => choose(id, !isOpen(id)) };
}
