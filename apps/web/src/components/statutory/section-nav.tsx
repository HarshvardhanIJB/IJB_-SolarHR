'use client';

import { cn } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useStatutoryAccess } from './hooks';

/** Links between the sections of compliance: the calendar, the registers and the settings. */
export function ComplianceNav() {
  const t = useTranslations('statutory.nav');
  const pathname = usePathname();
  const access = useStatutoryAccess();
  const items = [
    { id: 'calendar', href: '/staff/compliance', show: access.calendar },
    { id: 'registers', href: '/staff/compliance/registers', show: access.registers },
    { id: 'muster', href: '/staff/compliance/muster', show: access.muster },
    { id: 'settings', href: '/staff/compliance/settings', show: access.calendar },
  ].filter((i) => i.show);
  if (items.length < 2) return null;
  const other = items.filter((i) => i.id !== 'calendar').some((i) => pathname.startsWith(i.href));
  return (
    <nav
      aria-label={t('label')}
      className="scrollbar-none -mx-1 mb-6 flex gap-1 overflow-x-auto px-1"
    >
      {items.map((item) => {
        const active = item.id === 'calendar' ? !other : pathname.startsWith(item.href);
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
            {t(item.id as 'calendar')}
          </Link>
        );
      })}
    </nav>
  );
}
