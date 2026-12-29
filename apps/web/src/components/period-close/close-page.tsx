'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  CardHeader,
  ConfirmDialog,
  DatePicker,
  Dialog,
  DialogContent,
  EmptyState,
  Field,
  Page,
  PageHeader,
  Select,
  Skeleton,
  Textarea,
  formatMonth,
  toast,
} from '@solarhr/ui';
import { CheckCircle2, ChevronDown, ChevronUp, Lock, Unlock } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { AttendanceSectionNav } from '../attendance/section-nav';
import { ApprovalCard, ApprovalDecisionBar, type ApprovalTexts } from '../hiring/approval-card';
import {
  formatDay,
  useCloseAccess,
  useErrorText,
  usePeriodLabel,
  type CheckRow,
  type ChecksView,
  type CloseRequest,
} from './hooks';
import { PayrollRunLinks } from '../payroll-run/period-link';
import { LoadError } from '../load-error';
import { useOrgToday } from '../org-today';
import { PeriodNav } from './period-nav';
import { PeriodStatusBadge } from './period-picker';

/** Pre-close checks listed plainly, the close (prepared by one person, approved by another), and reopening. */
export function ClosePage({ periodId }: { periodId: string }) {
  const t = useTranslations('periodClose.close');
  const label = usePeriodLabel();
  const errorText = useErrorText();
  const checks = trpc.periodClose.checks.get.useQuery({ periodId }, { retry: false });
  const requests = trpc.periodClose.close.requests.useQuery({ periodId }, { retry: false });
  const data = checks.data;
  return (
    <Page>
      <PageHeader
        back={{ href: '/staff/attendance/periods', label: t('back') }}
        title={data ? t('title') : t('title')}
        subtitle={undefined}
        meta={data ? <PeriodStatusBadge status={data.status} /> : undefined}
        tabs={<AttendanceSectionNav inHeader />}
      />
      <PeriodNav periodId={periodId} />
      {checks.isLoading && <Skeleton className="h-80" rounded="card" />}
      {checks.isError && <LoadError query={checks} title={errorText(checks.error)} />}
      {requests.isError && <LoadError query={requests} title={errorText(requests.error)} />}
      {data && (
        <Body
          periodId={periodId}
          checks={data}
          requests={requests.data ?? []}
          periodLabel={label}
        />
      )}
    </Page>
  );
}

const CLOSE_TEXTS_KEYS = ['close', 'reopen'] as const;

