'use client';

import { ChevronLeft } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import { cn } from '../lib/cn';
import { useFillHeight } from '../lib/table-box';
import { PageTransition } from '../motion/primitives';
import { useShellOptional } from '../shell/shell-context';
import { useBodyRegister } from '../shell/use-body-register';

/** Marks the end of the page header; the shell holds first paint until it is parsed. */
export const HEADER_END_ID = 'sh-header-end';

export interface PageProps {
  children: ReactNode;
  /** `content` = 1200 max, `reading` = 680, `full` = edge to edge (board, canvas). */
  width?: 'content' | 'reading' | 'full';
  /**
   * Overrides the shell's register for this page: a `me` page inside the staff shell can be
   * `personal` (larger type, 44 px targets). Leave it out to follow the shell. What the
   * page opens in a portal (dialogs, sheets, menus) follows it too.
   */
  register?: 'operational' | 'personal' | undefined;
  /**
   * From 768 px: a column exactly as tall as the window left under what stands above the page, and
   * never less than 560 px, for a canvas that takes the rest. Phones keep the page's own height.
   */
  fill?: boolean | undefined;
  className?: string | undefined;
}

/** `guess`: under the top bar alone. */
const PAGE_FILL = { gap: 0, floor: 560, guess: 56 };

/**
 * The page's outer frame (width, gutters, fill) with no motion. A loading skeleton uses this: it
 * appears and leaves as a plain swap, so one navigation plays one entrance, the real page's.
 */
export function PageFrame({
  children,
  width = 'content',
  register,
  fill = false,
  className,
}: PageProps) {
  useBodyRegister(register, 'page');
  const left = useFillHeight(fill, PAGE_FILL);
  return (
    <div
      ref={left.ref}
      data-register={register}
      style={fill ? ({ '--page-fill': left.height } as CSSProperties) : undefined}
      className={cn(
        'mx-auto w-full px-[16px] pb-16 pt-[16px] md:px-[24px] md:pt-[20px]',
        width === 'content' && 'max-w-(--container-content)',
        width === 'reading' && 'max-w-(--container-reading)',
        width === 'full' && 'max-w-none',
        fill && 'flex flex-col md:h-(--page-fill)',
        className,
      )}
    >
      {children}
    </div>
  );
}

/** Every page's outer frame: width, gutters, and the page-change transition. */
export function Page(props: PageProps) {
  return (
    <PageTransition>
      <PageFrame {...props} />
    </PageTransition>
  );
}

export interface PageHeaderProps {
  title: string;
  /** Under the title: one short line where possible. A longer one wraps and is never cut. */
  subtitle?: ReactNode;
  /** One primary action and any secondary ones. */
  actions?: ReactNode;
  /** Back link (record pages). */
  back?: { href: string; label: string };
  /** Leading visual (avatar, icon). */
  leading?: ReactNode;
  /** Pills or meta under the subtitle. */
  meta?: ReactNode;
  /** `large` follows the register: Title 1 in the operational band, Display on a personal page. */
  size?: 'large' | 'medium';
  /** The page's single tab row, under the band. */
  tabs?: ReactNode;
  className?: string | undefined;
}

/**
 * One compact band: title and subtitle on the left, actions on the right, at most one tab row beneath.
 * It is 56 px while the subtitle is one short line. The title hands over to the top bar when it scrolls away.
 */
export function PageHeader({
  title,
  subtitle,
  actions,
  back,
  leading,
  meta,
  size = 'large',
  tabs,
  className,
}: PageHeaderProps) {
  const shell = useShellOptional();
  const sentinel = useRef<HTMLDivElement>(null);
  const setCompactTitle = shell?.setCompactTitle;
  const setTitleCollapsed = shell?.setTitleCollapsed;

  useEffect(() => {
    setCompactTitle?.(title);
    const el = sentinel.current;
    if (!el || !setTitleCollapsed) return;
    const io = new IntersectionObserver(
      ([entry]) => setTitleCollapsed(!(entry?.isIntersecting ?? true)),
      { rootMargin: '-56px 0px 0px 0px' },
    );
    io.observe(el);
    return () => {
      io.disconnect();
      setTitleCollapsed(false);
      setCompactTitle?.(null);
    };
  }, [title, setCompactTitle, setTitleCollapsed]);

  return (
    <header data-sh-page-header className={cn('mb-(--sh-header-gap)', className)}>
      {back && (
        <Link
          href={back.href}
          // A full 44 px target in the personal register, drawn no further from the title than before.
          className="-ml-1 mb-[2px] inline-flex max-w-full items-center gap-0.5 rounded-control px-1 text-callout text-text-2 hover:text-text hover:underline [[data-register=personal]_&]:-mb-[8px] [[data-register=personal]_&]:-mt-[12px] [[data-register=personal]_&]:min-h-[44px]"
        >
          <ChevronLeft aria-hidden="true" className="size-[16px] shrink-0" />
          <span className="truncate">{back.label}</span>
        </Link>
      )}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 items-center gap-3">
          {leading}
          <div className="min-w-0">
            <h1
              title={title}
              className={cn('sh-title-clamp', size === 'large' ? 'sh-page-title' : 'text-title-1')}
            >
              {title}
            </h1>
            {subtitle && (
              <p className="max-w-(--container-reading) text-pretty text-callout text-text-2 [overflow-wrap:anywhere]">
                {subtitle}
              </p>
            )}
            {meta && <div className="mt-1 flex flex-wrap items-center gap-2">{meta}</div>}
          </div>
        </div>
        {actions && (
          <div className="flex shrink-0 flex-wrap items-center gap-2 sm:max-w-[65%] sm:justify-end">
            {actions}
          </div>
        )}
      </div>
      {/* A section nav can render nothing (one permitted link, access still loading): the row and its
          hairline are drawn only around a link, button or tab. `:has()`: Chrome 105, Safari 15.4,
          Firefox 121; an older browser keeps the row. */}
      {tabs && (
        <div
          data-sh-page-tabs
          className="mt-2 border-b border-border [&:not(:has(a,button,[role=tab]))]:hidden"
        >
          {tabs}
        </div>
      )}
      <div ref={sentinel} id={HEADER_END_ID} aria-hidden="true" className="h-px" />
    </header>
  );
}
