'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';

/**
 * The name in a table row or on a card as a real link, so Cmd/Ctrl-click, middle click and "open in
 * new tab" work. The click stays off the row, which would open the record a second time. With
 * `onPlainClick` an ordinary click does that instead (open the inspector) and the rest stay native.
 */
export function RowLink({
  href,
  onPlainClick,
  className,
  children,
}: {
  href: string;
  onPlainClick?: () => void;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Link
      href={href}
      // A list holds many of these: fetching every record in advance would load the server for nothing.
      prefetch={false}
      className={`rounded-control hover:underline ${className ?? ''}`}
      onClick={(event) => {
        event.stopPropagation();
        if (!onPlainClick || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
          return;
        event.preventDefault();
        onPlainClick();
      }}
    >
      {children}
    </Link>
  );
}