function Body({
  periodId,
  checks,
  requests,
}: {
  periodId: string;
  checks: ChecksView;
  requests: CloseRequest[];
  periodLabel: (from: string, to: string) => string;
}) {
  const t = useTranslations('periodClose.close');
  const locale = useLocale();
  const access = useCloseAccess();
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const [preparing, setPreparing] = useState(false);
  const [note, setNote] = useState('');
  const [converting, setConverting] = useState(false);
  const [reopening, setReopening] = useState(false);
  const refresh = () => void utils.periodClose.invalidate();
  const onError = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });
  const prepare = trpc.periodClose.close.prepare.useMutation({
    onSuccess: () => {
      setPreparing(false);
      setNote('');
      toast({ title: t('preparedToast'), tone: 'positive' });
      refresh();
    },
    onError: (e) => {
      setPreparing(false);
      onError(e);
    },
  });
  const start = trpc.periodClose.periods.start.useMutation({ onSuccess: refresh, onError });
  const open = requests.find((r) => r.status === 'pending' || r.status === 'sent_back');
  const closed = checks.status === 'closed';
  const absences = checks.checks.find((c) => c.key === 'absences_unresolved')?.count ?? 0;
  const approvalTexts = (kind: 'close' | 'reopen'): ApprovalTexts => ({
    makerCannotApprove: t(`approval.${kind}.makerCannotApprove`),
    rejectTitle: t(`approval.${kind}.rejectTitle`),
    rejectBody: t(`approval.${kind}.rejectBody`),
    sendBackTitle: t(`approval.${kind}.sendBackTitle`),
    sendBackBody: t(`approval.${kind}.sendBackBody`),
  });
  void CLOSE_TEXTS_KEYS;
  return (
    <div className="flex flex-col gap-6">
      {closed ? (
        <Banner tone="positive" title={t('closedTitle')}>
          {t('closedText')}
        </Banner>
      ) : checks.canPrepare ? (
        <Banner tone="positive" title={t('readyTitle')}>
          {t('readyText')}
        </Banner>
      ) : (
        <Banner tone="warning" title={t('blockedTitle', { count: checks.blocking })}>
          {t('blockedText')}
        </Banner>
      )}

      <div className="flex flex-wrap items-center gap-2" data-testid="close-actions">
        {!closed && checks.status === 'open' && checks.ended && access.prepare && (
          <Button onClick={() => start.mutate({ periodId })} loading={start.isPending}>
            {t('startVerification')}
          </Button>
        )}
        {!closed && access.prepare && absences > 0 && (
          <Button onClick={() => setConverting(true)} data-testid="convert-absences">
            {t('convertAbsences', { count: absences })}
          </Button>
        )}
        {!closed && access.prepare && !open && (
          <Button
            variant="primary"
            leading={<Lock />}
            disabled={!checks.canPrepare}
            onClick={() => setPreparing(true)}
            data-testid="prepare-close"
          >
            {t('prepare')}
          </Button>
        )}
        {closed && access.reopen && !open && (
          <Button
            leading={<Unlock />}
            onClick={() => setReopening(true)}
            data-testid="request-reopen"
          >
            {t('reopen')}
          </Button>
        )}
      </div>

      {open && (
        <section
          aria-labelledby="request-heading"
          className="flex flex-col gap-3"
          data-testid="close-request"
        >
          <h2 id="request-heading" className="text-title-2">
            {open.kind === 'close' ? t('requestCloseHeading') : t('requestReopenHeading')}
          </h2>
          {open.reason && <p className="text-callout text-text-2">{open.reason}</p>}
          {open.approvalRequestId ? (
            <>
              <ApprovalCard
                requestId={open.approvalRequestId}
                texts={approvalTexts(open.kind as 'close' | 'reopen')}
              />
              <div className="flex flex-wrap items-center gap-2" data-testid="close-decision">
                <ApprovalDecisionBar
                  requestId={open.approvalRequestId}
                  onDecided={refresh}
                  texts={approvalTexts(open.kind as 'close' | 'reopen')}
                />
              </div>
            </>
          ) : null}
        </section>
      )}

      {!closed && (
        <section aria-labelledby="checks-heading" className="flex flex-col gap-3">
          <h2 id="checks-heading" className="text-title-2">
            {t('checksHeading')}
          </h2>
          <ul className="flex flex-col gap-3" data-testid="checks">
            {checks.checks.map((check) => (
              <CheckCard key={check.key} check={check} locale={locale} />
            ))}
          </ul>
        </section>
      )}

      {closed && <ClosedPanel periodId={periodId} />}

      <ConfirmDialog
        open={preparing}
        onOpenChange={setPreparing}
        title={t('prepareTitle')}
        description={t('prepareText')}
        confirmLabel={t('prepareAction')}
        onConfirm={() =>
          prepare.mutate({ periodId, ...(note.trim() ? { note: note.trim() } : {}) })
        }
      />
      {converting && (
        <ConvertDialog periodId={periodId} count={absences} onClose={() => setConverting(false)} />
      )}
      {reopening && <ReopenDialog periodId={periodId} onClose={() => setReopening(false)} />}
    </div>
  );
}

/** Checks whose items say what is wrong in a word (the others only list who). */
const WORDED = new Set([
  'absences_unresolved',
  'requests_pending',
  'missing_punches',
  'joined_or_left',
  'duty_waiting',
  'claim_missing',
  'approved_uncounted',
  'register_unverified',
  'rest_day_overdue',
  'earlier_period_open',
  'leaver_extra_owed',
  'overtime_uncomputed',
  'proposal_unanswered',
]);

