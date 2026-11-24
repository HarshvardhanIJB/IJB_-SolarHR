'use client';

import { AppShell, useShell, type CommandItem, type NavSection } from '@solarhr/ui';
import { buildNavigation, phoneBarIds, type NavEntryDef } from '@solarhr/module-home/pure';
import {
  Briefcase,
  Building2,
  CalendarCheck,
  CalendarClock,
  CalendarRange,
  CheckCheck,
  ClipboardCheck,
  Clock,
  FileClock,
  Gauge,
  Home,
  Landmark,
  MessageSquareText,
  Scale,
  ShieldCheck,
  Sun,
  UserPlus,
  UserRound,
  Users,
  UsersRound,
  Wallet,
} from 'lucide-react';
import type { inferRouterOutputs } from '@trpc/server';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { AppRouter } from '../../server/routers/_app';
import { usePollEvery } from '../../lib/user-activity';
import { trpc } from '../../trpc/client';
import { SuggestButton } from '../demo/suggest-button';
import { HydrationMarker } from './hydration-marker';
import { useSignOut } from './sign-out';

/** What the server worked out for the signed-in person: grants, reports, a person, the inbox count. */
export type StaffNavAccess = inferRouterOutputs<AppRouter>['home']['nav'];

/** Icons by entry id: the registry in the home package knows ids and addresses, not pictures. */
const ICONS: Record<string, ReactNode> = {
  home: <Home />,
  approvals: <CheckCheck />,
  'my-attendance': <Clock />,
  'my-leave': <CalendarCheck />,
  'my-record': <UserRound />,
  team: <UsersRound />,
  'team-attendance': <Clock />,
  'team-leave': <CalendarRange />,
  verification: <ClipboardCheck />,
  company: <Building2 />,
  'org-chart': <Building2 />,
  headcount: <Gauge />,
  positions: <Building2 />,
  requisitions: <Briefcase />,
  openings: <Briefcase />,
  candidates: <Users />,
  interviews: <CalendarClock />,
  'my-interviews': <CalendarClock />,
  offers: <FileClock />,
  onboarding: <UserPlus />,
  directory: <Users />,
  joining: <UserPlus />,
  probation: <ClipboardCheck />,
  compensation: <Wallet />,
  regularisations: <Clock />,
  'holiday-work': <Sun />,
  periods: <CalendarRange />,
  'leave-requests': <CalendarCheck />,
  holidays: <Sun />,
  rosters: <CalendarClock />,
  payroll: <Landmark />,
  rules: <Scale />,
  grades: <Scale />,
  security: <ShieldCheck />,
  suggestions: <MessageSquareText />,
};

/** Extra palette commands, each shown only when the entry that opens it is in the person's navigation. */
const DEEP_COMMANDS: {
  entry: string;
  id: string;
  href: string;
  group: string;
  labelKey: string;
}[] = [
  {
    entry: 'positions',
    id: 'departments',
    href: '/staff/organisation/departments',
    group: 'org.nav.organisation',
    labelKey: 'org.nav.departments',
  },
  {
    entry: 'positions',
    id: 'changes',
    href: '/staff/organisation/changes',
    group: 'org.nav.organisation',
    labelKey: 'org.nav.changes',
  },
  {
    entry: 'positions',
    id: 'import',
    href: '/staff/organisation/import',
    group: 'org.nav.organisation',
    labelKey: 'org.nav.import',
  },
  {
    entry: 'grades',
    id: 'designations',
    href: '/staff/settings/designations',
    group: 'org.nav.organisation',
    labelKey: 'org.nav.designations',
  },
  {
    entry: 'grades',
    id: 'cost-centres',
    href: '/staff/settings/cost-centres',
    group: 'org.nav.organisation',
    labelKey: 'org.nav.costCentres',
  },
  {
    entry: 'requisitions',
    id: 'new-requisition',
    href: '/staff/hiring/requisitions/new',
    group: 'hiring.nav.hiring',
    labelKey: 'hiring.nav.newRequisition',
  },
  {
    entry: 'requisitions',
    id: 'jd',
    href: '/staff/hiring/job-descriptions',
    group: 'hiring.nav.hiring',
    labelKey: 'hiring.nav.jd',
  },
  {
    entry: 'requisitions',
    id: 'sources',
    href: '/staff/hiring/sources',
    group: 'hiring.nav.hiring',
    labelKey: 'hiring.nav.sources',
  },
  {
    entry: 'candidates',
    id: 'pool',
    href: '/staff/hiring/talent-pool',
    group: 'hiring.nav.hiring',
    labelKey: 'pipeline.nav.pool',
  },
  {
    entry: 'compensation',
    id: 'structures',
    href: '/staff/compensation/structures',
    group: 'compensation.nav.compensation',
    labelKey: 'compensation.nav.structures',
  },
  {
    entry: 'compensation',
    id: 'policy',
    href: '/staff/compensation/policy',
    group: 'compensation.nav.compensation',
    labelKey: 'compensation.nav.policy',
  },
  {
    entry: 'compensation',
    id: 'assignments',
    href: '/staff/compensation/assignments',
    group: 'compensation.nav.compensation',
    labelKey: 'compensation.nav.assignments',
  },
  {
    entry: 'payroll',
    id: 'groups',
    href: '/staff/payroll/groups',
    group: 'payrollRun.nav.payroll',
    labelKey: 'payrollRun.nav.groups',
  },
  {
    entry: 'payroll',
    id: 'settings',
    href: '/staff/payroll/settings',
    group: 'payrollRun.nav.payroll',
    labelKey: 'payrollRun.nav.settings',
  },
];

