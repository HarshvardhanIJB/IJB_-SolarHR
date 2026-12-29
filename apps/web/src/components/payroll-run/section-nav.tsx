'use client';

import { useTranslations } from 'next-intl';
import { usePathname } from 'next/navigation';
import { SectionTabs } from '../org/section-tabs';
import { useOutputsAccess } from '../payroll-outputs/hooks';
import { useRunAccess } from './hooks';

/**
 * The sections of payroll as one tab row of links: pay runs, pay groups, settings and cost reports.
 * `inHeader` when it is the page header's own tab row, which brings the line and the space.
 */
export function PayrollSectionNav({ inHeader = false }: { inHeader?: boolean }) {
  const t = useTranslations('payrollRun.nav');
  const pathname = usePathname();
  const access = useRunAccess();
  const to = useTranslations('payrollOutputs.nav');
  const outputs = useOutputsAccess();
  const items = [
    { id: 'runs', href: '/staff/payroll', show: access.read },
    { id: 'groups', href: '/staff/payroll/groups', show: access.groupRead },
    {
      id: 'settings',
      href: '/staff/payroll/settings',
      show: access.adjustmentRead || access.groupRead,
    },
    { id: 'reports', href: '/staff/payroll/reports', show: outputs.cost },
  ].filter((item) => item.show);
  // The header keeps the row's height while it is not known yet what the person may open.
  if (inHeader && !access.ready) return <div aria-hidden="true" className="h-[40px]" />;
  if (items.length < 2) return null;
  const other = items.some((i) => i.id !== 'runs' && pathname.startsWith(i.href));
  return (
    <SectionTabs
      label={t('label')}
      inHeader={inHeader}
      items={items.map((item) => ({
        id: item.id,
        href: item.href,
        label: item.id === 'reports' ? to('reports') : t(item.id as 'runs'),
        active: item.id === 'runs' ? !other : pathname.startsWith(item.href),
      }))}
    />
  );
}