function CheckCard({ check, locale }: { check: CheckRow; locale: string }) {
  const t = useTranslations('periodClose.close');
  // A check another module adds brings its own words.
  const own = useTranslations();
  const words = (part: 'title' | 'text') =>
    check.messageKey
      ? own(`${check.messageKey}.${part}` as never)
      : t(`check.${check.key}.${part}` as never);
  const [expanded, setExpanded] = useState(false);
  const clear = check.count === 0;
  return (
    <li>
      <Card padding="md" data-testid="check" data-key={check.key} data-count={check.count}>
        <div className="flex flex-wrap items-center gap-3">
          <div className="min-w-0 flex-1">
            <p className="text-headline">{words('title')}</p>
            <p className="text-callout text-text-2">{words('text')}</p>
          </div>
          <Badge
            tone={clear ? 'positive' : check.blocking ? 'negative' : 'neutral'}
            icon={clear ? <CheckCircle2 /> : undefined}
          >
            {clear ? t('clear') : t('items', { count: check.count })}
          </Badge>
          {check.count > 0 && (
            <Button
              size="sm"
              variant="ghost"
              aria-expanded={expanded}
              leading={expanded ? <ChevronUp /> : <ChevronDown />}
              onClick={() => setExpanded((v) => !v)}
            >
              {expanded ? t('hide') : t('show')}
            </Button>
          )}
        </div>
        {expanded && check.key !== 'not_ended' && (
          <ul className="mt-3 divide-y divide-border rounded-control border border-border">
            {check.items.map((item, i) => (
              <li
                key={`${item.personId}-${item.date}-${i}`}
                className="flex flex-wrap gap-x-3 px-3 py-2 text-callout"
              >
                <span className="font-medium">{item.personName}</span>
                {item.date && (
                  <span className="num text-text-2">{formatDay(item.date, locale)}</span>
                )}
                {item.kind === 'source_failed' && (
                  <span className="text-text-2">{t('sourceFailed')}</span>
                )}
                {WORDED.has(check.key) && (
                  <span className="text-text-2">
                    {t(
                      `itemKind.${item.kind}` as never,
                      (item.month ? { month: formatMonth(item.month, locale, true) } : {}) as never,
                    )}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </li>
  );
}

function ConvertDialog({
  periodId,
  count,
  onClose,
}: {
  periodId: string;
  count: number;
  onClose: () => void;
}) {
  const t = useTranslations('periodClose.close');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const [reason, setReason] = useState(t('convertDefaultReason'));
  const convert = trpc.periodClose.checks.convertAbsences.useMutation({
    onSuccess: (r) => {
      toast({
        title: t('convertedToast', { count: r.converted }),
        tone: r.failed > 0 ? 'warning' : 'positive',
      });
      void utils.periodClose.invalidate();
      onClose();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={t('convertTitle', { count })}
        description={t('convertText')}
        size="sm"
        footer={
          <>
            <Button onClick={onClose}>{t('cancel')}</Button>
            <Button
              variant="primary"
              loading={convert.isPending}
              disabled={reason.trim().length < 5}
              onClick={() => convert.mutate({ periodId, reason: reason.trim() })}
            >
              {t('convertAction')}
            </Button>
          </>
        }
      >
        <Field label={t('reasonLabel')}>
          <Textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            rows={3}
            maxLength={500}
          />
        </Field>
      </DialogContent>
    </Dialog>
  );
}

function ReopenDialog({ periodId, onClose }: { periodId: string; onClose: () => void }) {
  const t = useTranslations('periodClose.close');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const [reason, setReason] = useState('');
  const reopen = trpc.periodClose.close.reopen.useMutation({
    onSuccess: () => {
      toast({ title: t('reopenSentToast'), tone: 'positive' });
      void utils.periodClose.invalidate();
      onClose();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={t('reopenTitle')}
        description={t('reopenText')}
        size="sm"
        footer={
          <>
            <Button onClick={onClose}>{t('cancel')}</Button>
            <Button
              variant="primary"
              loading={reopen.isPending}
              disabled={reason.trim().length < 5}
              onClick={() => reopen.mutate({ periodId, reason: reason.trim() })}
            >
              {t('reopenAction')}
            </Button>
          </>
        }
      >
        <Field label={t('reasonLabel')} hint={t('reopenHint')}>
          <Textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            rows={3}
            maxLength={500}
          />
        </Field>
      </DialogContent>
    </Dialog>
  );
}

/** After close: the versions, whether payroll used them, and corrections raised since. */
function ClosedPanel({ periodId }: { periodId: string }) {
  const t = useTranslations('periodClose.close');
  const access = useCloseAccess();
  const locale = useLocale();
  const versions = trpc.periodClose.register.versions.useQuery(
    { periodId },
    { enabled: access.snapshot, retry: false },
  );
  const adjustments = trpc.periodClose.adjustments.list.useQuery(
    { periodId },
    { enabled: access.adjustments, retry: false },
  );
  const [raising, setRaising] = useState(false);
  return (
    <div className="flex flex-col gap-6">
      <PayrollRunLinks periodId={periodId} />
      {versions.isError && <LoadError query={versions} />}
      {versions.data && versions.data.length > 0 && (
        <section aria-labelledby="versions-heading" className="flex flex-col gap-3">
          <h2 id="versions-heading" className="text-title-2">
            {t('versionsHeading')}
          </h2>
          <ul className="flex flex-col gap-2" data-testid="versions">
            {versions.data.map((v) => (
              <li key={v.version}>
                <Card padding="sm" className="flex flex-wrap items-center gap-3">
                  <span className="text-headline">{t('version', { n: v.version })}</span>
                  <span className="text-callout text-text-2">
                    {t('versionPeople', { count: v.people })} ·{' '}
                    {formatDay(v.closedAt.slice(0, 10), locale)}
                  </span>
                  <Badge tone={v.used ? 'accent' : 'neutral'} icon={false}>
                    {v.used ? t('usedByPayroll') : t('notUsed')}
                  </Badge>
                </Card>
              </li>
            ))}
          </ul>
        </section>
      )}
      {access.adjustments && (
        <section aria-labelledby="adjustments-heading" className="flex flex-col gap-3">
          <CardHeader
            title={<span id="adjustments-heading">{t('adjustmentsHeading')}</span>}
            subtitle={t('adjustmentsText')}
            action={
              access.adjustmentRequest ? (
                <Button onClick={() => setRaising(true)} data-testid="raise-late-lop">
                  {t('raiseLateLop')}
                </Button>
              ) : undefined
            }
          />
          {adjustments.isError && <LoadError query={adjustments} />}
          {adjustments.data && adjustments.data.length === 0 && (
            <EmptyState
              illustration="documents"
              title={t('noAdjustmentsTitle')}
              description={t('noAdjustmentsText')}
            />
          )}
          <ul className="flex flex-col gap-2" data-testid="adjustments">
            {(adjustments.data ?? []).map((a) => (
              <li key={a.id}>
                <Card padding="sm" className="flex flex-wrap items-center gap-3">
                  <span className="font-medium">{a.personName}</span>
                  <span className="num text-callout text-text-2">
                    {formatDay(a.workDate, locale)}
                  </span>
                  <span className="text-callout text-text-2">
                    {t('adjustmentDays', { days: a.milliDays / 1000 })}
                  </span>
                  <Badge
                    tone={
                      a.status === 'approved'
                        ? 'positive'
                        : a.status === 'pending'
                          ? 'accent'
                          : 'neutral'
                    }
                  >
                    {t(`adjustmentStatus.${a.status as 'pending'}`)}
                  </Badge>
                  {a.effectiveOn && (
                    <span className="text-callout text-text-2">
                      {t('countsFrom', { date: formatDay(a.effectiveOn, locale) })}
                    </span>
                  )}
                </Card>
              </li>
            ))}
          </ul>
        </section>
      )}
      {raising && <LateLopDialog periodId={periodId} onClose={() => setRaising(false)} />}
    </div>
  );
}

function LateLopDialog({ periodId, onClose }: { periodId: string; onClose: () => void }) {
  const t = useTranslations('periodClose.close');
  const errorText = useErrorText();
  const orgToday = useOrgToday();
  const utils = trpc.useUtils();
  const register = trpc.periodClose.register.get.useQuery({ periodId }, { retry: false });
  const [person, setPerson] = useState('');
  const [date, setDate] = useState('');
  const [days, setDays] = useState<'500' | '1000'>('1000');
  const [reason, setReason] = useState('');
  const raise = trpc.periodClose.adjustments.request.useMutation({
    onSuccess: () => {
      toast({ title: t('lateSentToast'), tone: 'positive' });
      void utils.periodClose.invalidate();
      onClose();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={t('lateTitle')}
        description={t('lateText')}
        size="md"
        footer={
          <>
            <Button onClick={onClose}>{t('cancel')}</Button>
            <Button
              variant="primary"
              loading={raise.isPending}
              disabled={!person || !date || reason.trim().length < 5}
              onClick={() =>
                raise.mutate({
                  personId: person,
                  workDate: date,
                  milliDays: Number(days) as 500 | 1000,
                  reason: reason.trim(),
                })
              }
            >
              {t('lateAction')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Field label={t('latePerson')}>
            <Select
              value={person}
              onValueChange={setPerson}
              aria-label={t('latePerson')}
              placeholder={t('latePersonPlaceholder')}
              options={(register.data?.people ?? []).map((p) => ({
                value: p.personId,
                label: p.personName,
              }))}
            />
          </Field>
          <Field label={t('lateDate')} hint={t('lateDateHint')}>
            <DatePicker
              value={date || null}
              onValueChange={(d) => setDate(d ?? '')}
              today={orgToday}
            />
          </Field>
          <Field label={t('lateDays')}>
            <Select
              value={days}
              onValueChange={(v) => setDays(v as '500' | '1000')}
              aria-label={t('lateDays')}
              options={[
                { value: '1000', label: t('fullDay') },
                { value: '500', label: t('halfDay') },
              ]}
            />
          </Field>
          <Field label={t('reasonLabel')}>
            <Textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={3}
              maxLength={500}
            />
          </Field>
        </div>
      </DialogContent>
    </Dialog>
  );
}
