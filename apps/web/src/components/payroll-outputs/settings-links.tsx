'use client';

import { cn } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useOutputsAccess } from './hooks';

/** The parts of the payroll settings, as a view switch under the page header (links, so each has its address). */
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
      className="scrollbar-none mb-4 flex w-fit max-w-full overflow-x-auto rounded-card bg-surface-2 p-[2px]"
    >
      {items.map((item) => {
        const active = pathname === item.href;
        return (
          <Link
            key={item.id}
            href={item.href}
            aria-current={active ? 'page' : undefined}
            className={cn(
              'inline-flex h-[calc(var(--sh-control-md)-4px)] shrink-0 items-center whitespace-nowrap rounded-control border px-3.5 text-callout font-medium transition-colors focus-visible:-outline-offset-2',
              active
                ? 'border-border-strong bg-surface text-text dark:bg-surface-3'
                : 'border-transparent text-text-2 hover:text-text',
            )}
          >
            {t(item.id as 'general')}
          </Link>
        );
      })}
    </nav>
  );
}
