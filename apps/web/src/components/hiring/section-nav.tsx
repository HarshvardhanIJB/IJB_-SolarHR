'use client';

import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { trpc } from '../../trpc/client';
import { SectionTabs } from '../org/section-tabs';
import { SECTION_PATHS } from './hooks';
import { INTERVIEW_PATHS } from './interviews-hooks';
import { PIPELINE_PATHS } from './pipeline-hooks';

const items = [
  { id: 'requisitions', href: SECTION_PATHS.requisitions },
  { id: 'openings', href: SECTION_PATHS.openings },
  { id: 'candidates', href: PIPELINE_PATHS.candidates },
  { id: 'interviews', href: INTERVIEW_PATHS.calendar },
  { id: 'myInterviews', href: INTERVIEW_PATHS.mine },
  { id: 'pool', href: PIPELINE_PATHS.pool },
  { id: 'jd', href: SECTION_PATHS.jd },
  { id: 'offers', href: '/staff/hiring/offers' },
  { id: 'onboarding', href: '/staff/hiring/onboarding' },
  { id: 'analytics', href: '/staff/hiring/analytics' },
  { id: 'sources', href: SECTION_PATHS.sources },
  { id: 'settings', href: PIPELINE_PATHS.settings },
  { id: 'interviewSettings', href: INTERVIEW_PATHS.settings },
] as const;

/**
 * Links between the hiring screens, one tab row (`inHeader`: in the page header's `tabs` slot). A screen is offered only when the
 * server says the person may open it (the same read the screen itself makes); the answer is the one
 * the staff frame already holds for the navigation.
 */
export function HiringSectionNav({ inHeader = false }: { inHeader?: boolean }) {
  const t = useTranslations('hiring.nav');
  const tp = useTranslations('pipeline.nav');
  const ti = useTranslations('interviews.nav');
  const to = useTranslations('offers.nav');
  const tob = useTranslations('onboarding.nav');
  const pathname = usePathname();
  const nav = trpc.home.nav.useQuery(undefined, { staleTime: 30_000, retry: false });
  const allowed = new Set(nav.data?.hiringLinks ?? []);
  const shown = items.filter((item) => allowed.has(item.id));
  const label = (id: (typeof items)[number]['id']) =>
    id === 'candidates' || id === 'pool' || id === 'settings'
      ? tp(id)
      : id === 'offers'
        ? to('offers')
        : id === 'onboarding'
          ? tob('onboarding')
          : id === 'interviews' || id === 'myInterviews' || id === 'interviewSettings'
            ? ti(id)
            : t(id);
  // The header keeps the row's height while it is not known yet what the person may open.
  if (inHeader && nav.isLoading) return <div aria-hidden="true" className="h-[40px]" />;
  if (shown.length === 0) return null;
  return (
    <SectionTabs
      label={t('section')}
      inHeader={inHeader}
      items={shown.map((item) => ({
        id: item.id,
        href: item.href,
        label: label(item.id),
        active: pathname === item.href || pathname.startsWith(`${item.href}/`),
      }))}
    />
  );
}
