import { ChevronLeft } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';

/** The way back at the top of a career or candidate page: quiet, and a full 44 px target. */
export function BackLink({
  href,
  children,
  testId,
}: {
  href: string;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <Link
      href={href}
      data-testid={testId}
      className="-ml-1 inline-flex min-h-[44px] max-w-full items-center gap-1 self-start rounded-control px-1 text-body text-text-2 hover:text-text hover:underline"
    >
      <ChevronLeft aria-hidden="true" className="size-[20px] shrink-0" />
      <span className="min-w-0 truncate">{children}</span>
    </Link>
  );
}
