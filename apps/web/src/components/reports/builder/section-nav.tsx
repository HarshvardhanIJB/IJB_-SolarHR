'use client';

import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { SectionTabs } from '../../section-tabs';

/** The two halves of Reports: lists to read, and the dashboards made from saved ones. */
export function ReportsSectionNav() {
  const t = useTranslations('reports.builder');
  const pathname = usePathname();
  return (
    <SectionTabs
      label={t('section')}
      inHeader
      items={[
        {
          id: 'reports',
          href: '/staff/reports',
          label: t('tabReports'),
          active: pathname === '/staff/reports',
        },
        {
          id: 'boards',
          href: '/staff/reports/boards',
          label: t('boards'),
          active: pathname.startsWith('/staff/reports/boards'),
        },
      ]}
    />
  );
}
