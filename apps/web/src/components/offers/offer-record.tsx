'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  CardHeader,
  DatePicker,
  Dialog,
  DialogContent,
  Field,
  Input,
  TabPanel,
  Tabs,
  Textarea,
  Timeline,
  formatDate,
  toast,
  type TimelineItem,
} from '@solarhr/ui';
import { Copy, Eye, FileText } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { ApprovalCard } from '../hiring/approval-card';
import { OnboardingLink } from '../onboarding/offer-link';
import {
  loose,
  stateTone,
  useApprovalTexts,
  useOffersError,
  useOrgToday,
  type OfferVersion,
  type OfferView,
} from './hooks';
import { ReasonDialog } from '../org/reason-dialog';
import { RevealDialog } from './reveal-dialog';
import { WordingReview } from './wording-review';
import { addDays } from '@solarhr/module-offers/client';
import { useUserActive } from '../../lib/user-activity';
import { LoadError } from '../load-error';

/** One line of "what changed", worded from the data the server kept (never an amount). */
function ChangeLine({ change }: { change: OfferVersion['changes'][number] }) {
  const t = loose(useTranslations('offers.changes'));
  const tt = loose(useTranslations('offers.checks'));
  if (change.field === 'wording') return <li>{t('wording')}</li>;
  if (change.direction) return <li>{t(`${change.field}.${change.direction}`)}</li>;
  if (change.field === 'exception') {
    return (
      <li>
        {t('exception', {
          from: tt.has(`exceptionKind.${change.from}`)
            ? tt(`exceptionKind.${change.from}`)
            : String(change.from),
          to: tt.has(`exceptionKind.${change.to}`)
            ? tt(`exceptionKind.${change.to}`)
            : String(change.to),
        })}
      </li>
    );
  }
  const show = (v: string | null | undefined) =>
    v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? formatDate(v) : (v ?? '—');
  return (
    <li>
      {t('plain', {
        field: t(`${change.field}.label`),
        from: show(change.from),
        to: show(change.to),
      })}
    </li>
  );
}

/** The refusals of the message service a sent offer can meet, each worded in `offers.record.messageRefused`. */
const REFUSAL_REASONS = new Set([
  'channelNotSetUp',
  'consentWithdrawn',
  'noAddress',
  'missingField',
  'tooLong',
  'sensitiveContent',
]);

/** The offer once it has been submitted: where it stands, the versions, the history and what can be done next. */

