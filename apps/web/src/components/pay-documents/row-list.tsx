'use client';

import { ChevronDown, ChevronRight } from 'lucide-react';
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';

/*
 * A long list of things to set as one tab stop, keyed as the shared table's rows are: arrows (or j
 * and k, Home, End) move between rows; Enter or Right opens a row and goes into its controls; Escape
 * closes it and comes back to the row. A closed row puts nothing else in the tab order, so what
 * follows the list is one Tab away however many rows it has.
 */

const CONTROLS = 'input, select, textarea, button, [tabindex="0"]';

export function RowList<T>({
  items,
  keyOf,
  title,
  children,
  testId,
}: {
  items: readonly T[];
  keyOf: (item: T, index: number) => string;
  title: (item: T, index: number) => string;
  /** The row's controls; `goTo` closes it and puts the focus on a row, after a move or removal. */
  children: (item: T, index: number, goTo: (index: number) => void) => ReactNode;
  testId?: string;
}) {
  const id = useId();
  const list = useRef<HTMLOListElement>(null);
  const [focused, setFocused] = useState(0);
  const [open, setOpen] = useState<string | null>(null);
  // Where the focus goes once the next render has drawn it.
  const wanted = useRef<'into' | number | null>(null);
  const count = useRef(items.length);
  const at = Math.min(focused, Math.max(0, items.length - 1));

  const header = (i: number) =>
    list.current?.querySelectorAll<HTMLButtonElement>('[data-row-header]')[i];
  const into = () =>
    list.current
      ?.querySelector<HTMLElement>(`[data-row-panel] :is(${CONTROLS}):not([disabled])`)
      ?.focus();

  // A row just added is opened: it is what the person is about to fill in.
  useEffect(() => {
    if (items.length > count.current) setOpen(keyOf(items.at(-1)!, items.length - 1));
    count.current = items.length;
  }, [items, keyOf]);

  useEffect(() => {
    const next = wanted.current;
    wanted.current = null;
    if (next === 'into') into();
    else if (next !== null) header(next)?.focus();
  });

  const goTo = (index: number) => {
    const next = Math.max(0, index);
    setOpen(null);
    setFocused(next);
    wanted.current = next;
  };

  const onHeaderKey = (e: KeyboardEvent<HTMLButtonElement>, i: number, key: string) => {
    const move = (to: number) => header(Math.max(0, Math.min(items.length - 1, to)))?.focus();
    const keys: Record<string, () => void> = {
      ArrowDown: () => move(i + 1),
      j: () => move(i + 1),
      ArrowUp: () => move(i - 1),
      k: () => move(i - 1),
      Home: () => move(0),
      End: () => move(items.length - 1),
      ArrowRight: () => {
        if (open === key) into();
        else {
          wanted.current = 'into';
          setOpen(key);
        }
      },
      ArrowLeft: () => setOpen(null),
    };
    const act = keys[e.key];
    if (!act) return;
    e.preventDefault();
    act();
  };

  return (
    <ol ref={list} className="flex flex-col gap-2" data-testid={testId}>
      {items.map((item, i) => {
        const key = keyOf(item, i);
        const expanded = open === key;
        const panel = `${id}-${i}`;
        return (
          <li
            key={key}
            className="rounded-card border border-border"
            data-testid="row"
            onKeyDown={(e) => {
              // A list open inside a control takes Escape first.
              if (e.key !== 'Escape' || !expanded || e.defaultPrevented) return;
              e.preventDefault();
              e.stopPropagation();
              setOpen(null);
              wanted.current = i;
            }}
          >
            <button
              type="button"
              data-row-header
              tabIndex={i === at ? 0 : -1}
              aria-expanded={expanded}
              {...(expanded ? { 'aria-controls': panel } : {})}
              onFocus={() => setFocused(i)}
              onClick={(e) => {
                setOpen(expanded ? null : key);
                // Opened by Enter or Space (no pointer): go into it.
                if (!expanded && e.detail === 0) wanted.current = 'into';
              }}
              onKeyDown={(e) => onHeaderKey(e, i, key)}
              className="flex w-full items-center gap-2 rounded-card p-3 text-left text-body outline-none focus-visible:ring-3 focus-visible:ring-accent-soft"
            >
              {expanded ? (
                <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-text-2" />
              ) : (
                <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-text-2" />
              )}
              <span className="min-w-0 flex-1 truncate">{title(item, i)}</span>
            </button>
            {expanded && (
              <div id={panel} data-row-panel className="border-t border-border p-3">
                {children(item, i, goTo)}
              </div>
            )}
          </li>
        );
      })}
    </ol>
  );
}
