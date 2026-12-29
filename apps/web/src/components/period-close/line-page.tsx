'use client';

import {
  Avatar,
  Badge,
  Banner,
  Button,
  Card,
  Dialog,
  DialogContent,
  EmptyState,
  Field,
  Page,
  PageHeader,
  ProgressRing,
  Skeleton,
  Stepper,
  StatTile,
  Textarea,
  FadeRise,
  CountUp,
  toast,
} from '@solarhr/ui';
import { AlertTriangle, Check, Clock, UserCheck } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { AttendanceSectionNav } from '../attendance/section-nav';
import {
  GROUP_TONE,
  formatDay,
  useCloseAccess,
  useErrorText,
  usePeriodLabel,
  type GroupView,
  type LineView,
} from './hooks';
import { LoadError } from '../load-error';
import { PeriodNav } from './period-nav';
import { PeriodStatusBadge } from './period-picker';

const STEP_OF = { open: 0, verification: 1, reopened: 1, ready: 2, closed: 3 } as const;

/**
 * The whole reporting line of a period: who has confirmed, who has not, and where it is stuck. Each
 * manager is a card in a tree that follows the line down from HR; a card shows how many of their people
 * are confirmed, what it is waiting for, and (for HR) lets the line be unstuck on a manager's behalf.
 */
export function LinePage({ periodId }: { periodId: string }) {
  const t = useTranslations('periodClose.line');
  const label = usePeriodLabel();
  const access = useCloseAccess();
  const errorText = useErrorText();
  const line = trpc.periodClose.line.get.useQuery({ periodId }, { retry: false });
  const data = line.data;
  return (
    <Page>
      <PageHeader
        back={{ href: '/staff/attendance/periods', label: t('back') }}
        title={data ? label(data.period.from, data.period.to) : t('title')}
        subtitle={t('subtitle')}
        meta={data ? <PeriodStatusBadge status={data.period.status} /> : undefined}
        tabs={<AttendanceSectionNav inHeader />}
      />
      <PeriodNav periodId={periodId} />
      {line.isLoading && <Skeleton className="h-80" rounded="card" />}
      {line.isError && <LoadError query={line} title={errorText(line.error)} />}
      {data && <LineBody data={data} canActForOthers={access.behalf} />}
    </Page>
  );
}

function LineBody({ data, canActForOthers }: { data: LineView; canActForOthers: boolean }) {
  const t = useTranslations('periodClose.line');
  const tp = useTranslations('periodClose.period');
  const locale = useLocale();
  const byKey = useMemo(() => new Map(data.groups.map((g) => [g.key, g])), [data.groups]);
  const root = data.groups.find((g) => g.parentKey === null);
  const done = data.totals.confirmed;
  const total = data.totals.people;
  const stuckNames = data.stuckAt
    .map((k) => byKey.get(k))
    .filter((g): g is GroupView => g !== undefined)
    .map((g) => g.managerName ?? t('hr'));
  const step = STEP_OF[data.period.status];
  return (
    <div className="flex flex-col gap-6">
      <Card padding="lg" data-testid="line-hero">
        <div className="flex flex-wrap items-center gap-6">
          <ProgressRing
            value={total === 0 ? 0 : done / total}
            size={96}
            stroke={8}
            tone={data.allConfirmed ? 'positive' : 'accent'}
            label={t('progressLabel')}
          >
            <span className="num text-title-2">
              <CountUp
                value={total === 0 ? 0 : Math.round((done / total) * 100)}
                format={(n) => `${n}%`}
              />
            </span>
          </ProgressRing>
          <div className="min-w-0 flex-1">
            <h2 className="text-title-2">
              {data.allConfirmed ? t('allConfirmed') : t('confirmedOf', { done, total })}
            </h2>
            <p className="mt-1 text-callout text-text-2" data-testid="line-status-text">
              {data.allConfirmed
                ? t('readyText')
                : stuckNames.length > 0
                  ? t('stuckAt', { names: stuckNames.join(', '), count: stuckNames.length })
                  : t('waitingOnLevels')}
            </p>
            <p className="mt-2 text-callout" data-testid="cutoff">
              <Badge
                tone={data.overdue ? 'negative' : data.daysToCutOff <= 1 ? 'warning' : 'neutral'}
              >
                {data.daysToCutOff >= 0
                  ? t('cutOffIn', {
                      date: formatDay(data.period.cutOffDate, locale),
                      days: data.daysToCutOff,
                    })
                  : t('overdue', {
                      date: formatDay(data.period.cutOffDate, locale),
                      days: -data.daysToCutOff,
                    })}
              </Badge>
            </p>
          </div>
        </div>
        <Stepper
          className="mt-6"
          label={t('stepsLabel')}
          current={step}
          steps={(['open', 'verification', 'ready', 'closed'] as const).map((id) => ({
            id,
            label: tp(`status.${id}`),
          }))}
        />
      </Card>

      {data.period.status === 'reopened' && (
        <Banner tone="warning" title={t('reopenedTitle')}>
          {t('reopenedText')}
        </Banner>
      )}

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <StatTile label={t('people')} value={total} />
        <StatTile label={t('confirmed')} value={done} />
        <StatTile label={t('unconfirmed')} value={data.totals.unconfirmed} />
        <StatTile label={t('stale')} value={data.totals.stale} />
      </div>

      <section aria-labelledby="line-heading" className="flex flex-col gap-3">
        <div>
          <h2 id="line-heading" className="text-title-2">
            {t('lineHeading')}
          </h2>
          <p className="text-callout text-text-2">{t('lineText')}</p>
        </div>
        {!root ? (
          <EmptyState illustration="org" title={t('emptyTitle')} description={t('emptyText')} />
        ) : (
          <ul className="flex flex-col gap-3" data-testid="line-tree">
            <Node
              group={root}
              byKey={byKey}
              periodId={data.period.id}
              depth={0}
              canActForOthers={canActForOthers}
              stuck={new Set(data.stuckAt)}
            />
          </ul>
        )}
      </section>
    </div>
  );
}

