'use client';

import { cn } from '@solarhr/ui';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { trpc } from '../../trpc/client';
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
 * Links between the hiring screens (one row, scrolls on phones). A screen is offered only when the
 * server says the person may open it (the same read the screen itself makes); the answer is the one
 * the staff frame already holds for the navigation.
 */
export function HiringSectionNav() {
  const t = useTranslations('hiring.nav');
  const tp = useTranslations('pipeline.nav');
  const ti = useTranslations('interviews.nav');
  const to = useTranslations('offers.nav');
  const tob = useTranslations('onboarding.nav');
  const pathname = usePathname();
  const nav = trpc.home.nav.useQuery(undefined, { staleTime: 30_000, retry: false });
  const allowed = new Set(nav.data?.hiringLinks ?? []);
  const shown = items.filter((item) => allowed.has(item.id));
  if (shown.length === 0) return null;
  return (
    <nav
      aria-label={t('section')}
      className="scrollbar-none -mx-1 mb-6 flex gap-1 overflow-x-auto px-1"
    >
      {shown.map((item) => {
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
            {item.id === 'candidates' || item.id === 'pool' || item.id === 'settings'
              ? tp(item.id)
              : item.id === 'offers'
                ? to('offers')
                : item.id === 'onboarding'
                  ? tob('onboarding')
                  : item.id === 'interviews' ||
                      item.id === 'myInterviews' ||
                      item.id === 'interviewSettings'
                    ? ti(item.id)
                    : t(item.id)}
          </Link>
        );
      })}
    </nav>
  );
}
