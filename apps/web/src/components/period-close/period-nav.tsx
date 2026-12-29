'use client';

import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { SectionTabs } from '../section-tabs';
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
    <SectionTabs
      variant="segmented"
      label={t('label')}
      items={items.map((item) => ({
        id: item.id,
        href: item.href,
        label: t(item.id as 'line'),
        active: item.exact ? pathname === item.href : pathname.startsWith(item.href),
      }))}
    />
  );
}
