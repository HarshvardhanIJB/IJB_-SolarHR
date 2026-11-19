'use client';

import { cn } from '@solarhr/ui';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';

const items = [
  { id: 'positions', href: '/staff/organisation', exact: false },
  { id: 'chart', href: '/staff/organisation/chart', exact: false },
  { id: 'headcount', href: '/staff/organisation/headcount', exact: false },
  { id: 'departments', href: '/staff/organisation/departments', exact: true },
  { id: 'changes', href: '/staff/organisation/changes', exact: true },
  { id: 'import', href: '/staff/organisation/import', exact: false },
  { id: 'grades', href: '/staff/settings/grades', exact: true },
  { id: 'designations', href: '/staff/settings/designations', exact: true },
  { id: 'costCentres', href: '/staff/settings/cost-centres', exact: true },
] as const;

/** Links between the organisation screens (one row, scrolls on phones). */
export function OrgSectionNav() {
  const t = useTranslations('org.nav');
  const pathname = usePathname();
  const active = (item: (typeof items)[number]) => {
    if (item.id === 'positions') {
      return pathname === item.href || pathname.startsWith('/staff/organisation/positions');
    }
    return item.exact ? pathname === item.href : pathname.startsWith(item.href);
  };
  return (
    <nav
      aria-label={t('section')}
      className="scrollbar-none -mx-1 mb-6 flex gap-1 overflow-x-auto px-1"
    >
      {items.map((item) => (
        <Link
          key={item.id}
          href={item.href}
          aria-current={active(item) ? 'page' : undefined}
          className={cn(
            'inline-flex h-8 shrink-0 items-center rounded-control px-3 text-callout outline-none focus-visible:ring-3 focus-visible:ring-accent-soft',
            active(item) ? 'bg-accent-soft text-accent-ink' : 'text-text-2 hover:bg-hover',
          )}
        >
          {t(item.id)}
        </Link>
      ))}
    </nav>
  );
}
