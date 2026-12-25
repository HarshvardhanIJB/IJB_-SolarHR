'use client';

import { Badge } from '@solarhr/ui';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';

/*
 * A long list of things to set as one tab stop, keyed as the shared table's rows are: arrows (or j
 * and k, Home, End) move between rows; Enter or Right opens a row and goes into its controls; Escape
 * closes it and comes back to the row. A closed row puts nothing else in the tab order, so what
 * follows the list is one Tab away however many rows it has.
 */

const CONTROLS = 'input, select, textarea, button, [tabindex="0"]';

/** What a row's own move and remove buttons tell the list, so the focus follows. */
export interface RowMoves {
  moved: (by: -1 | 1) => void;
  removed: () => void;
}

type Wanted = 'into' | 'add' | { row: number; button?: 'up' | 'down' };

export function RowList<T>({
  label,
  items,
  keyOf,
  title,
  incomplete,
  add,
  children,
  testId,
}: {
  /** What the list is of, for someone who cannot see its heading. */
  label: string;
  items: readonly T[];
  keyOf: (item: T, index: number) => string;
  title: (item: T, index: number) => string;
  /** True where the row still holds an empty field that must be filled. */
  incomplete?: (item: T) => boolean;
  /** The button that adds a row; the list takes the focus to what it adds. */
  add: ReactNode;
  children: (item: T, index: number, row: RowMoves) => ReactNode;
  testId?: string;
}) {
  const t = useTranslations('payDocuments.list');
  const id = useId();
  const list = useRef<HTMLOListElement>(null);
  const adder = useRef<HTMLDivElement>(null);
  const [focused, setFocused] = useState(0);
  const [open, setOpen] = useState<number | null>(null);
  // Where the focus goes once the next render has drawn it.
  const wanted = useRef<Wanted | null>(null);
  const at = Math.min(focused, Math.max(0, items.length - 1));
  const names = items.map(title);

  const header = (i: number) =>
    list.current?.querySelectorAll<HTMLButtonElement>('[data-row-header]')[i];
  const inPanel = (selector: string) =>
    list.current?.querySelector<HTMLElement>(`[data-row-panel] ${selector}`);
  const into = () => inPanel(`:is(${CONTROLS}):not([disabled])`)?.focus();

  useEffect(() => {
    const next = wanted.current;
    if (next === null) return;
    wanted.current = null;
    if (next === 'into') into();
    else if (next === 'add') adder.current?.querySelector('button')?.focus();
    else {
      // The button just pressed, so it can be pressed again; at an end of the list, the other one.
      const other = next.button === 'up' ? 'down' : 'up';
      const button =
        next.button &&
        (inPanel(`[data-entry="${next.button}"]:not([disabled])`) ??
          inPanel(`[data-entry="${other}"]:not([disabled])`));
      (button || header(next.row))?.focus();
    }
  });

  /** Opens a row and goes into its controls. */
  const enter = (i: number) => {
    setFocused(i);
    setOpen(i);
    wanted.current = 'into';
  };

  const moves = (i: number): RowMoves => ({
    moved: (by) => {
      setFocused(i + by);
      setOpen(i + by);
      wanted.current = { row: i + by, button: by < 0 ? 'up' : 'down' };
    },
    removed: () => {
      const next = Math.max(0, i - 1);
      setOpen(null);
      setFocused(next);
      wanted.current = items.length === 1 ? 'add' : { row: next };
    },
  });

  const onHeaderKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const move = (to: number) => header(Math.max(0, Math.min(items.length - 1, to)))?.focus();
    const keys: Record<string, () => void> = {
      ArrowDown: () => move(i + 1),
      j: () => move(i + 1),
      ArrowUp: () => move(i - 1),
      k: () => move(i - 1),
      Home: () => move(0),
      End: () => move(items.length - 1),
      ArrowRight: () => (open === i ? into() : enter(i)),
      ArrowLeft: () => setOpen(null),
    };
    const act = keys[e.key];
    if (!act) return;
    e.preventDefault();
    act();
  };

  return (
    <>
      {items.length > 0 && (
        <p id={`${id}-hint`} className="text-callout text-text-2">
          {t('hint')}
        </p>
      )}
      <ol ref={list} aria-label={label} className="flex flex-col gap-2" data-testid={testId}>
        {items.map((item, i) => {
          const expanded = open === i;
          const panel = `${id}-${i}`;
          const name = names[i]!;
          // Rows that share a name are told apart by where they stand.
          const shown =
            names.indexOf(name) === names.lastIndexOf(name)
              ? name
              : t('rowOf', { name, n: i + 1, total: items.length });
          return (
            <li
              key={keyOf(item, i)}
              className="rounded-card border border-border"
              data-testid="row"
              onKeyDown={(e) => {
                // A list or a tip open inside a control takes Escape first.
                if (e.key !== 'Escape' || !expanded || e.defaultPrevented) return;
                e.preventDefault();
                e.stopPropagation();
                setOpen(null);
                wanted.current = { row: i };
              }}
            >
              <button
                type="button"
                data-row-header
                tabIndex={i === at ? 0 : -1}
                aria-current={i === at ? 'true' : undefined}
                aria-describedby={`${id}-hint`}
                aria-expanded={expanded}
                {...(expanded ? { 'aria-controls': panel } : {})}
                onFocus={() => setFocused(i)}
                onClick={(e) => {
                  if (expanded) setOpen(null);
                  // Opened by Enter or Space (no pointer): go into it.
                  else if (e.detail === 0) enter(i);
                  else setOpen(i);
                }}
                onKeyDown={(e) => onHeaderKey(e, i)}
                className="flex w-full items-center gap-2 rounded-card p-3 text-left text-body outline-none focus-visible:ring-3 focus-visible:ring-accent-soft"
              >
                {expanded ? (
                  <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-text-2" />
                ) : (
                  <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-text-2" />
                )}
                <span className="min-w-0 flex-1 truncate">{shown}</span>
                {!expanded && incomplete?.(item) && <Badge tone="warning">{t('incomplete')}</Badge>}
              </button>
              {expanded && (
                <div id={panel} data-row-panel className="border-t border-border p-3">
                  {children(item, i, moves(i))}
                </div>
              )}
            </li>
          );
        })}
      </ol>
      {/*
        The row added is opened and gets the focus: it is what the person is about to fill in. On the
        click as it bubbles, so the row and the focus are asked for in one render: React draws between
        the capture and the bubble of a real click, and there would be no row yet to focus.
      */}
      <div ref={adder} className="contents" data-row-add onClick={() => enter(items.length)}>
        {add}
      </div>
    </>
  );
}
