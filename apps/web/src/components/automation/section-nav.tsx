'use client';

import { useTranslations } from 'next-intl';
import { usePathname } from 'next/navigation';
import { SectionTabs } from '../section-tabs';

const BASE = '/staff/settings/automation';

/** The one tab row of the automation settings: the rules, and the addresses they may call. */
export function AutomationNav() {
  const t = useTranslations('automation.nav');
  const pathname = usePathname();
  const items = [
    { id: 'rules', href: BASE, label: t('rules') },
    { id: 'addresses', href: `${BASE}/webhooks`, label: t('addresses') },
  ].map((item) => ({ ...item, active: pathname === item.href }));
  return <SectionTabs inHeader label={t('label')} items={items} />;
}
