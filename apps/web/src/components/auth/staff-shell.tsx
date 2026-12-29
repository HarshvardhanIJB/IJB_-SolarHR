'use client';

import { AppShell, type CommandItem, type NavSection } from '@solarhr/ui';
import {
  HIRING_LINKS,
  PALETTE_LINKS,
  navigationFromIds,
  type NavEntryDef,
} from '@solarhr/module-home/pure';
import {
  Archive,
  ArrowLeftRight,
  Award,
  Banknote,
  Briefcase,
  Building2,
  Cake,
  CalendarCheck,
  CalendarClock,
  CalendarRange,
  ChartColumn,
  CheckCheck,
  ClipboardCheck,
  Clock,
  FileClock,
  Gauge,
  GraduationCap,
  Grid3x3,
  History,
  Home,
  KeyRound,
  Landmark,
  Laptop,
  LifeBuoy,
  Lock,
  MessageSquareText,
  Package,
  Percent,
  Plane,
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
  HeartPulse,
  FileSignature,
  Heart,
  Megaphone,
  MessageCircleQuestion,
  LayoutDashboard,
  Table2,
  Workflow,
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
  'my-timesheet': <ListChecks />,
  'team-timesheets': <ClipboardCheck />,
  'timesheet-reports': <Gauge />,
  'timesheet-projects': <Briefcase />,
  'timesheet-settings': <CalendarClock />,
  'my-record': <UserRound />,
  'my-learning': <GraduationCap />,
  'training-tracking': <ListChecks />,
  certifications: <Award />,
  'skill-matrix': <Grid3x3 />,
  'learning-setup': <GraduationCap />,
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
  'my-tax': <Percent />,
  'tax-proofs': <ClipboardCheck />,
  'opening-pay': <History />,
  'tax-settings': <CalendarRange />,
  'my-claims': <Receipt />,
  'my-trips': <Plane />,
  'team-trips': <Plane />,
  recognition: <Heart />,
  'my-surveys': <MessageCircleQuestion />,
  announcements: <Megaphone />,
  'survey-manage': <MessageCircleQuestion />,
  'announcement-manage': <Megaphone />,
  'policy-signoffs': <FileSignature />,
  'recognition-settings': <Heart />,
  'my-goals': <Gauge />,
  'my-review': <ClipboardCheck />,
  'my-feedback': <MessageSquareText />,
  'one-on-ones': <UsersRound />,
  'team-reviews': <ClipboardCheck />,
  calibration: <Scale />,
  'review-cycles': <CalendarRange />,
  expenses: <Receipt />,
  'petty-cash': <Wallet />,
  'my-loans': <Banknote />,
  'my-incentives': <Wallet />,
  'team-incentives': <Wallet />,
  incentives: <Wallet />,
  loans: <Banknote />,
  'my-benefits': <HeartPulse />,
  benefits: <HeartPulse />,
  'cost-reports': <Gauge />,
  dashboard: <LayoutDashboard />,
  reports: <Table2 />,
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
  'hiring-analytics': <ChartColumn />,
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
  'go-live': <ListChecks />,
  backup: <ShieldCheck />,
  'company-setup': <Building2 />,
  vault: <Archive />,
  security: <ShieldCheck />,
  access: <KeyRound />,
  roles: <ListChecks />,
  'my-access': <KeyRound />,
  suggestions: <MessageSquareText />,
  'my-help': <LifeBuoy />,
  'help-queue': <LifeBuoy />,
  'help-settings': <LifeBuoy />,
  confidential: <Lock />,
  committees: <Scale />,
  automation: <Workflow />,
};

/** What fills a place on the phone's bar when the person does not have the entry meant for it. */
const PHONE_FALLBACK = ['my-attendance', 'my-leave', 'my-payslips', 'approvals', 'my-claims'];

/**
 * The phone's bottom bar (docs/DESIGN.md §5): home and the three things this person does most; the rest
 * is under "More". Someone with a team has the "Team today" entry and gets the inbox and the team first.
 * `shown` holds only what the person may open, so this chooses among those and grants nothing.
 */
function phoneTabs(shown: readonly string[]): string[] {
  const most = shown.includes('team')
    ? ['approvals', 'team', 'my-attendance']
    : ['my-attendance', 'my-leave', 'my-payslips'];
  return [...new Set(['home', ...most, ...PHONE_FALLBACK])]
    .filter((id) => shown.includes(id))
    .slice(0, 4);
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

  // The extra screens in the palette are offered by the same rule as the tabs and the sidebar: the
  // permission that screen's own read asks for (the server decides, from the registry), never the
  // permission of the sidebar entry they used to hang under.
  const offered = new Set(current.paletteLinks);
  const deep = [
    ...HIRING_LINKS.flatMap((l) => (l.palette ? [{ id: l.id, href: l.href, ...l.palette }] : [])),
    ...PALETTE_LINKS,
  ].filter((c) => offered.has(c.id));
  const commands: CommandItem[] = deep.map((c) => ({
    id: `deep-${c.id}`,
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
      primaryNavIds={phoneTabs(shown)}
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
