'use client';

import { usePathname } from 'next/navigation';
import { trpc } from '../../trpc/client';
import { SectionTabs } from '../section-tabs';
import { JOINING_PATHS, useCan, useT } from './hooks';

/** Links between the joining screens (one row, scrolls on phones). */
export function JoiningSectionNav({ inHeader = false }: { inHeader?: boolean }) {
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
    <SectionTabs
      label={t('section')}
      inHeader={inHeader}
      items={items.map((item) => ({
        id: item.id,
        href: item.href,
        label: t(item.id),
        active:
          item.id === 'joiners'
            ? pathname === item.href || /^\/staff\/joining\/[0-9a-f-]{36}/.test(pathname)
            : pathname === item.href || pathname.startsWith(`${item.href}/`),
      }))}
    />
  );
}
