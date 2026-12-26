'use client';

import { cn } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useOutputsAccess } from './hooks';

/** The settings pages this package adds, one row of links under the payroll navigation. */
export function SettingsLinks() {
  const t = useTranslations('payrollOutputs.settingsNav');
  const pathname = usePathname();
  const access = useOutputsAccess();
  const items = [
    { id: 'general', href: '/staff/payroll/settings', show: true },
    { id: 'documents', href: '/staff/payroll/settings/documents', show: access.documentLayouts },
    { id: 'layouts', href: '/staff/payroll/settings/bank-layouts', show: access.bankRead },
    {
      id: 'ledgers',
      href: '/staff/payroll/settings/ledgers',
      show: access.journal || access.mapping,
    },
  ].filter((i) => i.show);
  if (items.length < 2) return null;
  return (
    <nav
      aria-label={t('label')}
      className="scrollbar-none -mx-1 mb-6 flex gap-1 overflow-x-auto px-1"
    >
      {items.map((item) => {
        const active = pathname === item.href;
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
            {t(item.id as 'general')}
          </Link>
        );
      })}
    </nav>
  );
}
