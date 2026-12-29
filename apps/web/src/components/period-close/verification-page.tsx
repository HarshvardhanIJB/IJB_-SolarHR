'use client';

import {
  Avatar,
  Badge,
  Banner,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  FadeRise,
  Page,
  PageHeader,
  ProgressRing,
  Skeleton,
  Stagger,
  StatTile,
  toast,
} from '@solarhr/ui';
import { Check, Eye, MessageSquareWarning } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { AttendanceSectionNav } from '../attendance/section-nav';
import {
  GROUP_TONE,
  MEMBER_TONE,
  formatDay,
  useCloseAccess,
  useErrorText,
  usePeriodChoice,
  usePeriodLabel,
  type MemberView,
  type TeamView,
} from './hooks';
import { LoadError } from '../load-error';
import { PeriodPicker, PeriodStatusBadge } from './period-picker';
import { PersonDaysSheet } from './person-days-sheet';

/** "My team to confirm" (ATT-06): direct reports with a summary each and everything unresolved, then sign off. */
export function VerificationPage() {
  const t = useTranslations('periodClose.verification');
  const access = useCloseAccess();
  const choice = usePeriodChoice();
  const label = usePeriodLabel();
  const errorText = useErrorText();
  const period = choice.period;
  const team = trpc.periodClose.team.get.useQuery(
    { periodId: period?.id ?? '00000000-0000-4000-8000-000000000000' },
    { enabled: period !== null && access.verifyTeam, retry: false },
  );
  const noAccess = access.ready && !access.verifyTeam;

  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={
          period
            ? [label(period.from, period.to), choice.company].filter(Boolean).join(' · ')
            : t('subtitle')
        }
        meta={period ? <PeriodStatusBadge status={period.status} /> : undefined}
        actions={
          choice.periods.length > 0 ? (
            <PeriodPicker
              periods={choice.periods}
              value={period?.id ?? null}
              onChange={choice.choose}
            />
          ) : undefined
        }
        tabs={<AttendanceSectionNav inHeader />}
      />
      {noAccess && (
        <EmptyState
          illustration="people"
          title={t('noAccessTitle')}
          description={t('noAccessText')}
        />
      )}
      {!noAccess && choice.isError && <LoadError query={choice} title={errorText(choice.error)} />}
      {!noAccess && !choice.loading && !choice.isError && choice.periods.length === 0 && (
        <EmptyState
          illustration="calendar"
          title={t('noPeriodsTitle')}
          description={t('noPeriodsText')}
        />
      )}
      {!noAccess && (choice.loading || team.isLoading) && (
        <Skeleton className="h-64" rounded="card" />
      )}
      {team.isError && <LoadError query={team} title={errorText(team.error)} />}
      {team.data && period && <TeamBody data={team.data} periodId={period.id} />}
    </Page>
  );
}

function TeamBody({ data, periodId }: { data: TeamView; periodId: string }) {
  const t = useTranslations('periodClose.verification');
  const locale = useLocale();
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const [open, setOpen] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const signOff = trpc.periodClose.team.signOff.useMutation({
    onSuccess: (result) => {
      setConfirming(false);
      toast({ title: t('signedOffToast', { count: result.covered }), tone: 'positive' });
      void utils.periodClose.invalidate();
    },
    onError: (error) => {
      setConfirming(false);
      toast({ title: errorText(error), tone: 'negative' });
    },
  });
  const group = data.group;
  const pending = data.members.filter((m) => m.state !== 'confirmed');
  const issueTotal = data.members.reduce((n, m) => n + m.issues.length, 0);
  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4" data-testid="verification-summary">
        <StatTile label={t('people')} value={group?.total ?? 0} />
        <StatTile label={t('confirmed')} value={group?.confirmed ?? 0} />
        <StatTile label={t('toConfirm')} value={(group?.unconfirmed ?? 0) + (group?.stale ?? 0)} />
        <StatTile label={t('unresolved')} value={issueTotal} />
      </div>

      {data.blocked === 'not_ended' && (
        <Banner tone="info" title={t('notEndedTitle')}>
          {t('notEndedText', { date: formatDay(data.period.to, locale) })}
        </Banner>
      )}
      {data.blocked === 'closed' && (
        <Banner tone="positive" title={t('closedTitle')}>
          {t('closedText')}
        </Banner>
      )}
      {data.blocked === 'waiting_for_below' && (
        <Banner tone="warning" title={t('waitingTitle')}>
          {t('waitingText')}
        </Banner>
      )}
      {data.blocked === 'nothing_to_confirm' && (
        <Banner tone="positive" title={t('doneTitle')}>
          {t('doneText')}
        </Banner>
      )}
      {data.confirmer.name && (
        <p className="text-callout text-text-2">
          {t('confirmedBy', { name: data.confirmer.name })}
        </p>
      )}
      {data.confirmer.hr && <p className="text-callout text-text-2">{t('confirmedByHr')}</p>}

      {data.members.length === 0 ? (
        <EmptyState illustration="people" title={t('noTeamTitle')} description={t('noTeamText')} />
      ) : (
        <section aria-labelledby="team-heading" className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 id="team-heading" className="text-title-2">
              {t('teamHeading')}
            </h2>
            {data.canSign && (
              <Button
                variant="primary"
                leading={<Check />}
                onClick={() => setConfirming(true)}
                data-testid="sign-off"
              >
                {t('signOff', { count: pending.length })}
              </Button>
            )}
          </div>
          <Stagger as="ul" className="flex flex-col gap-3" itemClassName="list-none">
            {data.members.map((member) => (
              <MemberCard
                key={member.personId}
                member={member}
                onOpen={() => setOpen(member.personId)}
              />
            ))}
          </Stagger>
        </section>
      )}

      {data.below.length > 0 && (
        <section
          aria-labelledby="below-heading"
          className="flex flex-col gap-3"
          data-testid="level-below"
        >
          <div>
            <h2 id="below-heading" className="text-title-2">
              {t('belowHeading')}
            </h2>
            <p className="text-callout text-text-2">{t('belowText')}</p>
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            {data.below.map((g) => (
              <FadeRise key={g.key}>
                <Card padding="md" data-testid="below-group">
                  <div className="flex flex-wrap items-center gap-3">
                    <ProgressRing
                      value={g.total === 0 ? 0 : g.confirmed / g.total}
                      size={48}
                      stroke={5}
                      label={t('progressLabel', { name: g.managerName ?? '' })}
                      tone={g.state === 'confirmed' ? 'positive' : 'accent'}
                    />
                    <div className="min-w-40 flex-1">
                      <p className="truncate text-headline">{g.managerName}</p>
                      <p className="num text-callout text-text-2">
                        {t('confirmedOf', { done: g.confirmed, total: g.total })}
                      </p>
                    </div>
                    <Badge tone={GROUP_TONE[g.state]}>{t(`group.${g.state}`)}</Badge>
                  </div>
                  {g.signedAt && (
                    <p className="mt-2 text-callout text-text-2">
                      {g.onBehalf ? t('signedByHr') : t('signedBy', { name: g.signedByName ?? '' })}
                    </p>
                  )}
                </Card>
              </FadeRise>
            ))}
          </div>
        </section>
      )}

      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t('confirmTitle', { count: pending.length })}
        description={t('confirmText', { unresolved: issueTotal })}
        confirmLabel={t('confirmAction')}
        onConfirm={() => signOff.mutate({ periodId })}
      />
      {open && (
        <PersonDaysSheet
          periodId={periodId}
          personId={open}
          canSendBack={data.blocked !== 'closed'}
          onClose={() => setOpen(null)}
        />
      )}
    </div>
  );
}

