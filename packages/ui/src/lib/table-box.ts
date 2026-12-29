import { useCallback, useState, type FocusEvent } from 'react';

/** What a table's scrolling box needs from the keyboard, and the height left for a box that fills the window. Not exported. */

/** Brings a focused control out from under the pinned columns, which cover what scrolls below them. */
export function clearPinnedColumns(e: FocusEvent<HTMLElement>) {
  const box = e.currentTarget;
  const row = e.target.closest('tr');
  // A row itself starts under the pinned cells and needs no move; focus in a dialog opened from a cell
  // also arrives here, from outside the box.
  if (!row || row === e.target || !box.contains(e.target)) return;
  let edge: Element | null = null;
  for (const cell of row.children) {
    if (getComputedStyle(cell).position !== 'sticky') break;
    if (cell.contains(e.target)) return;
    edge = cell;
  }
  if (!edge) return;
  const hidden = edge.getBoundingClientRect().right + 8 - e.target.getBoundingClientRect().left;
  if (hidden > 0) box.scrollLeft -= hidden;
}

/** Whether a box has something to scroll, either way. One pixel is rounding, not content. */
export function overflows(
  box: Pick<Element, 'scrollWidth' | 'clientWidth' | 'scrollHeight' | 'clientHeight'>,
): boolean {
  return box.scrollWidth - box.clientWidth > 1 || box.scrollHeight - box.clientHeight > 1;
}

/** Watches a scrolling box and its content. `scrolls` is false until the first measure. */
export function useOverflows() {
  const [scrolls, setScrolls] = useState(false);
  const ref = useCallback((box: HTMLElement | null) => {
    if (!box) return;
    const measure = () => setScrolls(overflows(box));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    for (const child of box.children) observer.observe(child);
    return () => observer.disconnect();
  }, []);
  return { ref, scrolls };
}

/**
 * Measures where a box starts on the page and gives the height left to the bottom of the window, less
 * `gap` and never under `floor`: `DataTable`'s `maxHeight="fill"` and `Page`'s `fill`. Layout offsets,
 * not the box on screen: the page's own scroll and a page transition's movement do not count. What
 * stands above the box can change its height at any time (a banner, a line that wraps), and that changes
 * the height of something the box is in, so those are watched, with the window. `guess` is the start
 * used before it is measured (the server's page).
 */
export function useFillHeight(
  enabled: boolean,
  { gap, floor, guess }: { gap: number; floor: number; guess: number },
) {
  const [top, setTop] = useState<number | null>(null);
  const ref = useCallback(
    (box: HTMLDivElement | null) => {
      if (!box || !enabled) return;
      const measure = () => {
        // Not shown (the phone's list is): there is nothing to measure.
        if (!box.offsetParent) return;
        let start = box.offsetTop;
        for (
          let el: Element | null = box.offsetParent;
          el instanceof HTMLElement;
          el = el.offsetParent
        )
          start += el.offsetTop + el.clientTop;
        setTop(start);
      };
      measure();
      const observer = new ResizeObserver(measure);
      for (let el = box.parentElement; el; el = el.parentElement) observer.observe(el);
      window.addEventListener('resize', measure);
      return () => {
        observer.disconnect();
        window.removeEventListener('resize', measure);
      };
    },
    [enabled],
  );
  return { ref, height: `max(${floor}px, calc(100dvh - ${(top ?? guess) + gap}px))` };
}