export function OfferRecord({
  offer,
  deciding,
  onEdit,
  onChanged,
}: {
  offer: OfferView;
  /** The viewer is the one asked to decide on it now. */
  deciding: boolean;
  onEdit: () => void;
  onChanged: () => void;
}) {
  const t = useTranslations('offers.record');
  const ts = loose(useTranslations('offers.state'));
  const tv = loose(useTranslations('offers.versionStatus'));
  const tc = loose(useTranslations('offers.checks'));
  const te = loose(useTranslations('offers.events'));
  const tr = loose(useTranslations('offers.record.messageRefused'));
  const errorText = useOffersError();
  const approvalTexts = useApprovalTexts();
  const utils = trpc.useUtils();
  const [dialog, setDialog] = useState<'reveal' | 'withdraw' | 'appointment' | 'extend' | null>(
    null,
  );
  const today = useOrgToday();
  const [extendTo, setExtendTo] = useState<string | null>(null);
  const [extendReason, setExtendReason] = useState('');
  const [revealVersion, setRevealVersion] = useState(offer.currentVersionNo);
  const [employeeCode, setEmployeeCode] = useState('');
  const [reportingTo, setReportingTo] = useState('');

  const current = offer.versions[0]!;
  const done = (message: string) => {
    toast({ title: message, tone: 'positive' });
    void utils.offers.invalidate();
    onChanged();
  };
  const fail = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });

  const send = trpc.offers.send.useMutation({
    onSuccess: (r) => {
      if (r.email === 'sent' || r.sms === 'sent') return done(t('sentToast'));
      // Why nothing went out, when the message service refused it (its code's last part).
      const reason = r.refusedReason?.split('.').pop();
      done(
        reason && REFUSAL_REASONS.has(reason)
          ? `${t('sentNoMessageToast')} ${tr(reason)}`
          : t('sentNoMessageToast'),
      );
    },
    onError: fail,
  });
  const share = trpc.offers.shareLink.useMutation({
    onSuccess: async (r) => {
      try {
        await navigator.clipboard.writeText(r.link);
        toast({ title: t('linkCopied'), tone: 'positive' });
      } catch {
        toast({ title: r.link });
      }
      void utils.offers.invalidate();
    },
    onError: fail,
  });
  const takeBack = trpc.offers.takeBack.useMutation({
    onSuccess: () => done(t('takenBack')),
    onError: fail,
  });
  const withdraw = trpc.offers.withdraw.useMutation({
    onSuccess: (r) => {
      setDialog(null);
      done(r.state === 'withdrawal_pending' ? t('withdrawalAsked') : t('withdrawn'));
    },
    onError: fail,
  });
  const letter = trpc.offers.letterLink.useMutation({
    onSuccess: (r) => window.open(r.url, '_blank', 'noopener'),
    onError: fail,
  });
  const requeue = trpc.offers.requeueLetter.useMutation({
    onSuccess: () => done(t('letterRequeued')),
    onError: fail,
  });
  const active = useUserActive();
  const appointments = trpc.offers.appointment.list.useQuery(
    { offerId: offer.id },
    {
      enabled:
        offer.state === 'accepted' ||
        offer.state === 'withdrawal_pending' ||
        offer.state === 'did_not_join',
      retry: false,
      refetchInterval: (q) =>
        active && q.state.data?.some((l) => l.status === 'queued' || l.status === 'rendering')
          ? 4000
          : false,
    },
  );
  const issue = trpc.offers.appointment.issue.useMutation({
    onSuccess: () => {
      setDialog(null);
      done(t('appointmentQueued'));
      void appointments.refetch();
    },
    onError: fail,
  });
  const extend = trpc.offers.extend.useMutation({
    onSuccess: () => {
      setDialog(null);
      setExtendTo(null);
      setExtendReason('');
      done(t('extensionAsked'));
    },
    onError: fail,
  });
  const appointmentLink = trpc.offers.appointment.link.useMutation({
    onSuccess: (r) => window.open(r.url, '_blank', 'noopener'),
    onError: fail,
  });

  /** Why a message went unsent: the refusal the message service gave, in words. */
  const refusalBody = (e: (typeof offer.events)[number]): string => {
    const reason = String(e.detail?.reason ?? '')
      .split('.')
      .pop();
    return tr(reason && REFUSAL_REASONS.has(reason) ? reason : 'unknown');
  };

  const items: TimelineItem[] = offer.events.map((e) => ({
    id: e.id,
    title: te.has(e.kind) ? te(e.kind) : e.kind,
    time: formatDate(e.at),
    dateTime: e.at,
    ...(e.actorName ? { actor: e.actorName } : {}),
    ...(e.note ? { body: e.note } : e.kind === 'message_refused' ? { body: refusalBody(e) } : {}),
    tone: ['accepted', 'approved'].includes(e.kind)
      ? ('positive' as const)
      : [
            'declined',
            'rejected',
            'withdrawn',
            'expired',
            'did_not_join',
            'extension_failed',
          ].includes(e.kind)
        ? ('negative' as const)
        : ('neutral' as const),
  }));

  const letterPending =
    current.status === 'approved' && ['queued', 'rendering'].includes(current.letterState);
  const exceptionKind = [
    current.bandException ? 'band' : null,
    current.budgetException ? 'budget' : null,
  ]
    .filter(Boolean)
    .join('+');

  return (
    <div
      className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_340px]"
      data-testid="offer-record"
      data-state={offer.state}
    >
      <div className="flex min-w-0 flex-col gap-6">
        {offer.acceptRefused && (
          <Banner
            tone="negative"
            title={t('acceptRefusedTitle', { date: formatDate(offer.acceptRefused.at) })}
          >
            {t(`acceptRefused.${offer.acceptRefused.reason}`)}
          </Banner>
        )}
        {offer.state === 'withdrawal_pending' && (
          <Banner tone="warning" title={t('withdrawalPendingTitle')}>
            {t('withdrawalPendingBody')}
          </Banner>
        )}
        {offer.didNotJoin && (
          <Banner
            tone="info"
            title={t('didNotJoinTitle', { date: formatDate(offer.didNotJoin.on) })}
          >
            {[offer.didNotJoin.byName, offer.didNotJoin.reason].filter(Boolean).join(': ')}
          </Banner>
        )}
        {offer.extension &&
          ['pending', 'approved', 'rendering', 'failed'].includes(offer.extension.status) &&
          (offer.state === 'sent' || offer.state === 'expired') && (
            <Banner
              tone={offer.extension.status === 'failed' ? 'negative' : 'warning'}
              title={t(
                offer.extension.status === 'failed' ? 'extensionFailed' : 'extensionWaiting',
                {
                  date: formatDate(offer.extension.toDate),
                },
              )}
            >
              {offer.extension.reason}
            </Banner>
          )}
        {current.returnedComment && offer.state === 'draft' && (
          <Banner tone="info" title={t('returnedTitle')}>
            {current.returnedComment}
          </Banner>
        )}
        <Tabs
          items={[
            { value: 'summary', label: t('tabs.summary') },
            { value: 'versions', label: t('tabs.versions'), count: offer.versions.length },
            { value: 'history', label: t('tabs.history') },
          ]}
          defaultValue="summary"
          aria-label={t('tabs.label')}
        >
          <TabPanel value="summary">
            <Card data-testid="offer-summary">
              <CardHeader
                title={t('summary')}
                subtitle={t('versionLine', { version: current.versionNo })}
                action={
                  offer.can.reveal ? (
                    <Button
                      size="sm"
                      leading={<Eye />}
                      onClick={() => {
                        setRevealVersion(current.versionNo);
                        setDialog('reveal');
                      }}
                      data-testid="reveal-pay"
                    >
                      {t('reveal')}
                    </Button>
                  ) : undefined
                }
              />
              <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
                <Fact
                  label={t('annualPay')}
                  value={
                    <span className="num" data-testid="masked-pay">
                      {current.annualPay}
                    </span>
                  }
                />
                {current.currentPay && (
                  <Fact
                    label={t('currentPay')}
                    value={<span className="num">{current.currentPay}</span>}
                  />
                )}
                <Fact
                  label={t('joiningDate')}
                  value={<span className="num">{formatDate(current.joiningDate)}</span>}
                />
                <Fact
                  label={t('validUntil')}
                  value={
                    <span className="num" data-testid="valid-until">
                      {formatDate(current.validUntil)}
                      {current.extendedFrom && (
                        <span className="block text-caption font-normal text-text-2">
                          {t('extendedFrom', { date: formatDate(current.extendedFrom) })}
                        </span>
                      )}
                    </span>
                  }
                />
                <Fact label={t('location')} value={current.location?.name ?? t('notSet')} />
                <Fact
                  label={t('structure')}
                  value={
                    current.structure
                      ? `${current.structure.code} v${current.structure.versionNo}`
                      : '—'
                  }
                />
                <Fact
                  label={t('probation')}
                  value={
                    current.probationMonths === null
                      ? t('perPolicy')
                      : t('months', { count: current.probationMonths })
                  }
                />
                <Fact
                  label={t('notice')}
                  value={
                    current.noticeDays === null
                      ? t('perPolicy')
                      : t('days', { count: current.noticeDays })
                  }
                />
                <Fact
                  label={t('band')}
                  value={
                    <Badge tone={current.bandException ? 'warning' : 'positive'}>
                      {tc(`band.${current.bandState}`)}
                    </Badge>
                  }
                />
                <Fact
                  label={t('budget')}
                  value={
                    <Badge tone={current.budgetException ? 'warning' : 'positive'}>
                      {tc(`budget.${current.budgetState}`)}
                    </Badge>
                  }
                />
                <Fact
                  label={t('wageRule')}
                  value={
                    <Badge tone={current.wageOk ? 'positive' : 'negative'}>
                      {current.wageOk ? t('wagePassed') : t('wageFailed')}
                    </Badge>
                  }
                />
              </dl>
              {current.exceptionReason && (
                <Banner
                  tone="warning"
                  title={t('exceptionTitle', { kind: tc(`exceptionKind.${exceptionKind}`) })}
                  className="mt-4"
                >
                  {current.exceptionReason}
                </Banner>
              )}
              {offer.state === 'approved' ||
              offer.state === 'sent' ||
              offer.state === 'accepted' ||
              offer.state === 'did_not_join' ? (
                <div
                  className="mt-4 flex flex-wrap items-center gap-3 border-t border-border pt-4"
                  data-testid="letter-state"
                  data-letter={current.letterState}
                >
                  <FileText aria-hidden="true" className="size-4 text-text-2" />
                  <span className="text-callout">
                    {current.letterState === 'ready'
                      ? t('letterReady')
                      : current.letterState === 'failed'
                        ? t('letterFailed')
                        : t('letterPreparing')}
                  </span>
                  {current.hasLetter && (
                    <Button
                      size="sm"
                      onClick={() =>
                        letter.mutate({ offerId: offer.id, versionNo: current.versionNo })
                      }
                      loading={letter.isPending}
                    >
                      {t('viewLetter')}
                    </Button>
                  )}
                  {current.letterState === 'failed' && offer.can.send !== undefined && (
                    <Button
                      size="sm"
                      onClick={() => requeue.mutate({ offerId: offer.id })}
                      loading={requeue.isPending}
                    >
                      {t('retryLetter')}
                    </Button>
                  )}
                  {letterPending && (
                    <span className="sr-only" role="status">
                      {t('letterPreparing')}
                    </span>
                  )}
                </div>
              ) : null}
            </Card>
            {offer.can.readWording && current.status !== 'draft' && (
              <div className="mt-6">
                <WordingReview
                  offerId={offer.id}
                  versionNo={current.versionNo}
                  reworded={current.reworded}
                  auto={deciding && current.reworded}
                />
              </div>
            )}
          </TabPanel>
          <TabPanel value="versions">
            <div className="flex flex-col gap-3" data-testid="offer-versions">
              {offer.versions.map((v) => (
                <Card key={v.id} data-testid={`version-${v.versionNo}`}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <h3 className="text-body font-semibold">
                        {t('versionN', { n: v.versionNo })}
                      </h3>
                      <Badge
                        tone={
                          v.status === 'approved'
                            ? 'positive'
                            : v.status === 'pending'
                              ? 'warning'
                              : v.status === 'rejected'
                                ? 'negative'
                                : 'neutral'
                        }
                      >
                        {tv(v.status)}
                      </Badge>
                      {(v.bandException || v.budgetException) && (
                        <Badge tone="warning">{t('exception')}</Badge>
                      )}
                      {v.reworded && <Badge tone="accent">{t('rewordedBadge')}</Badge>}
                    </div>
                    {offer.can.reveal && (
                      <Button
                        size="sm"
                        variant="ghost"
                        leading={<Eye />}
                        onClick={() => {
                          setRevealVersion(v.versionNo);
                          setDialog('reveal');
                        }}
                      >
                        {t('reveal')}
                      </Button>
                    )}
                  </div>
                  <p className="mt-1 text-callout text-text-2">
                    {[
                      v.createdByName,
                      v.submittedAt ? formatDate(v.submittedAt) : t('notSubmitted'),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                  {v.changes.length > 0 ? (
                    <ul
                      className="mt-3 list-disc pl-5 text-callout"
                      data-testid={`changes-${v.versionNo}`}
                    >
                      {v.changes.map((c, i) => (
                        <ChangeLine key={i} change={c} />
                      ))}
                    </ul>
                  ) : (
                    <p className="mt-3 text-callout text-text-2">
                      {v.versionNo === 1 ? t('firstVersion') : t('noChanges')}
                    </p>
                  )}
                  {v.returnedComment && (
                    <p className="mt-3 rounded-control bg-surface-2 px-3 py-2 text-callout">
                      {v.returnedComment}
                    </p>
                  )}
                </Card>
              ))}
            </div>
          </TabPanel>
          <TabPanel value="history">
            <Card>
              <Timeline items={items} />
            </Card>
          </TabPanel>
        </Tabs>
      </div>

      <aside className="flex flex-col gap-6 lg:sticky lg:top-20 lg:self-start">
        <Card data-testid="offer-actions">
          <CardHeader title={t('actions')} />
          <div className="flex flex-col gap-2">
            <Badge tone={stateTone[offer.state]} className="self-start">
              {ts(offer.state)}
            </Badge>
            {offer.can.send && (
              <Button
                variant="primary"
                onClick={() => send.mutate({ offerId: offer.id })}
                loading={send.isPending}
                data-testid="send-offer"
              >
                {t('send')}
              </Button>
            )}
            {offer.state === 'approved' && !offer.can.send && offer.can.takeBack !== undefined && (
              <p className="text-callout text-text-2">
                {letterPending ? t('waitForLetter') : t('cannotSend')}
              </p>
            )}
            {offer.can.share && (
              <Button
                leading={<Copy />}
                onClick={() => share.mutate({ offerId: offer.id })}
                loading={share.isPending}
                data-testid="copy-link"
              >
                {t('copyLink')}
              </Button>
            )}
            {offer.can.edit && offer.state !== 'draft' && (
              <Button
                variant={offer.state === 'revision_requested' ? 'primary' : 'secondary'}
                onClick={onEdit}
                data-testid="revise"
              >
                {t('revise')}
              </Button>
            )}
            {offer.can.takeBack && (
              <Button
                onClick={() => takeBack.mutate({ offerId: offer.id })}
                loading={takeBack.isPending}
              >
                {t('takeBack')}
              </Button>
            )}
            {offer.can.extend && (
              <Button onClick={() => setDialog('extend')} data-testid="extend-offer">
                {t('extend')}
              </Button>
            )}
            {offer.state === 'accepted' && <OnboardingLink applicationId={offer.applicationId} />}
            {offer.can.issueAppointment && (
              <Button onClick={() => setDialog('appointment')} data-testid="issue-appointment">
                {t('issueAppointment')}
              </Button>
            )}
            {(offer.can.withdraw || offer.can.requestWithdrawal) && (
              <Button
                variant="destructive"
                onClick={() => setDialog('withdraw')}
                data-testid="withdraw-offer"
              >
                {offer.can.requestWithdrawal ? t('requestWithdrawal') : t('withdraw')}
              </Button>
            )}
            {offer.withdrawReason && (
              <p className="text-callout text-text-2">{offer.withdrawReason}</p>
            )}
          </div>
          {appointments.isError && (
            <div className="mt-4">
              <LoadError query={appointments} />
            </div>
          )}
          {appointments.data && appointments.data.length > 0 && (
            <ul
              className="mt-4 flex flex-col gap-2 border-t border-border pt-3"
              data-testid="appointment-letters"
            >
              {appointments.data.map((l) => (
                <li key={l.id} className="flex items-center justify-between gap-2 text-callout">
                  <span>{t('appointmentLine', { date: formatDate(l.issueDate) })}</span>
                  {l.status === 'ready' ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => appointmentLink.mutate({ id: l.id })}
                    >
                      {t('viewLetter')}
                    </Button>
                  ) : (
                    <span className="text-text-2">
                      {l.status === 'failed'
                        ? t('letterFailed')
                        : l.status === 'cancelled'
                          ? t('appointmentCancelled')
                          : t('letterPreparing')}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card>
        {offer.approval && (
          <div data-testid="offer-approval">
            <ApprovalCard requestId={offer.approval.requestId} texts={approvalTexts} />
          </div>
        )}
      </aside>

      <RevealDialog
        offerId={offer.id}
        versionNo={revealVersion}
        open={dialog === 'reveal'}
        onOpenChange={(open) => !open && setDialog(null)}
      />
      <ReasonDialog
        min={10}
        maxLength={300}
        open={dialog === 'withdraw'}
        onOpenChange={(open) => !open && setDialog(null)}
        title={offer.can.requestWithdrawal ? t('requestWithdrawal') : t('withdraw')}
        description={offer.can.requestWithdrawal ? t('requestWithdrawalHint') : t('withdrawHint')}
        label={t('reason')}
        confirmLabel={
          offer.can.requestWithdrawal ? t('requestWithdrawalConfirm') : t('withdrawConfirm')
        }
        cancelLabel={t('cancel')}
        destructive
        pending={withdraw.isPending}
        onConfirm={(reason) => withdraw.mutate({ offerId: offer.id, reason })}
        testId="withdraw"
      />
      <Dialog open={dialog === 'extend'} onOpenChange={(open) => !open && setDialog(null)}>
        <DialogContent
          title={t('extend')}
          description={t('extendHint')}
          size="sm"
          footer={
            <>
              <Button onClick={() => setDialog(null)}>{t('cancel')}</Button>
              <Button
                variant="primary"
                disabled={!extendTo || extendReason.trim().length < 10}
                loading={extend.isPending}
                onClick={() =>
                  extend.mutate({
                    offerId: offer.id,
                    validUntil: extendTo!,
                    reason: extendReason.trim(),
                  })
                }
                data-testid="extend-confirm"
              >
                {t('extendConfirm')}
              </Button>
            </>
          }
        >
          <div className="flex flex-col gap-3">
            <Field label={t('newDate')} required>
              <DatePicker
                value={extendTo}
                onValueChange={setExtendTo}
                min={current.validUntil > today ? addDays(current.validUntil, 1) : today}
                max={current.joiningDate}
              />
            </Field>
            <Field label={t('reason')} required>
              <Textarea
                value={extendReason}
                onChange={(e) => setExtendReason(e.target.value)}
                rows={3}
                maxLength={300}
                data-testid="extend-reason"
              />
            </Field>
          </div>
        </DialogContent>
      </Dialog>
      <Dialog open={dialog === 'appointment'} onOpenChange={(open) => !open && setDialog(null)}>
        <DialogContent
          title={t('issueAppointment')}
          description={t('appointmentHint')}
          size="sm"
          footer={
            <>
              <Button onClick={() => setDialog(null)}>{t('cancel')}</Button>
              <Button
                variant="primary"
                loading={issue.isPending}
                onClick={() =>
                  issue.mutate({
                    applicationId: offer.applicationId,
                    ...(employeeCode.trim() ? { employeeCode: employeeCode.trim() } : {}),
                    ...(reportingTo.trim() ? { reportingTo: reportingTo.trim() } : {}),
                  })
                }
                data-testid="appointment-confirm"
              >
                {t('appointmentConfirm')}
              </Button>
            </>
          }
        >
          <div className="flex flex-col gap-3">
            <Field label={t('employeeCode')} optionalLabel={t('optional')}>
              <Input
                value={employeeCode}
                onChange={(e) => setEmployeeCode(e.target.value)}
                maxLength={40}
              />
            </Field>
            <Field label={t('reportingTo')} optionalLabel={t('optional')}>
              <Input
                value={reportingTo}
                onChange={(e) => setReportingTo(e.target.value)}
                maxLength={120}
              />
            </Field>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Fact({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <dt className="text-callout text-text-2">{label}</dt>
      <dd className="mt-0.5 text-body font-medium">{value}</dd>
    </div>
  );
}
