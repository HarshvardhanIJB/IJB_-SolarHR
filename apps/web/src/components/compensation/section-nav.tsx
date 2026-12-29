'use client';

import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { SectionTabs } from '../org/section-tabs';
import { SECTION_PATHS, useCan } from './hooks';

const items = [
  { id: 'structures', href: SECTION_PATHS.structures, permission: 'compensation.structure.read' },
  { id: 'components', href: SECTION_PATHS.components, permission: 'compensation.component.read' },
  { id: 'policy', href: SECTION_PATHS.policy, permission: 'compensation.policy.read' },
  { id: 'assignments', href: SECTION_PATHS.assignments, permission: 'compensation.pay.read' },
  { id: 'revisions', href: SECTION_PATHS.revisions, permission: 'compensation.revision.read' },
  { id: 'increments', href: SECTION_PATHS.increments, permission: 'compensation.increment.read' },
  { id: 'exceptions', href: SECTION_PATHS.exceptions, permission: 'compensation.exception.read' },
] as const;

/**
 * The compensation screens as one tab row of links. `inHeader` when it is the page header's own tab
 * row, which brings the line and the space.
 */
export function CompensationSectionNav({ inHeader = false }: { inHeader?: boolean }) {
  const t = useTranslations('compensation.nav');
  const pathname = usePathname();
  const { can } = useCan();
  return (
    <SectionTabs
      label={t('section')}
      inHeader={inHeader}
      items={items
        .filter((item) => can(item.permission))
        .map((item) => ({
          id: item.id,
          href: item.href,
          label: t(item.id),
          active: pathname === item.href || pathname.startsWith(`${item.href}/`),
        }))}
    />
  );
}
