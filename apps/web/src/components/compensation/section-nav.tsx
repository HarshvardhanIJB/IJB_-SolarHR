'use client';

import { cn } from '@solarhr/ui';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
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

/** Links between the compensation screens (one row, scrolls on phones). */
export function CompensationSectionNav() {
  const t = useTranslations('compensation.nav');
  const pathname = usePathname();
  const { can } = useCan();
  return (
    <nav
      aria-label={t('section')}
      className="scrollbar-none -mx-1 mb-6 flex gap-1 overflow-x-auto px-1"
    >
      {items
        .filter((item) => can(item.permission))
        .map((item) => {
          const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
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
              {t(item.id)}
            </Link>
          );
        })}
    </nav>
  );
}
