'use client';

import { AppShell, type CommandItem, type NavSection } from '@solarhr/ui';
import { navigationFromIds, phoneBarIds, type NavEntryDef } from '@solarhr/module-home/pure';
import {
  ArrowLeftRight,
  Banknote,
  Briefcase,
  Building2,
  Cake,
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
  Laptop,
  MessageSquareText,
  Package,
  Receipt,
  Scale,
  ShieldCheck,
  Sun,
  UserPlus,
  UserRound,
  Users,
  UsersRound,
  Wallet,
  DoorOpen,
  ListChecks,
} from 'lucide-react';
import type { inferRouterOutputs } from '@trpc/server';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useMemo, type ReactNode } from 'react';
import type { AppRouter } from '../../server/routers/_app';
import { usePollEvery } from '../../lib/user-activity';
import { trpc } from '../../trpc/client';
import { SuggestButton } from '../demo/suggest-button';
import { HydrationMarker } from './hydration-marker';
import { useSignOut } from './sign-out';

/** What the server worked out for the signed-in person: the entries they may open, the inbox count. */
export type StaffNavAccess = inferRouterOutputs<AppRouter>['home']['nav'];

/** Icons by entry id: the registry in the home package knows ids and addresses, not pictures. */
const ICONS: Record<string, ReactNode> = {
  home: <Home />,
  approvals: <CheckCheck />,
  'my-attendance': <Clock />,
  'my-leave': <CalendarCheck />,
  'my-record': <UserRound />,
  'my-assets': <Laptop />,
  'my-letters': <FileClock />,
  increments: <Wallet />,
  'my-exit': <DoorOpen />,
  exits: <DoorOpen />,
  'exit-clearance': <ListChecks />,
  assets: <Package />,
  celebrations: <Cake />,
  moves: <ArrowLeftRight />,
  'record-changes': <FileClock />,
  'my-payslips': <Wallet />,
  'my-claims': <Receipt />,
  expenses: <Receipt />,
  'my-loans': <Banknote />,
  loans: <Banknote />,
  'cost-reports': <Gauge />,
  compliance: <ShieldCheck />,
  settlements: <FileClock />,
  bonus: <Wallet />,
  gratuity: <Landmark />,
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
  /** A hiring screen: offered only when the server says the person may open that very screen. */
  hiring?: string;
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
    hiring: 'newRequisition',
    id: 'new-requisition',
    href: '/staff/hiring/requisitions/new',
    group: 'hiring.nav.hiring',
    labelKey: 'hiring.nav.newRequisition',
  },
  {
    entry: 'requisitions',
    hiring: 'jd',
    id: 'jd',
    href: '/staff/hiring/job-descriptions',
    group: 'hiring.nav.hiring',
    labelKey: 'hiring.nav.jd',
  },
  {
    entry: 'requisitions',
    hiring: 'sources',
    id: 'sources',
    href: '/staff/hiring/sources',
    group: 'hiring.nav.hiring',
    labelKey: 'hiring.nav.sources',
  },
  {
    entry: 'candidates',
    hiring: 'pool',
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
    id: 'revisions',
    href: '/staff/compensation/revisions',
    group: 'compensation.nav.compensation',
    labelKey: 'compensation.nav.revisions',
  },
  {
    entry: 'compensation',
    id: 'assignments',
    href: '/staff/compensation/assignments',
    group: 'compensation.nav.compensation',
    labelKey: 'compensation.nav.assignments',
  },
  {
    entry: 'expenses',
    id: 'expenses-verify',
    href: '/staff/expenses/verify',
    group: 'expenses.dashboard.title',
    labelKey: 'expenses.dashboard.linkVerify',
  },
  {
    entry: 'expenses',
    id: 'expenses-payments',
    href: '/staff/expenses/payments',
    group: 'expenses.dashboard.title',
    labelKey: 'expenses.dashboard.linkPayments',
  },
  {
    entry: 'expenses',
    id: 'expenses-claims',
    href: '/staff/expenses/claims',
    group: 'expenses.dashboard.title',
    labelKey: 'expenses.dashboard.linkClaims',
  },
  {
    entry: 'expenses',
    id: 'expenses-settings',
    href: '/staff/expenses/settings',
    group: 'expenses.dashboard.title',
    labelKey: 'expenses.dashboard.linkSettings',
  },
  {
    entry: 'payroll',
    id: 'bank-layouts',
    href: '/staff/payroll/settings/bank-layouts',
    group: 'payrollRun.nav.payroll',
    labelKey: 'payrollOutputs.settingsNav.layouts',
  },
  {
    entry: 'payroll',
    id: 'ledgers',
    href: '/staff/payroll/settings/ledgers',
    group: 'payrollRun.nav.payroll',
    labelKey: 'payrollOutputs.settingsNav.ledgers',
  },
  {
    entry: 'compliance',
    id: 'compliance-registers',
    href: '/staff/compliance/registers',
    group: 'statutory.nav.compliance',
    labelKey: 'statutory.nav.registers',
  },
  {
    entry: 'compliance',
    id: 'compliance-settings',
    href: '/staff/compliance/settings',
    group: 'statutory.nav.compliance',
    labelKey: 'statutory.nav.settings',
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
  const td = useTranslations('demo.suggestions');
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
    const suggestions = demo && (role === 'hr_admin' || role === 'admin');
    const extra: NavEntryDef[] = suggestions
      ? [{ id: 'suggestions', group: 'settings', href: '/staff/settings/suggestions' }]
      : [];
    return navigationFromIds([...current.entries, ...extra.map((e) => e.id)], extra);
  }, [current.entries, demo, role]);

  const nav: NavSection[] = groups.map((group) => ({
    id: group.id,
    label: tg(group.id as never),
    items: group.entries.map((entry) => ({
      id: entry.id,
      label: entry.id === 'suggestions' ? td('navLabel') : ti(entry.id as never),
      href: entry.href,
      icon: ICONS[entry.id] ?? <Home />,
      ...(entry.matchPrefix === false ? { matchPrefix: false } : {}),
      ...(entry.id === 'approvals' && current.approvals > 0 ? { badge: current.approvals } : {}),
    })),
  }));
  const shown = useMemo(() => groups.flatMap((g) => g.entries.map((e) => e.id)), [groups]);

  // A hiring screen is offered by the same rule as its tab: the permission that screen itself needs,
  // not the permission of the entry it hangs under.
  const commands: CommandItem[] = DEEP_COMMANDS.filter((c) =>
    c.hiring ? current.hiringLinks.includes(c.hiring) : shown.includes(c.entry),
  ).map((c) => ({
    id: `${c.entry}-${c.id}`,
    label: tx(c.labelKey as never),
    group: tx(c.group as never),
    icon: <Briefcase />,
    onRun: () => router.push(c.href),
  }));

  // People are found from the palette too, by name or employee code only: the names load in the
  // background and join the list when they arrive. They are never matched on title or department, so
  // a page typed by name ("payroll") can never be outranked by a person who merely works in payroll
  // when the answer arrives between two key presses (which opened a person on Enter).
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
      ...(person.employeeCode ? { hint: person.employeeCode } : {}),
      onRun: () => router.push(`/staff/people/${person.personId}`),
    })),
  );
  return (
    <AppShell
      nav={nav}
      primaryNavIds={phoneBarIds(shown)}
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
