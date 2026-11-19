'use client';

import { AppShell, Avatar, type CommandItem, type NavSection } from '@solarhr/ui';
import {
  Banknote,
  BarChart3,
  Blocks,
  Briefcase,
  CalendarDays,
  ClipboardCheck,
  FileText,
  Home,
  Kanban as KanbanIcon,
  LayoutDashboard,
  LayoutGrid,
  ListChecks,
  MousePointerClick,
  Network,
  Palette,
  PanelsTopLeft,
  Receipt,
  Rows3,
  ScanLine,
  Settings2,
  Shapes,
  SquareStack,
  Table2,
  TextCursorInput,
  UserCircle,
  UserPlus,
  Users,
  Wallet,
  Workflow,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { candidates } from './data/hiring';
import { people } from './data/org';
import {
  componentGroups,
  patternNames,
  screenHref,
  screenNames,
  type ComponentGroup,
  type PatternName,
  type ScreenName,
} from './nav';

const screenIcons: Record<ScreenName, ReactNode> = {
  home: <Home />,
  'org-chart': <Network />,
  pipeline: <KanbanIcon />,
  candidate: <UserCircle />,
  offer: <Briefcase />,
  portal: <UserPlus />,
  verification: <ScanLine />,
  payroll: <Wallet />,
  payslip: <FileText />,
  expenses: <Receipt />,
};
const groupIcons: Record<ComponentGroup, ReactNode> = {
  actions: <MousePointerClick />,
  inputs: <TextCursorInput />,
  pickers: <CalendarDays />,
  display: <Shapes />,
  feedback: <ClipboardCheck />,
  overlays: <SquareStack />,
  navigation: <PanelsTopLeft />,
  data: <Table2 />,
  media: <FileText />,
  charts: <BarChart3 />,
  boards: <Blocks />,
};
const patternIcons: Record<PatternName, ReactNode> = {
  collection: <Rows3 />,
  record: <UserCircle />,
  board: <KanbanIcon />,
  canvas: <Network />,
  wizard: <Workflow />,
  calendar: <CalendarDays />,
  dashboard: <LayoutDashboard />,
  form: <Settings2 />,
  empty: <LayoutGrid />,
};

const shortcuts: Partial<Record<ScreenName, string>> = {
  home: 'g h',
  pipeline: 'g p',
  'org-chart': 'g o',
  payroll: 'g y',
};

export function ShowcaseShell({ children }: { children: ReactNode }) {
  const t = useTranslations('showcase');
  const router = useRouter();

  const nav: NavSection[] = [
    {
      id: 'screens',
      label: t('nav.screens'),
      items: screenNames.map((s) => ({
        id: `s-${s}`,
        label: t(`screens.${s}`),
        href: screenHref(s),
        icon: screenIcons[s],
        ...(shortcuts[s] ? { shortcut: shortcuts[s] } : {}),
        ...(s === 'verification' ? { badge: 6 } : {}),
      })),
    },
    {
      id: 'system',
      label: t('nav.system'),
      items: [
        {
          id: 'overview',
          label: t('nav.foundations'),
          href: '/showcase',
          icon: <Palette />,
          matchPrefix: false,
        },
        ...componentGroups.map((g) => ({
          id: `c-${g}`,
          label: t(`groups.${g}.title`),
          href: `/showcase/components/${g}`,
          icon: groupIcons[g],
        })),
      ],
    },
    {
      id: 'patterns',
      label: t('nav.patterns'),
      items: patternNames.map((p) => ({
        id: `p-${p}`,
        label: t(`patterns.${p}.title`),
        href: `/showcase/patterns/${p}`,
        icon: patternIcons[p],
      })),
    },
  ];

  const commands: CommandItem[] = [
    {
      id: 'a-req',
      label: t('commands.newRequisition'),
      group: t('commands.actions'),
      icon: <ListChecks />,
      onRun: () => router.push('/showcase/screens/pipeline'),
    },
    {
      id: 'a-leave',
      label: t('commands.approveLeave'),
      group: t('commands.actions'),
      icon: <ClipboardCheck />,
      onRun: () => router.push('/showcase/patterns/calendar'),
    },
    {
      id: 'a-pay',
      label: t('commands.runPayroll'),
      group: t('commands.actions'),
      icon: <Banknote />,
      shortcut: 'g+y',
      onRun: () => router.push('/showcase/screens/payroll'),
    },
    {
      id: 'a-offer',
      label: t('commands.makeOffer'),
      group: t('commands.actions'),
      icon: <Briefcase />,
      onRun: () => router.push('/showcase/screens/offer'),
    },
    ...people.slice(0, 18).map((p) => ({
      id: `p-${p.id}`,
      label: p.name,
      hint: p.position.title,
      group: t('commands.people'),
      leading: <Avatar name={p.name} size="sm" decorative />,
      onRun: () => router.push('/showcase/patterns/record'),
    })),
    ...candidates.map((c) => ({
      id: `c-${c.id}`,
      label: c.name,
      hint: t('commands.candidateHint', { title: c.currentTitle }),
      group: t('commands.candidates'),
      leading: <Avatar name={c.name} size="sm" decorative />,
      keywords: ['candidate'],
      onRun: () => router.push('/showcase/screens/candidate'),
    })),
    {
      id: 'people',
      label: t('commands.people'),
      group: t('commands.goTo'),
      icon: <Users />,
      onRun: () => router.push('/showcase/patterns/collection'),
    },
  ];

  return (
    <AppShell
      nav={nav}
      primaryNavIds={['s-home', 's-pipeline', 's-org-chart', 's-payroll']}
      user={{ name: 'Ishita Rao', role: t('user.role') }}
      commands={commands}
      notifications={[
        {
          id: 'n1',
          title: t('notifications.n1.title'),
          body: t('notifications.n1.body'),
          time: t('notifications.n1.time'),
          unread: true,
          href: '/showcase/screens/offer',
        },
        {
          id: 'n2',
          title: t('notifications.n2.title'),
          body: t('notifications.n2.body'),
          time: t('notifications.n2.time'),
          unread: true,
          href: '/showcase/screens/verification',
        },
        {
          id: 'n3',
          title: t('notifications.n3.title'),
          time: t('notifications.n3.time'),
          href: '/showcase/screens/payroll',
        },
      ]}
      onSignOut={() => router.push('/')}
    >
      {children}
    </AppShell>
  );
}
