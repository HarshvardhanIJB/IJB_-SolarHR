'use client';

import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { SectionSideNav, SectionTabs } from '../section-tabs';
import { useBenefitAccess } from './hooks';

const items = [
  { id: 'policies', href: '/staff/benefits', needs: 'policyRead' },
  { id: 'enrolments', href: '/staff/benefits/enrolments', needs: 'enrolmentRead' },
  { id: 'members', href: '/staff/benefits/members', needs: 'enrolmentRead' },
  { id: 'exports', href: '/staff/benefits/exports', needs: 'exports' },
  { id: 'claims', href: '/staff/benefits/claims', needs: 'claimRead' },
] as const;

/** Links between the benefits screens: one row, or `side` for the column beside a record. */
export function BenefitsNav({
  inHeader = false,
  side = false,
}: {
  inHeader?: boolean;
  side?: boolean;
}) {
  const t = useTranslations('benefits.nav');
  const pathname = usePathname();
  const access = useBenefitAccess();
  const active = (href: string) =>
    href === '/staff/benefits'
      ? pathname === href || pathname.startsWith('/staff/benefits/policies')
      : pathname.startsWith(href);
  const links = items
    .filter((item) => access[item.needs])
    .map((item) => ({
      id: item.id,
      href: item.href,
      label: t(item.id),
      active: active(item.href),
    }));
  return side ? (
    <SectionSideNav label={t('section')} items={links} />
  ) : (
    <SectionTabs label={t('section')} inHeader={inHeader} items={links} />
  );
}