function StateIcon({ state }: { state: 'confirmed' | 'stale' | 'unconfirmed' }) {
  if (state === 'confirmed') return <Check aria-hidden="true" className="size-3.5 text-positive" />;
  if (state === 'stale')
    return <AlertTriangle aria-hidden="true" className="size-3.5 text-warning" />;
  return <Clock aria-hidden="true" className="size-3.5 text-text-3" />;
}

function Node({
  group,
  byKey,
  periodId,
  depth,
  canActForOthers,
  stuck,
}: {
  group: GroupView;
  byKey: ReadonlyMap<string, GroupView>;
  periodId: string;
  depth: number;
  canActForOthers: boolean;
  stuck: ReadonlySet<string>;
}) {
  const t = useTranslations('periodClose.line');
  const tv = useTranslations('periodClose.verification');
  const locale = useLocale();
  const [expanded, setExpanded] = useState(false);
  const [acting, setActing] = useState(false);
  const children = group.childKeys
    .map((k) => byKey.get(k))
    .filter((g): g is GroupView => g !== undefined);
  const isHr = group.managerPersonId === null;
  const name = isHr ? t('hr') : (group.managerName ?? '');
  const holdingUp = stuck.has(group.key);
  const blockers = group.blockedBy
    .map((k) => byKey.get(k))
    .filter((g): g is GroupView => g !== undefined)
    .map((g) => g.managerName ?? t('hr'));
  const shown = expanded ? group.members : group.members.slice(0, 4);
  const canAct = canActForOthers && group.state !== 'confirmed' && group.total > 0;
  return (
    <li
      className="relative"
      data-testid="line-node"
      data-group={group.key}
      data-state={group.state}
    >
      <FadeRise delay={Math.min(depth, 6) * 0.04}>
        <Card
          padding="md"
          className={holdingUp ? 'ring-2 ring-accent' : undefined}
          aria-label={t('nodeLabel', { name })}
        >
          <div className="flex flex-wrap items-start gap-3">
            {isHr ? (
              <span className="grid size-10 shrink-0 place-items-center rounded-full bg-accent-wash text-accent-ink">
                <UserCheck aria-hidden="true" className="size-5" />
              </span>
            ) : (
              <Avatar name={name} size="lg" decorative />
            )}
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-headline">{name}</p>
                {depth > 0 && (
                  <span className="rounded-full bg-surface-2 px-2 py-0.5 text-caption text-text-2 sm:hidden">
                    {t('level', { n: depth })}
                  </span>
                )}
                <Badge
                  tone={GROUP_TONE[group.state]}
                  icon={group.state === 'empty' ? false : undefined}
                >
                  {tv(`group.${group.state}`)}
                </Badge>
                {group.issueCount > 0 && (
                  <Badge tone="negative" icon={false}>
                    {t('issues', { count: group.issueCount })}
                  </Badge>
                )}
              </div>
              {group.managerTitle && (
                <p className="text-callout text-text-2">{group.managerTitle}</p>
              )}
              <p className="mt-1 text-callout text-text-2" data-testid="node-note">
                {group.state === 'confirmed' && group.signedAt
                  ? group.onBehalf
                    ? t('confirmedForThem', {
                        date: formatDay(group.signedAt.slice(0, 10), locale),
                      })
                    : t('confirmedOn', {
                        date: formatDay(group.signedAt.slice(0, 10), locale),
                        name: group.signedByName ?? '',
                      })
                  : holdingUp
                    ? t('holdingUp')
                    : blockers.length > 0
                      ? t('waitingFor', { names: blockers.join(', ') })
                      : group.total === 0
                        ? t('noPeople')
                        : ''}
              </p>
            </div>
            {group.total > 0 && (
              <ProgressRing
                value={group.confirmed / group.total}
                size={44}
                stroke={5}
                tone={group.state === 'confirmed' ? 'positive' : 'accent'}
                label={t('nodeProgress', { name, done: group.confirmed, total: group.total })}
              >
                <span className="num text-caption">
                  {group.confirmed}/{group.total}
                </span>
              </ProgressRing>
            )}
          </div>
          {group.members.length > 0 && (
            <ul className="mt-3 flex flex-wrap gap-1.5" aria-label={t('membersLabel', { name })}>
              {shown.map((m) => (
                <li
                  key={m.personId}
                  className="inline-flex items-center gap-1.5 rounded-full bg-surface-2 py-1 pl-2 pr-2.5 text-callout"
                  data-state={m.state}
                >
                  <StateIcon state={m.state} />
                  <span>{m.fullName}</span>
                  <span className="sr-only">{tv(`member.${m.state}`)}</span>
                </li>
              ))}
              {group.members.length > 4 && (
                <li>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setExpanded((v) => !v)}
                    aria-expanded={expanded}
                  >
                    {expanded ? t('showFewer') : t('showAll', { count: group.members.length })}
                  </Button>
                </li>
              )}
            </ul>
          )}
          {canAct && (
            <div className="mt-3">
              <Button
                size="sm"
                className="max-sm:h-auto max-sm:min-h-8 max-sm:w-full max-sm:whitespace-normal max-sm:py-1.5"
                onClick={() => setActing(true)}
                data-testid="confirm-for"
              >
                {isHr ? t('confirmHr') : t('confirmFor', { name })}
              </Button>
            </div>
          )}
        </Card>
      </FadeRise>
      {/* The staircase is for wide screens; on a phone every card keeps the full width and a level label says how deep it is. */}
      {children.length > 0 && (
        <ul className="mt-3 flex flex-col gap-3 sm:ml-6 sm:border-l sm:border-border sm:pl-6">
          {children.map((child) => (
            <Node
              key={child.key}
              group={child}
              byKey={byKey}
              periodId={periodId}
              depth={depth + 1}
              canActForOthers={canActForOthers}
              stuck={stuck}
            />
          ))}
        </ul>
      )}
      {acting && (
        <OnBehalfDialog
          periodId={periodId}
          group={group}
          name={name}
          onClose={() => setActing(false)}
        />
      )}
    </li>
  );
}

