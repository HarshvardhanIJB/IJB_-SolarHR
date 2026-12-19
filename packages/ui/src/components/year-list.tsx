'use client';

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { cn } from '../lib/cn';
import { useUiT } from '../i18n/use-ui-t';

const COLUMNS = 4;

/**
 * The years of a date or month picker, four to a row, scrolled to the chosen one. Keyboard: arrows
 * move a year or a row, PageUp and PageDown twenty, Home and End to the ends, Enter chooses.
 */
export function YearList({
  year,
  from,
  to,
  onPick,
}: {
  year: number;
  from: number;
  to: number;
  onPick: (year: number) => void;
}) {
  const t = useUiT();
  const ref = useRef<HTMLDivElement>(null);
  const [focused, setFocused] = useState(() => Math.min(to, Math.max(from, year)));

  useEffect(() => {
    const list = ref.current;
    const button = list?.querySelector<HTMLButtonElement>(`[data-year="${focused}"]`);
    if (!list || !button) return;
    button.focus({ preventScroll: true });
    // Only the list scrolls, never the page behind it.
    const top = button.offsetTop;
    if (top < list.scrollTop || top + button.offsetHeight > list.scrollTop + list.clientHeight)
      list.scrollTop = top - (list.clientHeight - button.offsetHeight) / 2;
  }, [focused]);

  const onKeyDown = (e: KeyboardEvent) => {
    const map: Record<string, number> = {
      ArrowLeft: focused - 1,
      ArrowRight: focused + 1,
      ArrowUp: focused - COLUMNS,
      ArrowDown: focused + COLUMNS,
      PageUp: focused - 20,
      PageDown: focused + 20,
      Home: from,
      End: to,
    };
    const next = map[e.key];
    if (next === undefined) return;
    e.preventDefault();
    setFocused(Math.min(to, Math.max(from, next)));
  };

  return (
    <div
      ref={ref}
      role="group"
      aria-label={t('years')}
      onKeyDown={onKeyDown}
      className="relative grid max-h-[216px] w-[252px] grid-cols-4 content-start gap-1 overflow-y-auto p-0.5"
    >
      {Array.from({ length: to - from + 1 }, (_, i) => {
        const y = from + i;
        return (
          <button
            key={y}
            type="button"
            data-year={y}
            tabIndex={y === focused ? 0 : -1}
            aria-pressed={y === year}
            onClick={() => onPick(y)}
            className={cn(
              'num grid h-9 place-items-center rounded-control text-body outline-none focus-visible:ring-3 focus-visible:ring-accent-soft',
              y === year
                ? 'bg-accent-fill font-semibold text-on-accent'
                : 'text-text hover:bg-hover',
            )}
          >
            {y}
          </button>
        );
      })}
    </div>
  );
}
