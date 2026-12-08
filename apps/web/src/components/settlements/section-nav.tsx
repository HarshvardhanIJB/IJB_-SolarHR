'use client';

import { cn } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useSettlementAccess } from './hooks';

/** Links between settlements, the bonus run and gratuity (one row, scrolls on phones). */
export function SettlementsSectionNav() {
  const t = useTranslations('settlements.nav');
  const pathname = usePathname();
  const access = useSettlementAccess();
  const items = [
    { id: 'settlements', href: '/staff/payroll/settlements', show: access.read },
    { id: 'bonus', href: '/staff/payroll/bonus', show: access.bonusRead },
    { id: 'gratuity', href: '/staff/payroll/gratuity', show: access.gratuityRead },
  ].filter((i) => i.show);
  if (items.length < 2) return null;
  return (
    <nav
      aria-label={t('label')}
      className="scrollbar-none -mx-1 mb-6 flex gap-1 overflow-x-auto px-1"
    >
      {items.map((item) => {
        const active = pathname.startsWith(item.href);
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
            {t(item.id as 'settlements')}
          </Link>
        );
      })}
    </nav>
  );
}
