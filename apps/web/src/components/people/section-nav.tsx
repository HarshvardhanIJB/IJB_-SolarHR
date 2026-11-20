'use client';

import { cn } from '@solarhr/ui';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';

const items = [
  { id: 'directory', href: '/staff/people', exact: true },
  { id: 'import', href: '/staff/people/import', exact: false },
] as const;

/** Links between the people screens (one row, scrolls on phones). */
export function PeopleSectionNav() {
  const t = useTranslations('people.nav');
  const pathname = usePathname();
  return (
    <nav
      aria-label={t('section')}
      className="scrollbar-none -mx-1 mb-6 flex gap-1 overflow-x-auto px-1"
    >
      {items.map((item) => {
        const active = item.exact
          ? pathname === item.href ||
            (pathname.startsWith('/staff/people/') && !pathname.startsWith('/staff/people/import'))
          : pathname.startsWith(item.href);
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
            {t(item.id)}
          </Link>
        );
      })}
    </nav>
  );
}
