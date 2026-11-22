'use client';

import { Tabs } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { usePathname, useRouter } from 'next/navigation';
import { useRunAccess } from './hooks';

/** The sections of payroll: pay runs, pay groups and settings. Only what the person may open is listed. */
export function PayrollSectionNav() {
  const t = useTranslations('payrollRun.nav');
  const pathname = usePathname();
  const router = useRouter();
  const access = useRunAccess();
  const items = [
    { value: '/staff/payroll', label: t('runs'), show: access.read },
    { value: '/staff/payroll/groups', label: t('groups'), show: access.groupRead },
    { value: '/staff/payroll/settings', label: t('settings'), show: access.adjustmentRead || access.groupRead },
  ].filter((i) => i.show);
  const current =
    items
      .filter((i) => i.value !== '/staff/payroll' && pathname.startsWith(i.value))
      .map((i) => i.value)[0] ?? '/staff/payroll';
  if (items.length < 2) return null;
  return (
    <Tabs
      aria-label={t('label')}
      items={items.map(({ value, label }) => ({ value, label }))}
      value={current}
      onValueChange={(value) => router.push(value)}
      className="mb-6"
    >
      {null}
    </Tabs>
  );
}
