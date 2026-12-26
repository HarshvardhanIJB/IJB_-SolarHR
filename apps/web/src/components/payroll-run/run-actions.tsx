'use client';

import {
  Banner,
  Button,
  Card,
  CardHeader,
  CheckDraw,
  ConfirmDialog,
  DatePicker,
  Dialog,
  DialogContent,
  Field,
  HOLD_TO_CONFIRM_MS,
  Input,
  Skeleton,
  SolarBloom,
  Textarea,
  m,
  toast,
  useHoldToConfirm,
} from '@solarhr/ui';
import { Lock, Send, Undo2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useDayLabel, useErrorText, useMoney, useRunAccess, type RunDetail } from './hooks';
import { useLostRefusal } from './use-lost-refusal';

/**
 * What to do next, for this person, at this stage: calculate and send for checking (the preparer);
 * pass on or send back (the verifier); approve (a third person); lock by holding a button (someone
 * other than the approver); record the payment (someone other than the locker). A person who has
 * already acted on the stage before is told why they cannot act on this one.
 */
export function RunActions({
  run,
  stale,
  blocking,
  unreviewed,
  flagged,
  onTab,
}: {
  run: RunDetail;
  stale: boolean;
  blocking: number;
  unreviewed: number;
  /** People whose change from last month was marked to look at. */
  flagged: number;
  onTab: (tab: string) => void;
}) {
  const t = useTranslations('payrollRun.actions');
  const day = useDayLabel();
  const errorText = useErrorText();
  const access = useRunAccess();
  const utils = trpc.useUtils();
  const [dialog, setDialogState] = useState<Asked | null>(null);
  // A dialog opened from a button gives focus back to that button when it closes (keyboard users keep their place).
  const returnTo = useRef<HTMLElement | null>(null);
  /** What the run looked like when a confirmation was opened: its figures must still be these. */
  const version = JSON.stringify([
    run.status,
    stale,
    blocking > 0,
    run.compute.state,
    run.compute.at,
    run.totals,
  ]);
  const [askedVersion, setAskedVersion] = useState(version);
  /** A confirmation was closed because the run changed under it. */
  const [moved, setMoved] = useState(false);
  const setDialog = (next: Asked | null) => {
    if (next) {
      setAskedVersion(version);
      setMoved(false);
    }
    if (next)
      returnTo.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setDialogState(next);
    if (!next) requestAnimationFrame(() => requestAnimationFrame(() => returnTo.current?.focus()));
  };
  const outdated =
    (dialog === 'send' || dialog === 'verify' || dialog === 'approve') && askedVersion !== version;
  useEffect(() => {
    if (!outdated) return;
    setDialogState(null);
    setMoved(true);
  }, [outdated]);
  const [bloom, setBloom] = useState(false);
  /** The hold was let go before it locked: said on screen and to screen readers. */
  const [early, setEarly] = useState(false);
  const money = useMoney();
  const refresh = () => void utils.payrollRun.invalidate();
  const onError = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });
  const ok = (key: string, after?: () => void) => () => {
    toast({ title: t(`done.${key}` as never), tone: 'positive' });
    after?.();
    refresh();
  };
  const compute = trpc.payrollRun.runs.compute.useMutation({
    onSuccess: ok('computeQueued', () => clearRefusals()),
    onError,
  });
  // A refused stage step stays on the card until the next try: a toast alone can be missed.
  const lost = useLostRefusal(errorText);
  const send = trpc.payrollRun.stages.send.useMutation({
    onError: lost.onError,
    onSuccess: ok('sent'),
  });
  const verify = trpc.payrollRun.stages.verify.useMutation({
    onError: lost.onError,
    onSuccess: ok('verified'),
  });
  const approve = trpc.payrollRun.stages.approve.useMutation({
    onError: lost.onError,
    onSuccess: ok('approved'),
  });
  const lock = trpc.payrollRun.stages.lock.useMutation({
    onError: lost.onError,
    onSuccess: ok('locked', () => setBloom(true)),
  });
  const stageError = send.error ?? verify.error ?? approve.error ?? lock.error;
  /** A later step that went through makes an earlier refusal stale. */
  const clearRefusals = () => [send, verify, approve, lock].forEach((x) => x.reset());
  const cancel = trpc.payrollRun.runs.cancel.useMutation({
    onSuccess: ok('cancelled', () => setDialog(null)),
    onError,
  });
  const hold = useHoldToConfirm(
    HOLD_TO_CONFIRM_MS,
    () => lock.mutate({ runId: run.id }),
    lock.isPending,
  );
  const startHold = () => {
    setEarly(false);
    hold.start();
  };
  const endHold = () => {
    if (hold.holding) setEarly(true);
    hold.cancel();
  };
  /** The figures a stage step commits to; none are said when this person may not see them. */
  const figures = run.totals
    ? [
        t('figures.net', { amount: money(run.totals.net), people: run.totals.people }),
        ...(run.totals.payNet !== run.totals.net
          ? [t('figures.payNet', { amount: money(run.totals.payNet) })]
          : []),
        ...(flagged > 0 ? [t('figures.flagged', { count: flagged })] : []),
      ].join(' ')
    : '';
  const me = access.userId;
  const is = (id: string | null) => !!me && id === me;
  const computing = run.compute.state === 'queued' || run.compute.state === 'running';
  const computed = run.compute.state === 'done';

  const body = (() => {
    switch (run.status) {
      case 'draft':
        if (!access.prepare)
          return <p className="text-callout text-text-2">{t('waitingFor.verifying')}</p>;
        return (
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2" data-testid="draft-actions">
              <Button
                variant={computed && !stale ? 'secondary' : 'primary'}
                leading={<Send />}
                loading={computing || compute.isPending}
                onClick={() => compute.mutate({ runId: run.id })}
                data-testid="compute"
              >
                {computed ? t('recompute') : t('compute')}
              </Button>
              <Button
                variant={computed && !stale ? 'primary' : 'secondary'}
                disabled={!computed || stale || blocking > 0 || computing}
                loading={send.isPending}
                onClick={() => setDialog('send')}
                data-testid="send"
              >
                {t('send')}
              </Button>
              <Button variant="ghost" onClick={() => setDialog('cancel')} data-testid="cancel-run">
                {t('cancel')}
              </Button>
            </div>
            <p className="text-callout text-text-2">
              {blocking > 0 || stale ? t('blocked') : t('sendHint')}
            </p>
          </div>
        );
      case 'verifying': {
        if (is(run.actorIds.preparedBy))
          return <p className="text-callout text-text-2">{t('youPrepared')}</p>;
        if (!access.verify)
          return <p className="text-callout text-text-2">{t('waitingFor.verifying')}</p>;
        return (
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2" data-testid="verify-actions">
              <Button
                variant="primary"
                disabled={unreviewed > 0}
                loading={verify.isPending}
                onClick={() => setDialog('verify')}
                data-testid="verify"
              >
                {t('verify')}
              </Button>
              <Button
                leading={<Undo2 />}
                onClick={() => setDialog('sendBack')}
                data-testid="send-back"
              >
                {t('sendBack')}
              </Button>
            </div>
            {unreviewed > 0 ? (
              <Banner
                tone="warning"
                title={t('reviewFirst')}
                action={
                  <Button size="sm" onClick={() => onTab('variance')}>
                    {t('toVariance')}
                  </Button>
                }
              />
            ) : (
              <p className="text-callout text-text-2">{t('verifyHint')}</p>
            )}
          </div>
        );
      }
      case 'approving': {
        if (is(run.actorIds.preparedBy))
          return <p className="text-callout text-text-2">{t('youPrepared')}</p>;
        if (is(run.actorIds.verifiedBy))
          return <p className="text-callout text-text-2">{t('youVerified')}</p>;
        if (!access.approve)
          return <p className="text-callout text-text-2">{t('waitingFor.approving')}</p>;
        return (
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2" data-testid="approve-actions">
              <Button
                variant="primary"
                loading={approve.isPending}
                onClick={() => setDialog('approve')}
                data-testid="approve"
              >
                {t('approve')}
              </Button>
              <Button
                leading={<Undo2 />}
                onClick={() => setDialog('sendBack')}
                data-testid="send-back"
              >
                {t('sendBack')}
              </Button>
            </div>
            <p className="text-callout text-text-2">{t('approveHint')}</p>
          </div>
        );
      }
      case 'approved': {
        if (is(run.actorIds.approvedBy))
          return <p className="text-callout text-text-2">{t('youApproved')}</p>;
        if (!access.lock)
          return <p className="text-callout text-text-2">{t('waitingFor.approved')}</p>;
        return (
          <div className="flex flex-col items-start gap-3" data-testid="lock-actions">
            <button
              type="button"
              onPointerDown={startHold}
              onPointerUp={endHold}
              onPointerLeave={endHold}
              onPointerCancel={endHold}
              onKeyDown={(e) =>
                (e.key === ' ' || e.key === 'Enter') &&
                !e.repeat &&
                (e.preventDefault(), startHold())
              }
              onKeyUp={(e) => (e.key === ' ' || e.key === 'Enter') && endHold()}
              onBlur={endHold}
              aria-describedby="hold-hint"
              disabled={lock.isPending}
              data-testid="lock"
              className="relative h-14 w-full max-w-sm select-none overflow-hidden rounded-sheet bg-text text-headline text-bg shadow-card outline-none transition-transform focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent active:scale-[0.98] disabled:opacity-60"
            >
              <m.span
                aria-hidden="true"
                className="absolute inset-0 origin-left bg-accent-fill"
                style={{ scaleX: hold.progress }}
              />
              <span className="relative inline-flex items-center gap-2">
                <Lock aria-hidden="true" className="size-5" />{' '}
                {hold.holding || lock.isPending ? t('locking') : t('lock')}
              </span>
            </button>
            <p id="hold-hint" className="text-callout text-text-2">
              {t('lockHint')}
            </p>
            <p role="status" aria-live="polite" className="text-callout text-text-2">
              {hold.holding ? t('keepHolding') : early && !lock.isPending ? t('releasedEarly') : ''}
            </p>
            <Button
              variant="ghost"
              leading={<Undo2 />}
              onClick={() => setDialog('sendBack')}
              data-testid="send-back"
            >
              {t('sendBack')}
            </Button>
          </div>
        );
      }
      case 'locked': {
        if (is(run.actorIds.lockedBy))
          return <p className="text-callout text-text-2">{t('youLocked')}</p>;
        if (!access.pay)
          return <p className="text-callout text-text-2">{t('waitingFor.locked')}</p>;
        return (
          <div className="flex flex-wrap items-center gap-2" data-testid="pay-actions">
            <Button variant="primary" onClick={() => setDialog('pay')} data-testid="pay">
              {t('pay')}
            </Button>
          </div>
        );
      }
      default:
        return null;
    }
  })();

  if (run.status === 'cancelled') return null;
  if (run.status === 'paid') return <PaidPanel run={run} day={day} />;
  return (
    <Card padding="md" className="relative overflow-hidden" data-testid="run-actions">
      <SolarBloom show={bloom} />
      <CardHeader title={t('label')} />
      <div className="relative mt-3 flex flex-col gap-3">
        {stageError && <Banner tone="negative" title={errorText(stageError)} />}
        {moved && <Banner tone="warning" title={t('moved')} />}
        {body}
      </div>
      {dialog === 'sendBack' && (
        <SendBackDialog
          runId={run.id}
          onClose={() => setDialog(null)}
          onDone={() => {
            clearRefusals();
            refresh();
          }}
        />
      )}
      {dialog === 'pay' && (
        <PayDialog
          runId={run.id}
          figures={figures}
          onClose={() => setDialog(null)}
          onDone={refresh}
        />
      )}
      {(['send', 'verify', 'approve'] as const).map((step) => (
        <ConfirmDialog
          key={step}
          open={dialog === step && !outdated}
          onOpenChange={(open) => !open && setDialog(null)}
          title={t(`confirm.${step}Title`)}
          description={`${figures} ${t(`confirm.${step}Text`)}`.trim()}
          confirmLabel={t(step)}
          cancelLabel={t('confirm.notYet')}
          onConfirm={() => ({ send, verify, approve })[step].mutate({ runId: run.id })}
        />
      ))}
      <ConfirmDialog
        open={dialog === 'cancel'}
        onOpenChange={(open) => !open && setDialog(null)}
        title={t('cancelTitle')}
        description={t('cancelText')}
        confirmLabel={t('cancelAction')}
        cancelLabel={t('keep')}
        destructive
        onConfirm={() => cancel.mutate({ runId: run.id })}
      />
    </Card>
  );
}

