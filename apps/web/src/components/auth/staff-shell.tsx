'use client';

import { AppShell, type CommandItem, type NavSection } from '@solarhr/ui';
import { Briefcase, Building2, Home, Scale, ShieldCheck } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { HydrationMarker } from './hydration-marker';
import { useSignOut } from './sign-out';

/**
 * The staff app frame: sidebar, top bar and sign-out. Later packages add their navigation here
 * (or replace this with a role-aware shell); the screens inside it do not change.
 */
export function StaffShell({
  name,
  role,
  children,
}: {
  name: string;
  role: string | null;
  children: ReactNode;
}) {
  const t = useTranslations('auth.landing');
  const to = useTranslations('org.nav');
  const tr = useTranslations('rules.nav');
  const th = useTranslations('hiring.nav');
  const router = useRouter();
  const { signOut } = useSignOut('staff');
  const nav: NavSection[] = [
    {
      id: 'main',
      items: [
        { id: 'home', label: t('navHome'), href: '/staff', icon: <Home />, matchPrefix: false },
        {
          id: 'hiring',
          label: th('hiring'),
          href: '/staff/hiring',
          icon: <Briefcase />,
        },
        {
          id: 'organisation',
          label: to('organisation'),
          href: '/staff/organisation',
          icon: <Building2 />,
        },
        {
          id: 'rules',
          label: `${tr('settings')}: ${tr('rules')}`,
          href: '/staff/settings/rules',
          icon: <Scale />,
        },
        {
          id: 'security',
          label: t('navSecurity'),
          href: '/staff/account/security',
          icon: <ShieldCheck />,
        },
      ],
    },
  ];
  const commands: CommandItem[] = (
    [
      ['positions', '/staff/organisation'],
      ['departments', '/staff/organisation/departments'],
      ['changes', '/staff/organisation/changes'],
      ['import', '/staff/organisation/import'],
      ['grades', '/staff/settings/grades'],
      ['designations', '/staff/settings/designations'],
      ['costCentres', '/staff/settings/cost-centres'],
    ] as const
  ).map(([id, href]) => ({
    id: `org-${id}`,
    label: to(id),
    group: to('organisation'),
    icon: <Building2 />,
    onRun: () => router.push(href),
  }));
  for (const [id, href] of [
    ['requisitions', '/staff/hiring/requisitions'],
    ['newRequisition', '/staff/hiring/requisitions/new'],
    ['openings', '/staff/hiring/openings'],
    ['jd', '/staff/hiring/job-descriptions'],
    ['sources', '/staff/hiring/sources'],
  ] as const) {
    commands.push({
      id: `hiring-${id}`,
      label: th(id),
      group: th('hiring'),
      icon: <Briefcase />,
      onRun: () => router.push(href),
    });
  }
  commands.push({
    id: 'rules-settings',
    label: `${tr('settings')}: ${tr('rules')}`,
    group: tr('settings'),
    icon: <Scale />,
    onRun: () => router.push('/staff/settings/rules'),
  });
  return (
    <AppShell
      nav={nav}
      commands={commands}
      user={{ name, role: role ?? t('staffRoleFallback') }}
      onSignOut={() => void signOut()}
    >
      <HydrationMarker />
      {children}
    </AppShell>
  );
}
