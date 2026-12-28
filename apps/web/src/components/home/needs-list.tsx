'use client';

import {
  Card,
  CardHeader,
  CountBadge,
  EmptyState,
  LoadingRegion,
  SkeletonRow,
  Stagger,
  cn,
  formatDate,
} from '@solarhr/ui';
import {
  CalendarClock,
  ChevronRight,
  ClipboardCheck,
  DoorOpen,
  FileCheck2,
  FileSignature,
  Hourglass,
  LifeBuoy,
  ListChecks,
  Lock,
  Megaphone,
  MessageSquareText,
  Receipt,
  ShieldCheck,
  Undo2,
  UserPlus,
  Wallet,
} from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { kindKey } from '../approvals/kinds';
import { usePlainTitle } from '../approvals/use-plain-title';
import type { HomeData } from './hooks';

type Need = HomeData['needsOrdered'][number];

const ICONS: Record<Need['kind'], ReactNode> = {
  approvals: <ClipboardCheck />,
  sent_back: <Undo2 />,
  timesheet_due: <CalendarClock />,
  payroll_stage: <Wallet />,
  filings_due: <FileCheck2 />,
  joining_task: <ListChecks />,
  acknowledgement: <FileSignature />,
  announcement: <Megaphone />,
  survey: <MessageSquareText />,
  onboarding: <UserPlus />,
  verification: <ShieldCheck />,
  probation: <Hourglass />,
  expense_verify: <Receipt />,
  expense_pay: <Wallet />,
  asset_acknowledgement: <FileSignature />,
  move_letter: <FileSignature />,
  asset_report: <ListChecks />,
  settlement_prepare: <ListChecks />,
  settlement_pay: <Wallet />,
  settlement_late: <Wallet />,
  no_administrator: <DoorOpen />,
  exit_access: <DoorOpen />,
  exit_set_aside: <DoorOpen />,
  exit_set_aside_ended: <DoorOpen />,
  exit_notice_missing: <DoorOpen />,
  exit_proposal: <DoorOpen />,
  exit_clearance: <ListChecks />,
  exit_settlement_waiting: <Hourglass />,
  exit_letter: <FileSignature />,
  exit_interview: <MessageSquareText />,
  review_self: <ClipboardCheck />,
  review_peer: <MessageSquareText />,
  review_manager: <ClipboardCheck />,
  review_peers_approve: <UserPlus />,
  review_calibration: <ListChecks />,
  review_release: <FileCheck2 />,
  review_acknowledge: <FileSignature />,
  goal_overdue: <Hourglass />,
  automation_task: <ListChecks />,
  help_waiting: <LifeBuoy />,
  help_breaching: <Hourglass />,
  help_unassigned: <LifeBuoy />,
  confidential_late: <Lock />,
};

/** What needs the person today: each row says what, how many, and opens the place it is done. */
export function NeedsList({ needs }: { needs: HomeData['needs'] }) {
  const t = useTranslations('home.needs');
  const rows = [...needs.now, ...needs.today];
  return (
    <section aria-labelledby="home-needs">
      <div className="mb-3 flex items-center gap-2">
        <h2 id="home-needs" className="text-title-2">
          {t('title')}
        </h2>
        {needs.total > 0 && (
          <span data-testid="needs-total">
            <CountBadge
              count={needs.total}
              tone="accent"
              label={t('total', { count: needs.total })}
            />
          </span>
        )}
      </div>
      {rows.length === 0 ? (
        <Card>
          <EmptyState
            compact
            illustration="inbox"
            title={t('emptyTitle')}
            description={t('emptyBody')}
          />
        </Card>
      ) : (
        <Card padding="none">
          <Stagger as="ul" className="divide-y divide-border">
            {rows.map((row) => (
              <NeedRowLink key={row.id} row={row} urgent={needs.now.includes(row)} />
            ))}
          </Stagger>
        </Card>
      )}
    </section>
  );
}

function NeedRowLink({ row, urgent }: { row: Need; urgent: boolean }) {
  const t = useTranslations('home.needs');
  const tk = useTranslations('home.inbox.kinds');
  const plain = usePlainTitle();
  // Keys here are built from the row's kind: the message test checks the whole set (needs, kinds).
  const say = t as unknown as (key: string, values?: Record<string, string | number>) => string;
  const sayKind = tk as unknown as typeof say;
  const title =
    row.kind === 'approvals'
      ? sayKind(`${kindKey(row.entityType ?? '')}.needs`, { count: row.count })
      : row.kind === 'payroll_stage'
        ? say(`payroll_stage_${row.params?.action === 'pay' ? 'pay' : 'lock'}`, {
            group: row.detail ?? '',
          })
        : row.kind === 'sent_back'
          ? say('sent_back', { title: plain(row.detail ?? '') })
          : row.kind === 'timesheet_due'
            ? say('timesheet_due', {
                week: formatDate(String(row.params?.week ?? ''), 'en-IN', 'short'),
              })
            : row.kind === 'verification'
              ? say(`verification_${row.params?.work === 'close' ? 'close' : 'verify'}`, {
                  count: row.count,
                  period: `${formatDate(String(row.params?.from ?? ''), 'en-IN', 'short')} – ${formatDate(String(row.params?.to ?? ''), 'en-IN', 'short')}`,
                })
              : row.kind === 'probation'
                ? say(`probation_${row.params?.work === 'decision' ? 'decision' : 'review'}`, {
                    count: row.count,
                  })
                : say(row.kind, { count: row.count, detail: row.detail ?? '' });
  const when = row.overdue
    ? t('overdue')
    : row.dueOn && row.kind !== 'approvals'
      ? t('due', { date: formatDate(row.dueOn.slice(0, 10), 'en-IN', 'short') })
      : null;
  return (
    <Link
      href={row.href}
      data-testid={`need-${row.kind}`}
      className="group flex min-h-16 items-center gap-4 px-5 py-4 transition-colors hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
    >
      <span
        className={cn(
          'grid size-10 shrink-0 place-items-center rounded-card [&_svg]:size-5',
          urgent ? 'bg-warning-soft text-warning-ink' : 'bg-accent-soft text-accent',
        )}
      >
        {ICONS[row.kind]}
      </span>
      <span className="min-w-0 flex-1">
        {/* The icon's colour is not the only thing that says this one is for now. */}
        {urgent && !row.overdue && <span className="sr-only">{t('now')} </span>}
        <span className="block text-body font-medium">{title}</span>
        {when && (
          <span
            className={cn(
              'flex items-center gap-1 text-callout',
              row.overdue ? 'text-warning-ink' : 'text-text-2',
            )}
          >
            <CalendarClock aria-hidden="true" className="size-3.5" />
            {when}
          </span>
        )}
      </span>
      <ChevronRight
        aria-hidden="true"
        className="size-4 text-text-3 transition-transform group-hover:translate-x-0.5"
      />
    </Link>
  );
}

/** The list's place while its rows are still arriving. */
export function NeedsSkeleton({ label }: { label: string }) {
  const t = useTranslations('home.needs');
  return (
    <section aria-labelledby="home-needs">
      <h2 id="home-needs" className="mb-3 text-title-2">
        {t('title')}
      </h2>
      <LoadingRegion label={label}>
        <Card padding="none" className="px-5 py-2">
          <SkeletonRow />
          <SkeletonRow />
          <SkeletonRow />
        </Card>
      </LoadingRegion>
    </section>
  );
}

export function NeedsHeader() {
  const t = useTranslations('home.needs');
  return <CardHeader title={t('title')} />;
}
