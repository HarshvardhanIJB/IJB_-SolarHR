'use client';

import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { SectionTabs } from '../org/section-tabs';

const items = [
  { id: 'directory', href: '/staff/people', exact: true },
  { id: 'import', href: '/staff/people/import', exact: false },
] as const;

/** Links between the people screens, one tab row. `inHeader` when it sits in the page header's `tabs` slot. */
export function PeopleSectionNav({ inHeader = false }: { inHeader?: boolean }) {
  const t = useTranslations('people.nav');
  const pathname = usePathname();
  return (
    <SectionTabs
      label={t('section')}
      inHeader={inHeader}
      items={items.map((item) => ({
        id: item.id,
        href: item.href,
        label: t(item.id),
        active: item.exact
          ? pathname === item.href ||
            (pathname.startsWith('/staff/people/') && !pathname.startsWith('/staff/people/import'))
          : pathname.startsWith(item.href),
      }))}
    />
  );
}