type Asked = 'send' | 'verify' | 'approve' | 'sendBack' | 'pay' | 'cancel';

function PaidPanel({ run, day }: { run: RunDetail; day: (d: string) => string }) {
  const t = useTranslations('payrollRun.run');
  return (
    <Card padding="lg" className="relative overflow-hidden" data-testid="paid-panel">
      <SolarBloom show />
      <div className="relative flex flex-col items-center gap-3 py-4 text-center">
        <CheckDraw size={72} label={t('paid.title')} />
        <h2 className="text-title-2">{t('paid.title')}</h2>
        {run.paid && (
          <>
            <p className="max-w-md text-body text-text-2">
              {t('paid.on', { date: day(run.paid.on) })}
            </p>
            <p className="max-w-md text-callout text-text-2" data-testid="bank-reference">
              {t('paid.reference', { reference: run.paid.reference })}
            </p>
          </>
        )}
        <p className="max-w-md text-callout text-text-2">{t('locked.text')}</p>
      </div>
    </Card>
  );
}

function SendBackDialog({
  runId,
  onClose,
  onDone,
}: {
  runId: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const t = useTranslations('payrollRun.actions');
  const errorText = useErrorText();
  const [comment, setComment] = useState('');
  const lost = useLostRefusal(errorText);
  const back = trpc.payrollRun.stages.sendBack.useMutation({
    onError: lost.onError,
    onSuccess: () => {
      toast({ title: t('done.sentBack'), tone: 'positive' });
      onDone();
      onClose();
    },
  });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={t('sendBackTitle')}
        description={t('sendBackText')}
        size="sm"
        footer={
          <>
            <Button onClick={onClose}>{t('cancelDialog')}</Button>
            <Button
              variant="primary"
              disabled={comment.trim().length < 3}
              loading={back.isPending}
              onClick={() => back.mutate({ runId, comment: comment.trim() })}
              data-testid="send-back-confirm"
            >
              {t('sendBack')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          {back.isError && <Banner tone="negative" title={errorText(back.error)} />}
          <Field label={t('sendBackComment')}>
            <Textarea
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              rows={3}
              maxLength={500}
            />
          </Field>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function PayDialog({
  runId,
  figures,
  onClose,
  onDone,
}: {
  runId: string;
  figures: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const t = useTranslations('payrollRun.actions');
  const errorText = useErrorText();
  // The organisation's today, from the server: the default and the latest payment date. Nothing is
  // filled in before it answers; a failed answer says so with a retry, never a silently disabled button.
  const clock = trpc.payrollRun.clock.useQuery(undefined, { retry: false });
  const today = clock.data?.today;
  /** The chosen date; undefined until the payer picks one (then today is the default). */
  const [date, setDate] = useState<string | null | undefined>(undefined);
  const [reference, setReference] = useState('');
  const paidOn = date === undefined ? (today ?? null) : date;
  const lost = useLostRefusal(errorText);
  const pay = trpc.payrollRun.stages.pay.useMutation({
    onError: lost.onError,
    onSuccess: () => {
      toast({ title: t('done.paid'), tone: 'positive' });
      onDone();
      onClose();
    },
  });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={t('payTitle')}
        description={t('payText')}
        size="sm"
        footer={
          <>
            <Button onClick={onClose}>{t('cancelDialog')}</Button>
            <Button
              variant="primary"
              disabled={!today || !paidOn || reference.trim().length < 3}
              loading={pay.isPending}
              onClick={() =>
                paidOn && pay.mutate({ runId, paidOn, bankReference: reference.trim() })
              }
              data-testid="pay-confirm"
            >
              {t('payAction')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          {pay.isError && <Banner tone="negative" title={errorText(pay.error)} />}
          {figures && (
            <p className="num text-body font-medium" data-testid="pay-figures">
              {figures}
            </p>
          )}
          {clock.isError && <LoadError query={clock}>{t('clockFailed')}</LoadError>}
          {/* Hidden only when today never loaded; a date already on screen stays when a refresh fails. */}
          {clock.isLoadingError ? null : (
            <Field label={t('paidOn')}>
              {today ? (
                <div data-testid="pay-date">
                  <DatePicker value={paidOn} onValueChange={setDate} max={today} today={today} />
                </div>
              ) : (
                <div data-testid="pay-date-loading" aria-busy="true">
                  <Skeleton className="h-10" />
                </div>
              )}
            </Field>
          )}
          <Field label={t('reference')}>
            <Input
              value={reference}
              onChange={(e) => setReference(e.target.value)}
              maxLength={60}
              spellCheck={false}
              autoComplete="off"
            />
          </Field>
        </div>
      </DialogContent>
    </Dialog>
  );
}
