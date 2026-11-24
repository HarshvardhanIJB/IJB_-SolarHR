'use client';

import { AppShell, type CommandItem, type NavSection } from '@solarhr/ui';
import {
  Briefcase,
  Building2,
  CalendarCheck,
  Clock,
  Landmark,
  Home,
  MessageSquareText,
  Scale,
  UserPlus,
  ShieldCheck,
  UserRound,
  Users,
  Wallet,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { trpc } from '../../trpc/client';
import { SuggestButton } from '../demo/suggest-button';
import { HydrationMarker } from './hydration-marker';
import { useSignOut } from './sign-out';

/**
 * The staff app frame: sidebar, top bar and sign-out. Later packages add their navigation here
 * (or replace this with a role-aware shell); the screens inside it do not change.
 */
export function StaffShell({
  name,
  role,
  demo = false,
  children,
}: {
  name: string;
  role: string | null;
  /** Demo mode (DEMO_MODE): adds the "Suggest a change" button, and the suggestions page for admins. */
  demo?: boolean;
  children: ReactNode;
}) {
  const t = useTranslations('auth.landing');
  const to = useTranslations('org.nav');
  const tr = useTranslations('rules.nav');
  const tp = useTranslations('people.nav');
  const th = useTranslations('hiring.nav');
  const tcomp = useTranslations('compensation.nav');
  const tpl = useTranslations('pipeline.nav');
  const ta = useTranslations('attendance.nav');
  const tl = useTranslations('leave.nav');
  const tj = useTranslations('joining.nav');
  const td = useTranslations('demo.suggestions');
  const tpr = useTranslations('payrollRun.nav');
  const router = useRouter();
  const { signOut } = useSignOut('staff');
  const nav: NavSection[] = [
    {
      id: 'main',
      items: [
        { id: 'home', label: t('navHome'), href: '/staff', icon: <Home />, matchPrefix: false },
        { id: 'people', label: tp('people'), href: '/staff/people', icon: <Users /> },
        {
          id: 'hiring',
          label: th('hiring'),
          href: '/staff/hiring',
          icon: <Briefcase />,
        },
        {
          id: 'compensation',
          label: tcomp('compensation'),
          href: '/staff/compensation',
          icon: <Wallet />,
        },
        {
          id: 'organisation',
          label: to('organisation'),
          href: '/staff/organisation',
          icon: <Building2 />,
        },
        { id: 'attendance', label: ta('attendance'), href: '/staff/attendance', icon: <Clock /> },
        { id: 'leave', label: tl('leave'), href: '/staff/leave', icon: <CalendarCheck /> },
        { id: 'joining', label: tj('joining'), href: '/staff/joining', icon: <UserPlus /> },
        { id: 'payroll', label: tpr('payroll'), href: '/staff/payroll', icon: <Landmark /> },
        { id: 'payslips', label: tpr('payslips'), href: '/staff/me/payslips', icon: <Wallet /> },
        {
          id: 'rules',
          label: `${tr('settings')}: ${tr('rules')}`,
          href: '/staff/settings/rules',
          icon: <Scale />,
        },
        ...(demo && (role === 'hr_admin' || role === 'admin')
          ? [
              {
                id: 'demo-suggestions',
                label: td('navLabel'),
                href: '/staff/settings/suggestions',
                icon: <MessageSquareText />,
              },
            ]
          : []),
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
  for (const [id, href] of [
    ['structures', '/staff/compensation/structures'],
    ['policy', '/staff/compensation/policy'],
    ['assignments', '/staff/compensation/assignments'],
  ] as const) {
    commands.push({
      id: `compensation-${id}`,
      label: `${tcomp('compensation')}: ${tcomp(id)}`,
      group: tcomp('compensation'),
      icon: <Wallet />,
      onRun: () => router.push(href),
    });
  }
  for (const [id, href] of [
    ['candidates', '/staff/hiring/candidates'],
    ['pool', '/staff/hiring/talent-pool'],
    ['settings', '/staff/hiring/pipeline-settings'],
  ] as const) {
    commands.push({
      id: `hiring-${id}`,
      label: tpl(id),
      group: th('hiring'),
      icon: <Briefcase />,
      onRun: () => router.push(href),
    });
  }
  for (const [id, href] of [
    ['me', '/staff/attendance'],
    ['team', '/staff/attendance/team'],
    ['requests', '/staff/attendance/regularisations'],
    ['claims', '/staff/attendance/holiday-work'],
  ] as const) {
    commands.push({
      id: `attendance-${id}`,
      label: ta(id),
      group: ta('attendance'),
      icon: <Clock />,
      onRun: () => router.push(href),
    });
  }
  for (const [id, href] of [
    ['me', '/staff/leave'],
    ['team', '/staff/leave/team'],
    ['requests', '/staff/leave/requests'],
    ['holidays', '/staff/leave/holidays'],
  ] as const) {
    commands.push({
      id: `leave-${id}`,
      label: tl(id),
      group: tl('leave'),
      icon: <CalendarCheck />,
      onRun: () => router.push(href),
    });
  }
  for (const [id, href] of [
    ['runs', '/staff/payroll'],
    ['groups', '/staff/payroll/groups'],
    ['settings', '/staff/payroll/settings'],
  ] as const) {
    commands.push({
      id: `payroll-${id}`,
      label: tpr(id),
      group: tpr('payroll'),
      icon: <Landmark />,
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
  // People are found from the palette too: the names are loaded once and filtered as you type.
  const people = trpc.people.directory.names.useQuery(undefined, {
    staleTime: 120_000,
    retry: false,
  });
  commands.push(
    {
      id: 'people-directory',
      label: tp('directory'),
      group: tp('people'),
      icon: <Users />,
      onRun: () => router.push('/staff/people'),
    },
    {
      id: 'people-me',
      label: tp('me'),
      group: tp('people'),
      icon: <UserRound />,
      onRun: () => router.push('/staff/me'),
    },
    ...(people.data ?? []).map((person) => ({
      id: `person-${person.personId}`,
      label: person.fullName,
      group: tp('people'),
      icon: <UserRound />,
      hint: [person.employeeCode, person.title, person.department].filter(Boolean).join(' · '),
      keywords: [person.employeeCode ?? '', person.title ?? '', person.department ?? ''],
      onRun: () => router.push(`/staff/people/${person.personId}`),
    })),
  );
  return (
    <AppShell
      nav={nav}
      commands={commands}
      user={{ name, role: role ?? t('staffRoleFallback') }}
      onSignOut={() => void signOut()}
    >
      <HydrationMarker />
      {children}
      {demo && <SuggestButton />}
    </AppShell>
  );
}