/** Tells the frame whether the search palette is open (the palette's state lives inside the shell). */
function PaletteWatcher({ onChange }: { onChange: (open: boolean) => void }) {
  const open = useShell().paletteOpen;
  useEffect(() => onChange(open), [open, onChange]);
  return null;
}

/**
 * The staff app frame: a grouped navigation built from what the signed-in person may open (the
 * server worked that out from their permissions and their place in the reporting line), the phone's
 * bottom bar and its "More" sheet, the search palette and sign-out. Every screen inside it is
 * unchanged. The inbox entry carries the number of approvals waiting.
 */
export function StaffShell({
  name,
  role,
  demo = false,
  access,
  children,
}: {
  name: string;
  role: string | null;
  /** Demo mode (DEMO_MODE): adds the "Suggest a change" button, and the suggestions page for admins. */
  demo?: boolean;
  access: StaffNavAccess;
  children: ReactNode;
}) {
  const t = useTranslations('auth.landing');
  const tg = useTranslations('home.nav.groups');
  const ti = useTranslations('home.nav.items');
  const tp = useTranslations('people.nav');
  const tx = useTranslations();
  const router = useRouter();
  const { signOut } = useSignOut('staff');

  // The inbox count follows the person: refreshed now and then while they are here, never idle.
  const live = trpc.home.nav.useQuery(undefined, {
    initialData: access,
    staleTime: 30_000,
    refetchInterval: usePollEvery(60_000),
    retry: false,
  });
  const current = live.data ?? access;

  const groups = useMemo(() => {
    const extra: NavEntryDef[] =
      demo && (role === 'hr_admin' || role === 'admin')
        ? [{ id: 'suggestions', group: 'settings', href: '/staff/settings/suggestions' }]
        : [];
    return buildNavigation(current, extra);
  }, [current, demo, role]);

  const nav: NavSection[] = groups.map((group) => ({
    id: group.id,
    label: tg(group.id as never),
    items: group.entries.map((entry) => ({
      id: entry.id,
      label: ti(entry.id as never),
      href: entry.href,
      icon: ICONS[entry.id] ?? <Home />,
      ...(entry.matchPrefix === false ? { matchPrefix: false } : {}),
      ...(entry.id === 'approvals' && current.approvals > 0 ? { badge: current.approvals } : {}),
    })),
  }));
  const shown = useMemo(() => groups.flatMap((g) => g.entries.map((e) => e.id)), [groups]);

  const commands: CommandItem[] = DEEP_COMMANDS.filter((c) => shown.includes(c.entry)).map((c) => ({
    id: `${c.entry}-${c.id}`,
    label: tx(c.labelKey as never),
    group: tx(c.group as never),
    icon: <Briefcase />,
    onRun: () => router.push(c.href),
  }));

  // People are found from the palette too: the names load once, as the person sees fit.
  const people = trpc.people.directory.names.useQuery(undefined, {
    staleTime: 120_000,
    retry: false,
  });
  commands.push(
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
  // While the palette is open its list does not change: the people names arrive when they arrive, and
  // a result must never appear, move or take the selection under a person who is typing. What loaded
  // meanwhile is there the next time the palette opens (it is loaded long before that in practice).
  const [paletteOpen, setPaletteOpen] = useState(false);
  const closedCommands = useRef<CommandItem[]>(commands);
  if (!paletteOpen) closedCommands.current = commands;
  return (
    <AppShell
      nav={nav}
      primaryNavIds={phoneBarIds(shown)}
      commands={paletteOpen ? closedCommands.current : commands}
      user={{ name, role: role ?? t('staffRoleFallback') }}
      onSignOut={() => void signOut()}
    >
      <HydrationMarker />
      <PaletteWatcher onChange={setPaletteOpen} />
      {children}
      {demo && <SuggestButton />}
    </AppShell>
  );
}
