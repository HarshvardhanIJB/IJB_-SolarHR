'use client';

import { AppShell, type NavSection } from '@solarhr/ui';
import { Home, ShieldCheck } from 'lucide-react';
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
  const { signOut } = useSignOut('staff');
  const nav: NavSection[] = [
    {
      id: 'main',
      items: [
        { id: 'home', label: t('navHome'), href: '/staff', icon: <Home />, matchPrefix: false },
        {
          id: 'security',
          label: t('navSecurity'),
          href: '/staff/account/security',
          icon: <ShieldCheck />,
        },
      ],
    },
  ];
  return (
    <AppShell
      nav={nav}
      user={{ name, role: role ?? t('staffRoleFallback') }}
      onSignOut={() => void signOut()}
    >
      <HydrationMarker />
      {children}
    </AppShell>
  );
}
