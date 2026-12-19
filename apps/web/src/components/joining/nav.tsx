'use client';

import { cn } from '@solarhr/ui';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { trpc } from '../../trpc/client';
import { JOINING_PATHS, useCan, useT } from './hooks';

/** Links between the joining screens (wraps onto a second row on phones, so no link is cut off). */
export function JoiningSectionNav() {
  const t = useT('nav');
  const pathname = usePathname();
  const { can } = useCan();
  // A new employee sees the welcome page for the first days (the server says when it is over). It
  // answers yes or no for everyone, so a person who never joined through here gets no error.
  const welcome = trpc.joining.me.welcomeOpen.useQuery(undefined, {
    retry: false,
    staleTime: 60_000,
  });
  const items = [
    {
      id: 'welcome',
      href: JOINING_PATHS.welcome,
      show: welcome.data === true,
    },
    { id: 'joiners', href: JOINING_PATHS.joiners, show: can('joining.record.read') },
    { id: 'tasks', href: JOINING_PATHS.tasks, show: true },
    { id: 'policies', href: JOINING_PATHS.policies, show: can('joining.policy.read') },
    { id: 'probation', href: JOINING_PATHS.probation, show: can('joining.probation.read') },
    { id: 'settings', href: JOINING_PATHS.settings, show: can('joining.settings.manage') },
  ].filter((i) => i.show);
  return (
    <nav aria-label={t('section')} className="mb-6 flex flex-wrap gap-1">
      {items.map((item) => {
        const active =
          item.id === 'joiners'
            ? pathname === item.href || /^\/staff\/joining\/[0-9a-f-]{36}/.test(pathname)
            : pathname === item.href || pathname.startsWith(`${item.href}/`);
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
