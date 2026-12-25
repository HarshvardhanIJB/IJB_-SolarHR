'use client';

import { cn } from '@solarhr/ui';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useBenefitAccess } from './hooks';

const items = [
  { id: 'policies', href: '/staff/benefits', needs: 'policyRead' },
  { id: 'enrolments', href: '/staff/benefits/enrolments', needs: 'enrolmentRead' },
  { id: 'members', href: '/staff/benefits/members', needs: 'enrolmentRead' },
  { id: 'exports', href: '/staff/benefits/exports', needs: 'exports' },
  { id: 'claims', href: '/staff/benefits/claims', needs: 'claimRead' },
] as const;

/** Links between the benefits screens (one row, scrolls on phones). */
export function BenefitsNav() {
  const t = useTranslations('benefits.nav');
  const pathname = usePathname();
  const access = useBenefitAccess();
  const active = (href: string) =>
    href === '/staff/benefits'
      ? pathname === href || pathname.startsWith('/staff/benefits/policies')
      : pathname.startsWith(href);
  return (
    <nav aria-label={t('section')} className="scrollbar-none -mx-1 flex gap-1 overflow-x-auto px-1">
      {items
        .filter((item) => access[item.needs])
        .map((item) => (
          <Link
            key={item.id}
            href={item.href}
            aria-current={active(item.href) ? 'page' : undefined}
            className={cn(
              'inline-flex h-8 shrink-0 items-center rounded-control px-3 text-callout outline-none focus-visible:ring-3 focus-visible:ring-accent-soft',
              active(item.href) ? 'bg-accent-soft text-accent-ink' : 'text-text-2 hover:bg-hover',
            )}
          >
            {t(item.id)}
          </Link>
        ))}
    </nav>
  );
}