function OnBehalfDialog({
  periodId,
  group,
  name,
  onClose,
}: {
  periodId: string;
  group: GroupView;
  name: string;
  onClose: () => void;
}) {
  const t = useTranslations('periodClose.line');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const [reason, setReason] = useState('');
  const hr = group.managerPersonId === null;
  const signOff = trpc.periodClose.team.signOff.useMutation({
    onSuccess: (r) => {
      toast({ title: t('behalfToast', { count: r.covered }), tone: 'positive' });
      void utils.periodClose.invalidate();
      onClose();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={hr ? t('confirmHr') : t('behalfTitle', { name })}
        description={hr ? t('hrText') : t('behalfText', { name })}
        size="sm"
        footer={
          <>
            <Button onClick={onClose}>{t('cancel')}</Button>
            <Button
              variant="primary"
              loading={signOff.isPending}
              disabled={!hr && reason.trim().length < 5}
              onClick={() =>
                signOff.mutate({
                  periodId,
                  groupKey: group.key,
                  ...(hr ? {} : { reason: reason.trim() }),
                })
              }
            >
              {t('confirmAction')}
            </Button>
          </>
        }
      >
        {!hr && (
          <Field label={t('reasonLabel')} hint={t('reasonHint')}>
            <Textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={3}
              maxLength={500}
            />
          </Field>
        )}
      </DialogContent>
    </Dialog>
  );
}
