'use client';

import { cn } from '@solarhr/ui';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useCloseAccess } from './hooks';

/** The three views of one period: the line, the checks and close, the payable days. */
export function PeriodNav({ periodId }: { periodId: string }) {
  const t = useTranslations('periodClose.periodNav');
  const pathname = usePathname();
  const access = useCloseAccess();
  const base = `/staff/attendance/periods/${periodId}`;
  const items = [
    { id: 'line', href: base, exact: true, show: access.verifyLine },
    { id: 'close', href: `${base}/close`, exact: false, show: access.periods },
    { id: 'register', href: `${base}/register`, exact: false, show: access.snapshot },
  ].filter((item) => item.show);
  return (
    <nav
      aria-label={t('label')}
      className="scrollbar-none -mx-1 mb-6 flex gap-1 overflow-x-auto px-1"
    >
      {items.map((item) => {
        const active = item.exact ? pathname === item.href : pathname.startsWith(item.href);
        return (
          <Link
            key={item.id}
            href={item.href}
            aria-current={active ? 'page' : undefined}
            className={cn(
              'inline-flex h-8 shrink-0 items-center rounded-control px-3 text-callout outline-none focus-visible:ring-3 focus-visible:ring-accent-soft',
              active ? 'bg-accent-soft text-accent-ink' : 'text-text-2 hover:bg-hover',
            )}
          >
            {t(item.id as 'line')}
          </Link>
        );
      })}
    </nav>
  );
}
