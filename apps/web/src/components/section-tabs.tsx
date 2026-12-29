'use client';

import { cn } from '@solarhr/ui';
import { ChevronDown } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';

export interface SectionTab {
  id: string;
  href: string;
  label: string;
  active: boolean;
}

/**
 * The links of a section as one tab row, in the look of the shared tabs. It scrolls sideways by itself
 * on a narrow screen and brings the current link into view. `inHeader` when it is the page header's own
 * tab row, which brings the line and the space. `segmented` for a second level under that row: the look
 * of the shared segmented tabs.
 */
export function SectionTabs({
  label,
  items,
  inHeader = false,
  variant = 'underline',
}: {
  label: string;
  items: readonly SectionTab[];
  inHeader?: boolean;
  variant?: 'underline' | 'segmented';
}) {
  const ref = useRef<HTMLElement>(null);
  const segmented = variant === 'segmented';
  const current = items.find((item) => item.active)?.id;
  useEffect(() => {
    const nav = ref.current;
    const link = nav?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!nav || !link) return;
    // Only the row itself scrolls: `scrollIntoView` could move the page too.
    const start = link.offsetLeft;
    const end = start + link.offsetWidth;
    if (start < nav.scrollLeft || end > nav.scrollLeft + nav.clientWidth)
      nav.scrollLeft = start - (nav.clientWidth - link.offsetWidth) / 2;
  }, [current]);
  return (
    <nav
      ref={ref}
      aria-label={label}
      className={cn(
        'scrollbar-none relative flex overflow-x-auto',
        segmented ? 'w-fit max-w-full rounded-card bg-surface-2 p-[2px]' : '-mx-1 gap-1 px-1',
        !inHeader && (segmented ? 'mb-6' : 'mb-6 border-b border-border'),
      )}
    >
      {items.map((item) => (
        <Link
          key={item.id}
          href={item.href}
          aria-current={item.active ? 'page' : undefined}
          className={cn(
            'relative inline-flex shrink-0 items-center whitespace-nowrap rounded-control transition-colors focus-visible:-outline-offset-2',
            segmented
              ? 'h-[calc(var(--sh-control-md)-4px)] border px-3.5 text-callout font-medium'
              : 'h-[40px] px-2.5 text-body',
            item.active ? 'text-text' : 'text-text-2 hover:text-text',
            segmented &&
              (item.active
                ? 'border-border-strong bg-surface dark:bg-surface-3'
                : 'border-transparent'),
            !segmented &&
              item.active &&
              'font-medium after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:bg-signal',
          )}
        >
          {item.label}
        </Link>
      ))}
    </nav>
  );
}

/**
 * The same links as a column at the left of a record that has its own tab row, so the page never shows
 * two rows. Below 1280 px, where a column would squeeze the record, one button above the page header
 * names the current screen and opens the links under it. Place it with `SectionSideLayout`.
 */
export function SectionSideNav({ label, items }: { label: string; items: readonly SectionTab[] }) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  if (items.length === 0) return null;
  const current = items.find((item) => item.active);
  return (
    <nav
      aria-label={label}
      className="px-[16px] pt-[16px] md:px-[24px] md:pt-[20px] xl:sticky xl:top-[56px] xl:w-[224px] xl:shrink-0 xl:self-start xl:pr-0"
    >
      <button
        type="button"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((was) => !was)}
        className="focus-ring flex min-h-[44px] md:min-h-(--sh-control-md) w-full items-center gap-2 rounded-control border border-border-strong bg-surface px-3 text-left text-callout hover:bg-hover sm:w-auto xl:hidden"
      >
        <span className="min-w-0">
          <span className="text-text-2">{current ? `${label}: ` : label}</span>
          {current && <span className="font-medium text-text">{current.label}</span>}
        </span>
        <ChevronDown
          aria-hidden="true"
          className={cn(
            'ml-auto size-[16px] shrink-0 text-text-2 transition-transform',
            open && 'rotate-180',
          )}
        />
      </button>
      <ul
        id={listId}
        className={cn('mt-1 flex-col gap-px xl:mt-0 xl:flex', open ? 'flex' : 'hidden')}
      >
        {items.map((item) => (
          <li key={item.id}>
            <Link
              href={item.href}
              aria-current={item.active ? 'page' : undefined}
              className={cn(
                'focus-ring flex min-h-[44px] md:min-h-(--sh-control-md) items-center gap-2.5 rounded-control px-2.5 text-callout transition-colors xl:min-h-[32px]',
                item.active
                  ? 'bg-selected font-medium text-text'
                  : 'text-text-2 hover:bg-hover hover:text-text',
              )}
            >
              <span className="min-w-0 flex-1">{item.label}</span>
              {item.active && (
                <span aria-hidden="true" className="size-[6px] shrink-0 rounded-full bg-signal" />
              )}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** A record page with its section's links beside it: the `SectionSideNav`, then the `RecordPage`. */
export function SectionSideLayout({ nav, children }: { nav: ReactNode; children: ReactNode }) {
  return (
    <div className="mx-auto w-full max-w-(--container-content) xl:flex">
      {nav}
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}
