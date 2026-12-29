'use client';

import { ChevronLeft } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, type ReactNode } from 'react';
import { cn } from '../lib/cn';
import { PageTransition } from '../motion/primitives';
import { useShellOptional } from '../shell/shell-context';

/** Marks the end of the page header; the shell holds first paint until it is parsed. */
export const HEADER_END_ID = 'sh-header-end';

export interface PageProps {
  children: ReactNode;
  /** `content` = 1200 max, `reading` = 680, `full` = edge to edge (board, canvas). */
  width?: 'content' | 'reading' | 'full';
  className?: string | undefined;
}

/**
 * The page's outer frame (width and gutters) with no motion. A loading skeleton uses this: it
 * appears and leaves as a plain swap, so one navigation plays one entrance, the real page's.
 */
export function PageFrame({ children, width = 'content', className }: PageProps) {
  return (
    <div
      className={cn(
        'mx-auto w-full px-4 pb-16 pt-6 md:px-8 md:pt-8',
        width === 'content' && 'max-w-(--container-content)',
        width === 'reading' && 'max-w-(--container-reading)',
        width === 'full' && 'max-w-none',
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
  /** One line under the title. */
  subtitle?: ReactNode;
  /** One primary action and any secondary ones. */
  actions?: ReactNode;
  /** Back link (record pages). */
  back?: { href: string; label: string };
  /** Leading visual (avatar, icon). */
  leading?: ReactNode;
  /** Pills or meta under the subtitle. */
  meta?: ReactNode;
  size?: 'large' | 'medium';
  className?: string | undefined;
}

/**
 * Large page title that hands over to the top bar's compact title when it scrolls away.
 */
export function PageHeader({
  title,
  subtitle,
  actions,
  back,
  leading,
  meta,
  size = 'large',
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
    <header data-sh-page-header className={cn('mb-6 md:mb-8', className)}>
      {back && (
        <Link
          href={back.href}
          className="-ml-1 mb-3 inline-flex items-center gap-0.5 rounded-control px-1 text-callout text-accent-ink hover:underline"
        >
          <ChevronLeft aria-hidden="true" className="size-4" />
          {back.label}
        </Link>
      )}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex min-w-0 items-center gap-4">
          {leading}
          <div className="min-w-0">
            <h1 className={cn(size === 'large' ? 'text-title-1 md:text-display' : 'text-title-1')}>
              {title}
            </h1>
            {subtitle && <p className="mt-1 text-body text-text-2">{subtitle}</p>}
            {meta && <div className="mt-2 flex flex-wrap items-center gap-2">{meta}</div>}
          </div>
        </div>
        {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
      </div>
      <div ref={sentinel} id={HEADER_END_ID} aria-hidden="true" className="h-px" />
    </header>
  );
}
