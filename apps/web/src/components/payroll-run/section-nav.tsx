'use client';

import { cn } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useOutputsAccess } from '../payroll-outputs/hooks';
import { useRunAccess } from './hooks';

/** Links between the sections of payroll: pay runs, pay groups and settings (one row, scrolls on phones). */
export function PayrollSectionNav() {
  const t = useTranslations('payrollRun.nav');
  const pathname = usePathname();
  const access = useRunAccess();
  const to = useTranslations('payrollOutputs.nav');
  const outputs = useOutputsAccess();
  const items = [
    { id: 'runs', href: '/staff/payroll', exact: false, show: access.read },
    { id: 'groups', href: '/staff/payroll/groups', exact: false, show: access.groupRead },
    {
      id: 'settings',
      href: '/staff/payroll/settings',
      exact: false,
      show: access.adjustmentRead || access.groupRead,
    },
    { id: 'reports', href: '/staff/payroll/reports', exact: false, show: outputs.cost },
  ].filter((item) => item.show);
  if (items.length < 2) return null;
  const other = items.filter((i) => i.id !== 'runs').some((i) => pathname.startsWith(i.href));
  return (
    <nav
      aria-label={t('label')}
      className="scrollbar-none -mx-1 mb-6 flex gap-1 overflow-x-auto px-1"
    >
      {items.map((item) => {
        const active = item.id === 'runs' ? !other : pathname.startsWith(item.href);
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
            {item.id === 'reports' ? to('reports') : t(item.id as 'runs')}
          </Link>
        );
      })}
    </nav>
  );
}