function MemberCard({ member, onOpen }: { member: MemberView; onOpen: () => void }) {
  const t = useTranslations('periodClose.verification');
  const ti = useTranslations('periodClose.days');
  const locale = useLocale();
  const s = member.summary;
  const chips: { key: string; label: string; value: string }[] = [
    { key: 'present', label: t('sum.present'), value: String(s.present) },
    ...(s.leaveDays > 0
      ? [{ key: 'leave', label: t('sum.leave'), value: String(s.leaveDays) }]
      : []),
    { key: 'off', label: t('sum.off'), value: String(s.weeklyOffs + s.holidays) },
    ...(s.absent > 0 ? [{ key: 'absent', label: t('sum.absent'), value: String(s.absent) }] : []),
    ...(s.halfDays > 0 ? [{ key: 'half', label: t('sum.half'), value: String(s.halfDays) }] : []),
    ...(s.lateMarks > 0 ? [{ key: 'late', label: t('sum.late'), value: String(s.lateMarks) }] : []),
    ...(s.overtimeMinutes > 0
      ? [
          {
            key: 'overtime',
            label: t('sum.overtime'),
            value: `${Math.floor(s.overtimeMinutes / 60)}h ${s.overtimeMinutes % 60}m`,
          },
        ]
      : []),
  ];
  return (
    <Card
      padding="md"
      data-testid="member-card"
      data-state={member.state}
      data-name={member.fullName}
    >
      <div className="flex flex-wrap items-start gap-3">
        <Avatar name={member.fullName} size="lg" decorative />
        <div className="min-w-56 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-headline">{member.fullName}</p>
            <Badge tone={MEMBER_TONE[member.state]}>{t(`member.${member.state}`)}</Badge>
            {member.sentBack && <Badge tone="warning">{t('sentBack')}</Badge>}
            {member.joined && (
              <Badge tone="neutral" icon={false}>
                {t('joined')}
              </Badge>
            )}
            {member.left && (
              <Badge tone="neutral" icon={false}>
                {t('left')}
              </Badge>
            )}
          </div>
          <p className="text-callout text-text-2">
            {[member.employeeCode, member.title, member.department].filter(Boolean).join(' · ')}
          </p>
          <dl className="mt-3 flex flex-wrap gap-x-5 gap-y-1">
            {chips.map((chip) => (
              <div key={chip.key} className="flex items-baseline gap-1.5">
                <dt className="text-callout text-text-2">{chip.label}</dt>
                <dd className="num text-callout font-medium">{chip.value}</dd>
              </div>
            ))}
          </dl>
          {s.leaveByType.length > 0 && (
            <p className="mt-1 text-callout text-text-2">
              {s.leaveByType.map((l) => `${l.name} ${l.milliDays / 1000}`).join(' · ')}
            </p>
          )}
          {member.issues.length > 0 && (
            <ul className="mt-3 flex flex-col gap-1" data-testid="member-issues">
              {member.issues.map((i, n) => (
                <li
                  key={`${i.kind}-${i.date}-${n}`}
                  className="flex items-start gap-2 text-callout text-negative-ink"
                >
                  <MessageSquareWarning aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                  <span>
                    {i.kind === 'leave_request'
                      ? ti(`issueLong.${i.kind}`, {
                          date: i.detail
                            ? i.detail
                                .split('..')
                                .map((d) => formatDay(d, locale))
                                .join(' – ')
                            : '',
                        })
                      : ti(`issueLong.${i.kind}`, {
                          date: i.date ? formatDay(i.date, locale) : '',
                        })}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
        <Button size="sm" leading={<Eye />} onClick={onOpen}>
          {t('openDays')}
        </Button>
      </div>
    </Card>
  );
}
