'use client';

import {
  AnimatePresence,
  Badge,
  Banner,
  Button,
  Card,
  CardHeader,
  ConfirmDialog,
  DatePicker,
  DescriptionList,
  Dialog,
  DialogContent,
  Field,
  Input,
  Page,
  PageHeader,
  Select,
  Skeleton,
  Stepper,
  Textarea,
  Timeline,
  cn,
  m,
  toast,
  usePreset,
} from '@solarhr/ui';
import { ChevronDown, ChevronUp, Download, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useEffect, useState, type ReactNode } from 'react';
import { blockWords, lineWords } from '@solarhr/module-payroll-run/client';
import { trpc } from '../../trpc/client';
import { saveLink } from '../payroll-outputs/hooks';
import {
  DATE_LOCALE,
  DEADLINE_TONE,
  STATUS_TONE,
  rupeesToPaise,
  useDayLabel,
  useErrorText,
  useMoney,
  useMonthLabel,
  type SettlementView,
  type WireBlock,
  type WireFigures,
  type WireLine,
  type WireResult,
} from './hooks';
import { approvalOf, confirmedInput, type Step } from './approval';
import { RevealGate } from './reveal';
import { NoOtherApprover } from '../records/no-other-approver';
import { FullStatement } from '../pay-documents/full-copy';
import { LoadError } from '../load-error';
import { useAsk } from '../payroll-run/use-ask';
import { useLostRefusal } from '../payroll-run/use-lost-refusal';

const RECOVERY_TYPES = ['asset', 'advance', 'loan', 'other'] as const;

/**
 * One final settlement: where it stands (stage bar, who acts next and why the person looking cannot),
 * what changed since it was computed, its figures line by line with the working behind each, the
 * recoveries typed on it, the actions of the stage and its trail.
 */
export function SettlementPage({ id }: { id: string }) {
  const t = useTranslations('settlements.detail');
  const ts = useTranslations('settlements.status');
  const tr = useTranslations('settlements.reason');
  const td = useTranslations('settlements.deadline');
  const errorText = useErrorText();
  const day = useDayLabel();
  const view = trpc.settlements.settlement.get.useQuery({ id }, { retry: false });
  // The figures open only with a reason (logged with the opening); kept for this page view.
  const [reason, setReason] = useState<string | null>(null);
  if (view.isLoading)
    return (
      <Page>
        <Skeleton className="h-96" rounded="card" />
      </Page>
    );
  if (view.isLoadingError || !view.data)
    return (
      <Page>
        <LoadError query={view} title={errorText(view.error)} />
      </Page>
    );
  const s = view.data;
  return (
    <Page>
      <PageHeader
        title={s.personName}
        subtitle={`${s.reference} · ${tr(s.reason as 'resignation')} · ${t('lastDay', { date: day(s.lastWorkingDay) })}`}
        back={{ href: '/staff/payroll/settlements', label: t('back') }}
        meta={
          <span className="flex flex-wrap gap-2">
            <Badge tone={STATUS_TONE[s.status]}>{ts(s.status)}</Badge>
            <Badge tone={DEADLINE_TONE[s.deadline]}>{td(s.deadline)}</Badge>
            {s.onHold && <Badge tone="warning">{t('onHold')}</Badge>}
          </span>
        }
      />
      {/* A refresh that failed leaves the settlement on screen with the error above it. */}
      {view.isError && (
        <div className="mb-6">
          <LoadError query={view} title={errorText(view.error)} />
        </div>
      )}
      <div className="flex flex-col gap-6">
        <Stages view={s} />
        <NextUp view={s} />
        <Notices view={s} />
        <Actions view={s} reason={reason} />
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <div className="flex min-w-0 flex-col gap-6">
            {s.can.seeFigures ? (
              reason ? (
                <Figures id={s.id} name={s.personName} reason={reason} />
              ) : (
                <RevealGate testId="reveal-figures" onReveal={setReason} />
              )
            ) : (
              <Banner tone="info" title={t('noFigures')} />
            )}
          </div>
          <div className="flex min-w-0 flex-col gap-6">
            <Facts view={s} />
            {s.recoveries && <Recoveries view={s} reason={reason} />}
            <Trail view={s} />
          </div>
        </div>
      </div>
    </Page>
  );
}

function Stages({ view }: { view: SettlementView }) {
  const t = useTranslations('settlements.stage');
  const who: (string | null)[] = [
    view.actors.preparedBy,
    view.actors.verifiedBy,
    view.actors.approvedBy,
    null,
  ];
  const steps = (['draft', 'verify', 'approve', 'pay'] as const).map((id, i) => {
    const name = who[i];
    return name ? { id, label: t(id), description: t('by', { name }) } : { id, label: t(id) };
  });
  return (
    <Card padding="md" data-testid="stage-bar" data-stage={view.stage} data-status={view.status}>
      <Stepper steps={steps} current={Math.min(view.stage, 4)} label={t('label')} />
    </Card>
  );
}

function NextUp({ view }: { view: SettlementView }) {
  const t = useTranslations('settlements.next');
  const te = useTranslations('settlements.errors');
  if (view.status === 'cancelled' || view.status === 'paid') return null;
  const refusal = view.refusal ? view.refusal.replace(/^errors\.settlements\./, '') : null;
  return (
    <div data-testid="next-action" data-action={view.nextAction ?? ''}>
      <Banner
        tone="info"
        title={
          view.onHold
            ? t('held')
            : view.noPayRun && view.nextAction === 'pay'
              ? t('noPayRun')
              : view.nextAction
                ? t(view.nextAction)
                : t('none')
        }
      >
        {refusal && te.has(refusal as never) ? (
          <span data-testid="refusal">{te(refusal as never)}</span>
        ) : null}
      </Banner>
    </div>
  );
}

/**
 * Approved extra work the figures do not hold yet: HR waits for the month to close, or settles now
 * and it is paid after exit. Nothing goes to verification until one is chosen.
 */
function OvertimeChoice({ view }: { view: SettlementView }) {
  const t = useTranslations('settlements.overtimeChoice');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const choose = trpc.settlements.settlement.chooseOvertime.useMutation({
    onSuccess: () => void utils.settlements.invalidate(),
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const waiting = view.problems.some(
    (p) => p.startsWith('OVERTIME_MONTH_OPEN') || p.startsWith('OVERTIME_REQUEST_PENDING'),
  );
  if (!waiting && view.overtimeChoice === null) return null;
  const chosen = view.overtimeChoice;
  return (
    <div data-testid="overtime-choice">
      <Banner tone={waiting ? 'warning' : 'info'} title={t(chosen ?? 'choose')}>
        {view.can.compute && (
          <div className="flex flex-wrap gap-2">
            {(['close_first', 'settle_now'] as const)
              .filter((choice) => choice !== chosen)
              .map((choice) => (
                <Button
                  key={choice}
                  size="sm"
                  loading={choose.isPending}
                  onClick={() => choose.mutate({ id: view.id, choice })}
                >
                  {t(`${choice}_action`)}
                </Button>
              ))}
          </div>
        )}
      </Banner>
    </div>
  );
}

/**
 * Months HR settles by an adjustment: owed to someone taken on again, or closed again holding more
 * than was paid. Each is closed once, with a note, by someone who may approve settlements, and only
 * once the month is closed, so that there is a figure to settle.
 */
function OwedByHand({ view }: { view: SettlementView }) {
  const t = useTranslations('settlements.byHand');
  const day = useDayLabel();
  const [open, setOpen] = useState<SettlementView['owedToSettle'][number] | null>(null);
  return (
    <div data-testid="owed-by-hand">
      <Banner tone="warning" title={t('title')}>
        <ul className="flex flex-col gap-2">
          {view.owedToSettle.map((o) => (
            <li key={o.id} className="flex flex-wrap items-center gap-2">
              <span>
                {t(o.kind, { from: day(o.periodFrom), to: day(o.periodTo) })}
                {o.closed ? '' : ` ${t('monthOpen')}`}
              </span>
              {view.mayCloseOwed && o.closed && (
                <Button size="sm" onClick={() => setOpen(o)}>
                  {t('close')}
                </Button>
              )}
            </li>
          ))}
        </ul>
      </Banner>
      {open && <SettleDialog id={view.id} item={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function SettleDialog({
  id,
  item,
  onClose,
}: {
  id: string;
  item: SettlementView['owedToSettle'][number];
  onClose: () => void;
}) {
  const t = useTranslations('settlements.byHand');
  const money = useMoney();
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const [note, setNote] = useState('');
  const [reference, setReference] = useState('');
  const month = useMonthLabel();
  const figure = trpc.settlements.settlement.owedFigure.useMutation({
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const read = figure.mutate;
  // Read once, when the dialog opens: the read is logged.
  useEffect(() => read({ id, owedId: item.id }), [read, id, item.id]);
  const settle = trpc.settlements.settlement.settleOwed.useMutation({
    onSuccess: () => {
      toast({ title: t('done'), tone: 'positive' });
      void utils.settlements.invalidate();
      onClose();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const amount = figure.data?.amount;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={t('dialogTitle')}
        description={t('dialogText')}
        size="sm"
        footer={
          <>
            <Button onClick={onClose}>{t('cancel')}</Button>
            <Button
              variant="primary"
              disabled={note.trim().length < 3 || reference.trim().length < 3}
              loading={settle.isPending}
              onClick={() => settle.mutate({ id, owedId: item.id, note, reference })}
            >
              {t('close')}
            </Button>
          </>
        }
      >
        <p className="text-body" data-testid="owed-figure">
          {t('figure', {
            hours: Math.round((item.minutes / 60) * 100) / 100,
            days: item.days,
          })}{' '}
          {figure.isPending
            ? ''
            : amount === null || amount === undefined
              ? t('noAmount')
              : t('amount', { amount: money(amount) })}
        </p>
        <Field label={t('reference')} hint={t('referenceHelp')}>
          <Input
            aria-label={t('reference')}
            value={reference}
            maxLength={100}
            onChange={(e) => setReference(e.target.value)}
          />
        </Field>
        {(figure.data?.adjustments.length ?? 0) > 0 && (
          <div className="flex flex-wrap gap-2" data-testid="owed-adjustments">
            {figure.data!.adjustments.map((a) => (
              <Button
                key={a.id}
                size="sm"
                onClick={() => setReference(`Adjustment ${a.id} (${a.month})`)}
              >
                {t('use', { type: a.type, month: month(`${a.month}-01`) })}
              </Button>
            ))}
          </div>
        )}
        <Field label={t('note')}>
          <Input
            aria-label={t('note')}
            value={note}
            maxLength={200}
            onChange={(e) => setNote(e.target.value)}
          />
        </Field>
      </DialogContent>
    </Dialog>
  );
}

function Notices({ view }: { view: SettlementView }) {
  const t = useTranslations('settlements.detail');
  const tst = useTranslations('settlements.stale');
  const tp = useTranslations('settlements.problem');
  const tb = useTranslations('settlements.block');
  const tw = useTranslations('settlements.warning');
  const day = useDayLabel();
  // Two of these carry dates after their code.
  const problemText = (code: string) => {
    const [name, from, to] = code.split(':');
    if (name === 'OVERTIME_MONTH_OPEN')
      return tp('OVERTIME_MONTH_OPEN', { from: day(from!), to: day(to!) });
    if (name === 'OVERTIME_REQUEST_PENDING')
      return tp('OVERTIME_REQUEST_PENDING', { date: day(from!) });
    return tp.has(code as never) ? tp(code as never) : tp('other');
  };
  const warningText = (code: string) => {
    const [name, days, to, minutes, count] = code.split(':');
    if (name === 'OVERTIME_OWED_AFTER_EXIT' || name === 'OVERTIME_OWED_AFTER_DEATH')
      return tw(name, {
        from: day(days!),
        to: day(to!),
        hours: Math.round((Number(minutes) / 60) * 100) / 100,
        days: Number(count),
      });
    if (name === 'OVERTIME_SETTLED_BY_ADJUSTMENT' || name === 'OVERTIME_OWED_BY_ADJUSTMENT')
      return tw(name, { from: day(days!), to: day(to!) });
    if (name === 'OVERTIME_UNDECIDED') return tw('OVERTIME_UNDECIDED', { date: day(days!) });
    if (name === 'REST_DAYS_OWED')
      return tw('REST_DAYS_OWED', { days: days!.split(',').map(day).join(', ') });
    return tw.has(code as never) ? tw(code as never) : tw('other');
  };
  const month = useMonthLabel();
  const ti = useTranslations('settlements.issue');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const recompute = trpc.settlements.settlement.recompute.useMutation({
    onSuccess: () => {
      toast({ title: t('recomputed'), tone: 'positive' });
      void utils.settlements.invalidate();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  return (
    <>
      {view.noPayRun && (
        // Said before approval and after it: nobody should think this one will be paid by a run.
        <div data-testid="no-pay-run">
          <Banner tone="negative" title={t('noPayRunTitle')}>
            {t('noPayRunText')}
          </Banner>
        </div>
      )}
      {view.staleUnchecked && <Banner tone="warning" title={t('staleUnchecked')} />}
      {view.stale.length > 0 && (
        <div data-testid="stale">
          <Banner
            tone="warning"
            title={t('staleTitle')}
            action={
              view.can.compute ? (
                <Button
                  size="sm"
                  loading={recompute.isPending}
                  onClick={() => recompute.mutate({ id: view.id })}
                >
                  {t('recompute')}
                </Button>
              ) : undefined
            }
          >
            <ul className="list-disc pl-5">
              {view.stale.map((r) => (
                <li key={r}>{tst(r)}</li>
              ))}
            </ul>
          </Banner>
        </div>
      )}
      {view.approvalRequestId && (
        // The engine's own state for the waiting stage (only the leaver could take it, and they never
        // decide it): the shared banner, read from the request detail.
        <NoOtherApprover requestId={view.approvalRequestId} />
      )}
      {view.reopenBlocked && (
        // A locked run pays these figures: the settlement cannot be reopened; corrections go later.
        <div data-testid="reopen-blocked">
          <Banner tone="info" title={t('reopenBlocked')} />
        </div>
      )}
      {view.noticeExtra.days > 0 && view.noticeExtra.decision !== 'waive' && (
        <Banner tone="warning" title={t('noticeExtra', { days: view.noticeExtra.days })} />
      )}
      {view.noticeExtra.decision === 'waive' && (
        <Banner
          tone="info"
          title={t('noticeWaivedBy', {
            name: view.noticeExtra.by ?? '',
            reason: view.noticeExtra.reason ?? '',
          })}
        />
      )}
      {view.owedMonths.length > 0 && (
        <div data-testid="owed-months">
          <Banner tone="negative" title={t('owedTitle')}>
            <ul className="list-disc pl-5">
              {view.owedMonths.map((o) => (
                <li key={o.month}>
                  {o.state === 'not_run'
                    ? t('owedNotRun', { month: month(o.month) })
                    : o.state === 'owed'
                      ? t('owedMonth', {
                          month: month(o.month),
                          days: o.days,
                          from: day(o.from),
                          to: day(o.to),
                        })
                      : o.noRun
                        ? t('owedNoRun', { month: month(o.month) })
                        : o.unknown > 0
                          ? t('owedUnknown', { month: month(o.month), count: o.unknown })
                          : t('owedNoRecord', { month: month(o.month) })}
                </li>
              ))}
            </ul>
          </Banner>
        </div>
      )}
      {view.issues.length > 0 && (
        <div data-testid="issues">
          <Banner tone="warning" title={t('issuesTitle')}>
            <ul className="list-disc pl-5">
              {view.issues.map((code) => (
                <li key={code}>{ti.has(code as never) ? ti(code as never) : ti('other')}</li>
              ))}
              {view.engineReasons.map((words) => (
                <li key={words}>{words}</li>
              ))}
            </ul>
          </Banner>
        </div>
      )}
      {view.warnings.length > 0 && (
        <div data-testid="warnings">
          <Banner tone="warning" title={t('warningsTitle')}>
            <ul className="list-disc pl-5">
              {view.warnings.map((w) => (
                <li key={w}>{warningText(w)}</li>
              ))}
            </ul>
          </Banner>
        </div>
      )}
      {view.lateRecoveries.length > 0 && <LateRecoveries view={view} />}
      {view.blocks.length > 0 && (
        <div data-testid="blocked">
          <Banner tone="warning" title={t('blockedTitle')}>
            <ul className="list-disc pl-5">
              {view.blocks.map((b) => (
                <li key={b.code}>
                  {tb.has(b.code as never) ? tb(b.code as never) : tb('other')}{' '}
                  {b.href ? (
                    <Link href={b.href} className="underline">
                      {t('blockedLink')}
                    </Link>
                  ) : (
                    t('blockedAsk')
                  )}
                </li>
              ))}
            </ul>
          </Banner>
        </div>
      )}
      {view.status === 'draft' && <OvertimeChoice view={view} />}
      {view.owedToSettle.length > 0 && <OwedByHand view={view} />}
      {view.problems.length > 0 && (
        <div data-testid="problems">
          <Banner tone="negative" title={t('problemsTitle')}>
            <ul className="list-disc pl-5">
              {view.problems.map((p) => (
                <li key={p}>{problemText(p)}</li>
              ))}
            </ul>
          </Banner>
        </div>
      )}
      {view.status === 'draft' && view.sentBackComment && (
        <Banner tone="warning" title={t('sentBack')}>
          {view.sentBackComment}
        </Banner>
      )}
      {view.onHold && view.holdReason && (
        <Banner tone="warning" title={t('heldTitle')}>
          {view.holdReason}
        </Banner>
      )}
      {view.attendanceClosed === false && view.status === 'draft' && (
        <Banner tone="info" title={t('attendanceOpen')} />
      )}
    </>
  );
}

/** Asset recoveries approved after the figures were fixed, and the next step for where it stands. */
function LateRecoveries({ view }: { view: SettlementView }) {
  const t = useTranslations('settlements.detail');
  const day = useDayLabel();
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const record = trpc.settlements.settlement.recordLateRecovery.useMutation({
    onSuccess: () => void utils.settlements.invalidate(),
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const next =
    view.status === 'paid' ? 'latePaid' : view.reopenBlocked ? 'lateRunLocked' : 'lateOpen';
  return (
    <div data-testid="late-recovery" className="flex flex-col gap-2">
      {[...new Set(view.lateRecoveries.map((l) => l.approvedOn))].map((on) => (
        <Banner
          key={on}
          tone="warning"
          title={t('lateTitle', { date: day(on) })}
          action={
            view.can.recordLateRecovery ? (
              <Button
                size="sm"
                loading={record.isPending}
                onClick={() => record.mutate({ id: view.id })}
              >
                {t('lateRecord')}
              </Button>
            ) : undefined
          }
        >
          {t(next)}
        </Banner>
      ))}
    </div>
  );
}

type Pending = null | 'sendBack' | 'hold' | 'cancel' | 'recovered' | 'reopen' | 'waiveNotice';

/** `reason`: the reason given to open the figures; staff download a statement only with one. */
function Actions({ view, reason }: { view: SettlementView; reason: string | null }) {
  const t = useTranslations('settlements.actions');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const [pending, setPending] = useState<Pending>(null);
  const done = (message: string) => () => {
    toast({ title: message, tone: 'positive' });
    setPending(null);
    void utils.settlements.invalidate();
  };
  const fail = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });
  const recompute = trpc.settlements.settlement.recompute.useMutation({
    onSuccess: () => {
      [send, verify, approve].forEach((x) => x.reset());
      done(t('recomputed'))();
    },
    onError: fail,
  });
  // Send, verify and approve ask first. A refusal stays in the dialog, then on the page.
  const lost = useLostRefusal(errorText);
  const asked = useAsk<{ step: Step; version: string; net: string | null }>();
  const [moved, setMoved] = useState(false);
  const stageDone = (message: string) => () => {
    asked.onOpenChange(false);
    done(message)();
  };
  const send = trpc.settlements.settlement.send.useMutation({
    onSuccess: stageDone(t('sent')),
    onError: lost.onError,
  });
  const verify = trpc.settlements.settlement.verify.useMutation({
    onSuccess: stageDone(t('verified')),
    onError: lost.onError,
  });
  const approve = trpc.settlements.settlement.approve.useMutation({
    onSuccess: stageDone(t('approved')),
    onError: lost.onError,
  });
  const stages = { send, verify, approve };
  const stageError = send.error ?? verify.error ?? approve.error;
  const stagePending = send.isPending || verify.isPending || approve.isPending;
  // The amount is the one the figures panel shows: the same query, so nothing more is opened or
  // logged. Until this person has opened the figures, no amount is said.
  const figures = trpc.settlements.settlement.figures.useQuery(
    { id: view.id, reason: reason ?? '' },
    {
      enabled: !!reason && view.can.seeFigures,
      retry: false,
      refetchOnMount: false,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
    },
  );
  // The view refreshes itself (on focus, say) and the figures do not, so they are fetched again when
  // the settlement changes. An amount is said only when fetched since this state of it was seen.
  const state = JSON.stringify([
    view.status,
    view.onHold,
    view.resultStatus,
    view.stale,
    view.blocks,
    view.recoveries,
    view.trail.length,
  ]);
  const [seen, setSeen] = useState<{ state: string; at: number } | null>(null);
  useEffect(() => {
    if (seen?.state === state) return;
    setSeen({ state, at: Date.now() });
    if (seen && reason && view.can.seeFigures) void figures.refetch();
  }, [state, seen, reason, view.can.seeFigures, figures]);
  const fetched = (figures.data as unknown as WireFigures | undefined)?.result?.totals.net ?? null;
  const agrees =
    seen?.state === state &&
    figures.dataUpdatedAt >= seen.at &&
    !figures.isFetching &&
    !figures.isError;
  const net = agrees ? fetched : null;
  const money = useMoney();
  const amount =
    net === null
      ? ''
      : BigInt(net) < 0n
        ? t('confirm.owes', { name: view.personName, amount: money((-BigInt(net)).toString()) })
        : t('confirm.net', { amount: money(net) });
  /** What the confirmation says. Without an amount it does not speak of what is on screen. */
  const words = (step: Step) => {
    if (step === 'send') return t('confirm.sendText');
    if (step === 'verify')
      return net === null ? t('confirm.verifyTextNoAmount') : t('confirm.verifyText');
    if (view.noPayRun) return t('confirm.approveTextNoRun');
    return net === null ? t('confirm.approveTextNoAmount') : t('confirm.approveText');
  };
  /** What the settlement looked like when a confirmation was opened. */
  const version = JSON.stringify([
    state,
    view.noPayRun,
    view.noticeExtra,
    view.can.send,
    view.can.verify,
    view.can.approve,
  ]);
  const outdated =
    asked.asked !== null &&
    !stagePending &&
    (asked.asked.version !== version || (asked.asked.net !== null && asked.asked.net !== fetched));
  useEffect(() => {
    if (!outdated) return;
    asked.onOpenChange(false);
    setMoved(true);
  }, [outdated, asked]);
  /** A refusal is about the settlement as it was asked about: it goes once that changes. */
  const [askedFor, setAskedFor] = useState(version);
  const ask = (step: Step) => {
    [send, verify, approve].forEach((x) => x.reset());
    setMoved(false);
    setAskedFor(version);
    asked.ask({ step, version, net });
  };
  const hold = trpc.settlements.settlement.hold.useMutation({
    onSuccess: done(t('holdSaved')),
    onError: fail,
  });
  const request = trpc.settlements.settlement.requestStatement.useMutation({
    onSuccess: done(t('statementQueued')),
    onError: fail,
  });
  const download = trpc.settlements.statement.download.useMutation({
    onSuccess: (link) => saveLink(link.url, link.fileName),
    onError: fail,
  });
  const buttons: ReactNode[] = [];
  if (view.can.compute)
    buttons.push(
      <Button
        key="recompute"
        loading={recompute.isPending}
        onClick={() => recompute.mutate({ id: view.id })}
        data-testid="recompute"
      >
        {t('recompute')}
      </Button>,
    );
  if (view.status === 'draft' && view.can.compute)
    buttons.push(
      <Button
        key="send"
        variant="primary"
        disabled={!view.can.send}
        loading={send.isPending}
        onClick={() => ask('send')}
        data-testid="send"
      >
        {t('send')}
      </Button>,
    );
  if (view.can.verify)
    buttons.push(
      <Button
        key="verify"
        variant="primary"
        loading={verify.isPending}
        onClick={() => ask('verify')}
        data-testid="verify"
      >
        {t('verify')}
      </Button>,
    );
  // Days found absent since the exit was approved: approving says they are recovered.
  const approval = approvalOf(view);
  if (view.can.approve)
    buttons.push(
      <Button
        key="approve"
        variant="primary"
        loading={approve.isPending}
        onClick={() => ask('approve')}
        data-testid="approve"
      >
        {t(approval.label, approval.values)}
      </Button>,
    );
  if (view.can.approve && approval.recover)
    buttons.push(
      <Button key="waive" onClick={() => setPending('waiveNotice')} data-testid="waive-notice">
        {t('waiveNotice')}
      </Button>,
    );
  if (view.can.sendBack)
    buttons.push(
      <Button key="back" onClick={() => setPending('sendBack')} data-testid="send-back">
        {t('sendBack')}
      </Button>,
    );
  if (view.can.hold)
    buttons.push(
      view.onHold ? (
        <Button
          key="release"
          loading={hold.isPending}
          onClick={() => hold.mutate({ id: view.id, onHold: false })}
          data-testid="release-hold"
        >
          {t('releaseHold')}
        </Button>
      ) : (
        <Button key="hold" onClick={() => setPending('hold')} data-testid="hold">
          {t('hold')}
        </Button>
      ),
    );
  if (view.can.reopen)
    buttons.push(
      <Button key="reopen" onClick={() => setPending('reopen')} data-testid="reopen">
        {t('reopen')}
      </Button>,
    );
  if (view.can.recordRecovery)
    buttons.push(
      <Button key="recovered" onClick={() => setPending('recovered')} data-testid="record-recovery">
        {t('recordRecovery')}
      </Button>,
    );
  if (view.can.seeFigures && (view.status === 'approved' || view.status === 'paid'))
    buttons.push(
      view.statementState === 'ready' ? (
        <Button
          key="download"
          leading={<Download />}
          loading={download.isPending}
          disabled={!reason}
          onClick={() => reason && download.mutate({ id: view.id, reason })}
          data-testid="statement-download"
        >
          {t('download')}
        </Button>
      ) : (
        <Button
          key="request"
          loading={request.isPending}
          disabled={view.statementState === 'queued'}
          onClick={() => request.mutate({ id: view.id })}
          data-testid="statement-request"
        >
          {view.statementState === 'queued' ? t('statementWaiting') : t('requestStatement')}
        </Button>
      ),
    );
  if (view.can.seeFigures && view.statementState === 'ready')
    buttons.push(<FullStatement key="full-copy" id={view.id} reason={reason} />);
  if (view.can.cancel)
    buttons.push(
      <Button
        key="cancel"
        variant="ghost"
        onClick={() => setPending('cancel')}
        data-testid="cancel"
      >
        {t('cancel')}
      </Button>,
    );
  const refusal = asked.asked === null && askedFor === version ? stageError : null;
  if (buttons.length === 0 && !moved && asked.asked === null && !refusal) return null;
  return (
    <>
      {refusal && <Banner tone="negative" title={errorText(refusal)} />}
      {moved && <Banner tone="warning" title={t('confirm.moved')} />}
      <div className="flex flex-wrap gap-2" data-testid="actions">
        {buttons}
      </div>
      {(['send', 'verify', 'approve'] as const).map((step) => {
        // Approving with days to recover says so, on the button and in the words.
        const recovers = step === 'approve' && approval.recover;
        return (
          <ConfirmDialog
            key={step}
            open={asked.asked?.step === step && !outdated}
            onOpenChange={asked.onOpenChange}
            title={t(`confirm.${step}Title`, { name: view.personName })}
            description={[
              amount,
              words(step),
              recovers ? t('confirm.recoverText', approval.values) : '',
            ]
              .filter(Boolean)
              .join(' ')}
            confirmLabel={recovers ? t(approval.label, approval.values) : t(`confirm.${step}`)}
            confirmLoading={stages[step].isPending}
            error={stages[step].error ? errorText(stages[step].error) : undefined}
            onConfirm={() => stages[step].mutate(confirmedInput(step, view))}
          />
        );
      })}
      {pending === 'waiveNotice' && (
        <TextDialog
          kind="waiveNotice"
          id={view.id}
          onClose={() => setPending(null)}
          onDone={done(t('noticeWaived'))}
        />
      )}
      {pending === 'sendBack' && (
        <TextDialog
          kind="sendBack"
          id={view.id}
          onClose={() => setPending(null)}
          onDone={done(t('sentBack'))}
        />
      )}
      {pending === 'reopen' && (
        <TextDialog
          kind="reopen"
          id={view.id}
          onClose={() => setPending(null)}
          onDone={done(t('reopened'))}
        />
      )}
      {pending === 'hold' && (
        <TextDialog
          kind="hold"
          id={view.id}
          onClose={() => setPending(null)}
          onDone={done(t('holdSaved'))}
        />
      )}
      {pending === 'cancel' && (
        <TextDialog
          kind="cancel"
          id={view.id}
          onClose={() => setPending(null)}
          onDone={done(t('cancelled'))}
        />
      )}
      {pending === 'recovered' && (
        <RecoveredDialog
          id={view.id}
          onClose={() => setPending(null)}
          onDone={done(t('recoveryRecorded'))}
        />
      )}
    </>
  );
}

/** A comment or a reason the action needs (send back, hold, cancel). */
function TextDialog({
  kind,
  id,
  onClose,
  onDone,
}: {
  kind: 'sendBack' | 'hold' | 'cancel' | 'reopen' | 'waiveNotice';
  id: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const t = useTranslations('settlements.dialog');
  const errorText = useErrorText();
  const [text, setText] = useState('');
  const fail = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });
  const sendBack = trpc.settlements.settlement.sendBack.useMutation({
    onSuccess: onDone,
    onError: fail,
  });
  const hold = trpc.settlements.settlement.hold.useMutation({ onSuccess: onDone, onError: fail });
  const cancel = trpc.settlements.settlement.cancel.useMutation({
    onSuccess: (r) => {
      // The employment could not be put back: say so plainly (it is changed on the organisation screens).
      if (r.employment.startsWith('kept_'))
        toast({ title: t(`cancelKept.${r.employment as 'kept_seat_taken'}`), tone: 'warning' });
      onDone();
    },
    onError: fail,
  });
  const reopen = trpc.settlements.settlement.reopen.useMutation({
    onSuccess: onDone,
    onError: fail,
  });
  const waive = trpc.settlements.settlement.waiveNotice.useMutation({
    onSuccess: onDone,
    onError: fail,
  });
  const busy =
    sendBack.isPending || hold.isPending || cancel.isPending || reopen.isPending || waive.isPending;
  const submit = () => {
    const value = text.trim();
    if (kind === 'sendBack') sendBack.mutate({ id, comment: value });
    else if (kind === 'hold') hold.mutate({ id, onHold: true, reason: value });
    else if (kind === 'reopen') reopen.mutate({ id, reason: value });
    else if (kind === 'waiveNotice') waive.mutate({ id, reason: value });
    else cancel.mutate({ id, reason: value });
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={t(`${kind}.title`)}
        description={t(`${kind}.text`)}
        size="sm"
        footer={
          <>
            <Button onClick={onClose}>{t('close')}</Button>
            <Button
              variant="primary"
              disabled={text.trim().length < (kind === 'waiveNotice' ? 5 : 3)}
              loading={busy}
              onClick={submit}
              data-testid="dialog-confirm"
            >
              {t(`${kind}.action`)}
            </Button>
          </>
        }
      >
        <Field label={t(`${kind}.label`)}>
          <Textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            maxLength={200}
            rows={3}
            data-testid="dialog-text"
          />
        </Field>
      </DialogContent>
    </Dialog>
  );
}

function RecoveredDialog({
  id,
  onClose,
  onDone,
}: {
  id: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const t = useTranslations('settlements.dialog.recovered');
  const tc = useTranslations('settlements.dialog');
  const errorText = useErrorText();
  const today = trpc.settlements.settlement.today.useQuery(undefined, { retry: false });
  const [on, setOn] = useState<string | null>(null);
  const [reference, setReference] = useState('');
  const record = trpc.settlements.settlement.recordRecovery.useMutation({
    onSuccess: onDone,
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const date = on ?? today.data ?? null;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={t('title')}
        description={t('text')}
        size="sm"
        footer={
          <>
            <Button onClick={onClose}>{tc('close')}</Button>
            <Button
              variant="primary"
              disabled={!date || reference.trim().length < 3}
              loading={record.isPending}
              onClick={() =>
                date && record.mutate({ id, receivedOn: date, reference: reference.trim() })
              }
            >
              {t('action')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Field label={t('date')}>
            <DatePicker
              clearable={false}
              value={date}
              onValueChange={setOn}
              {...(today.data ? { today: today.data, max: today.data } : {})}
            />
          </Field>
          <Field label={t('reference')}>
            <Input
              value={reference}
              onChange={(e) => setReference(e.target.value)}
              maxLength={60}
            />
          </Field>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Facts({ view }: { view: SettlementView }) {
  const t = useTranslations('settlements.facts');
  const day = useDayLabel();
  const tr = useTranslations('settlements.rule');
  return (
    <Card padding="md" data-testid="facts">
      <CardHeader title={t('title')} />
      <DescriptionList
        items={[
          { label: t('lastDay'), value: day(view.lastWorkingDay) },
          {
            label: t('dueOn'),
            value: view.dueOn
              ? `${day(view.dueOn)}${view.dueRule ? ` · ${tr(view.dueRule as 'wage_payment')}` : ''}`
              : t('noDue'),
          },
          {
            label: t('notice'),
            value: t('noticeValue', {
              served: view.noticeServedDays,
              required: view.noticeRequiredDays,
            }),
          },
          { label: t('employment'), value: view.fixedTerm ? t('fixedTerm') : t('permanent') },
          ...(view.paidOn ? [{ label: t('paidOn'), value: day(view.paidOn) }] : []),
          ...(view.recoveredOn
            ? [
                {
                  label: t('recoveredOn'),
                  value: `${day(view.recoveredOn)} · ${view.recoveryReference ?? ''}`,
                },
              ]
            : []),
        ]}
      />
    </Card>
  );
}

function Recoveries({ view, reason }: { view: SettlementView; reason: string | null }) {
  const t = useTranslations('settlements.recoveries');
  const tt = useTranslations('settlements.recoveryType');
  const errorText = useErrorText();
  const money = useMoney();
  const utils = trpc.useUtils();
  const [label, setLabel] = useState('');
  const [amount, setAmount] = useState('');
  const [type, setType] = useState<(typeof RECOVERY_TYPES)[number]>('asset');
  const editable = view.status === 'draft' && view.can.compute;
  const fail = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });
  // The register is the source once there is a clearance (WP-54): that refusal stays on the card.
  const [refused, setRefused] = useState<string | null>(null);
  const add = trpc.settlements.settlement.addRecovery.useMutation({
    onSuccess: () => {
      setRefused(null);
      setLabel('');
      setAmount('');
      toast({ title: t('added'), tone: 'positive' });
      void utils.settlements.invalidate();
    },
    onError: (error) => {
      if (error.message === 'errors.settlements.assetInClearance') setRefused(errorText(error));
      else fail(error);
    },
  });
  const remove = trpc.settlements.settlement.removeRecovery.useMutation({
    onSuccess: () => void utils.settlements.invalidate(),
    onError: fail,
  });
  const paise = rupeesToPaise(amount);
  const list = view.recoveries ?? [];
  // Lines the asset register decided (WP-54): never typed or removed here, shown apart.
  const register = view.assetRecoveries ?? [];
  // Amounts arrive with the figures, once a reason was given.
  const figures = trpc.settlements.settlement.figures.useQuery(
    { id: view.id, reason: reason ?? '' },
    // Each fetch is logged as an opening: no refetch on focus or reconnect.
    { retry: false, enabled: !!reason, refetchOnWindowFocus: false, refetchOnReconnect: false },
  );
  const amounts = new Map(
    ((figures.data as unknown as WireFigures | undefined)?.recoveries ?? []).map((r) => [
      r.id,
      r.amount,
    ]),
  );
  const registerAmounts = new Map(
    ((figures.data as unknown as WireFigures | undefined)?.assetRecoveries ?? []).map((r) => [
      r.id,
      r.amount,
    ]),
  );
  const late = (figures.data as unknown as WireFigures | undefined)?.lateRecoveries ?? [];
  const nothing = list.length === 0 && register.length === 0 && late.length === 0;
  if (!editable && nothing && view.lateRecoveries.length === 0) return null;
  return (
    <Card padding="md" data-testid="recoveries">
      <CardHeader title={t('title')} subtitle={t('subtitle')} />
      {late.length > 0 && (
        <ul className="mb-4 flex flex-col divide-y divide-border" data-testid="late-lines">
          {late.map((l) => (
            <li key={l.id} className="flex items-center gap-3 py-2">
              <span className="min-w-0 flex-1">
                <span className="block text-body">{l.label}</span>
                <span className="block text-caption text-text-2">
                  {l.recorded ? t('lateDue') : t('lateMissing')}
                </span>
              </span>
              <span className="num">{money(l.amount)}</span>
            </li>
          ))}
        </ul>
      )}
      {late.some((l) => l.recorded) && (
        <p className="mb-4 flex justify-between text-body" data-testid="still-due">
          <span>{t('stillDue')}</span>
          <span className="num">
            {money((figures.data as unknown as WireFigures | undefined)?.amountDue)}
          </span>
        </p>
      )}
      {register.length > 0 && (
        <>
          <h3 className="mb-1 text-callout text-text-2">{t('fromRegister')}</h3>
          <ul
            className="mb-4 flex flex-col divide-y divide-border"
            data-testid="register-recoveries"
          >
            {register.map((r) => (
              <li
                key={r.id}
                className="flex items-center gap-3 py-2"
                data-testid="register-recovery"
              >
                <span className="min-w-0 flex-1">
                  <span className="block text-body">{r.label}</span>
                  <span className="block text-caption text-text-2">{t('registerLine')}</span>
                </span>
                <span className="num">
                  {registerAmounts.has(r.id) ? money(registerAmounts.get(r.id)) : t('masked')}
                </span>
              </li>
            ))}
          </ul>
          {list.length > 0 && <h3 className="mb-1 text-callout text-text-2">{t('typed')}</h3>}
        </>
      )}
      {list.length > 0 && (
        <ul className="mb-4 flex flex-col divide-y divide-border">
          {list.map((r) => (
            <li key={r.id} className="flex items-center gap-3 py-2" data-testid="recovery-row">
              <span className="min-w-0 flex-1">
                <span className="block text-body">{r.label}</span>
                <span className="block text-caption text-text-2">{tt(r.type as 'asset')}</span>
              </span>
              <span className="num">
                {amounts.has(r.id) ? money(amounts.get(r.id)) : t('masked')}
              </span>
              {editable && (
                <Button
                  size="sm"
                  variant="ghost"
                  leading={<Trash2 />}
                  aria-label={t('remove', { what: r.label })}
                  loading={remove.isPending && remove.variables?.recoveryId === r.id}
                  onClick={() => remove.mutate({ id: view.id, recoveryId: r.id })}
                />
              )}
            </li>
          ))}
        </ul>
      )}
      {editable && (
        <div className="flex flex-col gap-3">
          <Field label={t('label')}>
            <Input
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              maxLength={80}
              data-testid="recovery-label"
            />
          </Field>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label={t('amount')} hint={t('amountHint')}>
              <Input
                inputMode="decimal"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                data-testid="recovery-amount"
              />
            </Field>
            <Field label={t('type')}>
              <Select
                value={type}
                onValueChange={(v) => setType(v as (typeof RECOVERY_TYPES)[number])}
                options={RECOVERY_TYPES.map((x) => ({ value: x, label: tt(x) }))}
                aria-label={t('type')}
              />
            </Field>
          </div>
          <div>
            <Button
              disabled={label.trim().length < 2 || !paise}
              loading={add.isPending}
              onClick={() =>
                paise && add.mutate({ id: view.id, label: label.trim(), amount: paise, type })
              }
              data-testid="recovery-add"
            >
              {t('add')}
            </Button>
          </div>
          {refused && type === 'asset' && <Banner tone="warning" title={refused} />}
        </div>
      )}
    </Card>
  );
}

function Trail({ view }: { view: SettlementView }) {
  const t = useTranslations('settlements.trail');
  const locale = DATE_LOCALE;
  const when = (iso: string) =>
    new Intl.DateTimeFormat(locale, {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone: 'Asia/Kolkata',
    }).format(new Date(iso));
  return (
    <Card padding="md" data-testid="trail">
      <CardHeader title={t('title')} />
      <Timeline
        items={view.trail.map((e, i) => ({
          id: `${i}`,
          title: t.has(e.action as never) ? t(e.action as never) : t('other'),
          time: when(e.at),
          dateTime: e.at,
          ...(e.actor ? { actor: e.actor } : {}),
          ...(e.comment ? { body: e.comment } : {}),
        }))}
      />
    </Card>
  );
}

// ---------------------------------------------------------------------------------------------
// Figures

type Group = 'final' | 'settlement' | 'inputs' | 'statutory' | 'recoveries' | 'employer';

function groupOf(line: WireLine): Group {
  if (line.effect === 'employer') return 'employer';
  if (line.code.startsWith('oneoff.src.settlement.')) return 'settlement';
  if (line.code.startsWith('recovery.') || line.section === 'recoveries') return 'recoveries';
  if (line.effect === 'deduction') return 'statutory';
  if (line.code.startsWith('oneoff.src.')) return 'inputs';
  return 'final';
}

function Figures({ id, name, reason }: { id: string; name: string; reason: string }) {
  const t = useTranslations('settlements.figures');
  const errorText = useErrorText();
  const money = useMoney();
  const month = useMonthLabel();
  const query = trpc.settlements.settlement.figures.useQuery(
    { id, reason },
    // Each fetch is logged as an opening: no refetch on focus or reconnect.
    { retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false },
  );
  if (query.isLoading) return <Skeleton className="h-96" rounded="card" />;
  if (query.isLoadingError) return <LoadError query={query} title={errorText(query.error)} />;
  const data = query.data as unknown as WireFigures;
  const r = data.result;
  // A refresh that failed leaves the figures on screen with the error above them.
  const failed = query.isError ? <LoadError query={query} title={errorText(query.error)} /> : null;
  if (!r)
    return (
      <div className="flex flex-col gap-6">
        {failed}
        <Banner tone="info" title={t('notComputed')} />
      </div>
    );
  const groups: Group[] = ['final', 'settlement', 'inputs', 'statutory', 'recoveries', 'employer'];
  const net = BigInt(r.totals.net);
  const unbalanced = r.issues.find((i) => i.code === 'PAID_MONTH_UNBALANCED');
  // What is due less what these figures and the pay already made come to: either way round.
  const gap = BigInt(unbalanced?.params['amount'] ?? '0');
  return (
    <div className="flex flex-col gap-6" data-testid="figures">
      {failed}
      {unbalanced && (
        <Banner
          tone="negative"
          title={t(gap < 0n ? 'unbalancedOver' : 'unbalancedShort', {
            amount: money(String(gap < 0n ? -gap : gap)),
          })}
        />
      )}
      <Card padding="md" data-testid="totals">
        <CardHeader title={t('totals')} />
        <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Total testId="total-paid-now" label={t('paidNow')} value={money(r.totals.paidNow)} />
          <Total testId="total-held" label={t('heldSalary')} value={money(r.totals.heldSalary)} />
          <Total testId="total-payable" label={t('payable')} value={money(r.totals.payable)} />
          <Total
            testId="total-recoverable"
            label={t('recoverable')}
            value={money(r.totals.recoverable)}
          />
          <Total
            strong
            className="sm:col-span-2"
            testId="net"
            negative={net < 0n}
            label={net < 0n ? t('owes', { name }) : t('net')}
            value={money((net < 0n ? -net : net).toString())}
          />
        </dl>
      </Card>
      <Parts result={r} />
      {(data.leftOut?.length ?? 0) > 0 && (
        <Card padding="none" data-testid="left-out">
          <div className="px-4 pt-4">
            <CardHeader title={t('leftOut')} subtitle={t('leftOutText')} />
          </div>
          <ul className="divide-y divide-border">
            {data.leftOut!.map((x, i) => (
              <li key={`${x.label}-${i}`} className="flex items-center gap-4 px-4 py-3">
                <span className="min-w-0 flex-1 break-words">{x.label}</span>
                <span className="num font-medium">{money(x.amount)}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {(data.handClosed?.length ?? 0) > 0 && (
        <Card padding="none" data-testid="hand-closed">
          <div className="px-4 pt-4">
            <CardHeader title={t('handClosed')} subtitle={t('handClosedText')} />
          </div>
          <ul className="divide-y divide-border">
            {data.handClosed!.map((x) => (
              <li key={x.id} className="flex items-center gap-4 px-4 py-3">
                <span className="min-w-0 flex-1 break-words">{x.text}</span>
                <span className="num font-medium">
                  {x.amount === null ? t('handClosedNoAmount') : money(x.amount)}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {groups.map((g) => {
        const lines = r.lines.filter((l) => groupOf(l) === g && l.amount !== '0');
        if (lines.length === 0) return null;
        return (
          <Card key={g} padding="none" data-testid={`group-${g}`}>
            <div className="px-4 pt-4">
              <CardHeader title={t(`group.${g}`)} />
            </div>
            <ul className="divide-y divide-border">
              {lines.map((l) => (
                <LineRow key={l.code} line={l} />
              ))}
            </ul>
          </Card>
        );
      })}
      {r.heldSalary.length > 0 && (
        <Card padding="none" data-testid="group-held">
          <div className="px-4 pt-4">
            <CardHeader title={t('group.held')} subtitle={t('heldText')} />
          </div>
          <ul className="divide-y divide-border">
            {r.heldSalary.map((h) => (
              <li key={h.periodFrom} className="flex items-center gap-4 px-4 py-3">
                <span className="flex-1">
                  {t('heldMonth', { month: month(h.periodFrom, true) })}
                </span>
                <span className="num font-medium">{money(h.net)}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}

function Total({
  label,
  value,
  strong,
  className,
  testId,
  negative,
}: {
  label: string;
  value: string;
  strong?: boolean;
  className?: string;
  testId?: string;
  negative?: boolean;
}) {
  return (
    <div
      className={cn('flex items-baseline justify-between gap-3', className)}
      {...(testId ? { 'data-testid': testId } : {})}
      {...(negative !== undefined ? { 'data-negative': negative } : {})}
    >
      <dt className={cn('text-callout text-text-2', strong && 'text-body font-semibold text-text')}>
        {label}
      </dt>
      <dd className={cn('num', strong ? 'text-headline' : 'text-body')}>{value}</dd>
    </div>
  );
}

function Parts({ result }: { result: WireResult }) {
  const t = useTranslations('settlements.parts');
  const money = useMoney();
  const tn = useTranslations('settlements.noticeTreatment');
  const g = result.gratuity;
  const b = result.bonus;
  const s = result.service;
  return (
    <Card padding="md" data-testid="parts">
      <CardHeader title={t('title')} />
      <DescriptionList
        columns={2}
        items={[
          {
            label: t('service'),
            value: t('serviceValue', {
              years: s.completedYears,
              months: s.extraMonths,
              days: s.extraDays,
            }),
          },
          {
            label: t('notice'),
            value: `${t('noticeValue', { served: result.notice.servedDays, required: result.notice.requiredDays })} · ${tn(result.notice.treatment)}`,
          },
          {
            label: t('gratuity'),
            value: !g
              ? t('gratuityNone')
              : g.eligible
                ? `${money(g.amount)} · ${t('years', { years: g.countableYears })}${g.ceilingReached ? ` · ${t('ceiling')}` : ''}`
                : t('gratuityNotEligible', { years: g.serviceYears }),
          },
          {
            label: t('bonus'),
            value: !b
              ? t('bonusNone')
              : b.eligible
                ? `${money(b.bonus)} · ${t('rate', { rate: b.rateApplied })}`
                : t(`exclusion.${(b.exclusion ?? 'no_wages') as 'no_wages'}`),
          },
          ...(b && b.exGratia !== '0' ? [{ label: t('exGratia'), value: money(b.exGratia) }] : []),
          ...result.encashment
            .filter((e) => e.days !== '0')
            .map((e) => ({
              label: t('encashment', { leave: e.label }),
              value: `${money(e.amount)} · ${t('days', { days: e.days })}`,
            })),
        ]}
      />
    </Card>
  );
}

function useLineWords() {
  const ti = useTranslations('settlements.item');
  const tp = useTranslations('settlements.part');
  const month = useMonthLabel();
  return (line: WireLine): string => {
    if (line.labelKey.startsWith('settlement.item.')) {
      const key = line.labelKey.slice('settlement.item.'.length);
      const q = { ...(line.labelParams ?? {}) };
      const part = q['part'] && q['part'] !== 'all' ? tp(q['part'] as 'exempt') : '';
      const words = ti.has(key as never)
        ? (ti as unknown as (k: string, v: Record<string, string>) => string)(key, q)
        : line.labelKey;
      return part ? `${words} ${part}` : words;
    }
    return lineWords(
      { code: line.code, labelKey: line.labelKey, labelParams: line.labelParams ?? {} },
      (d) => month(d, true),
    );
  };
}

function useBlockTitle() {
  const t = useTranslations('settlements.explain');
  return (block: WireBlock): string => {
    if (block.title.startsWith('settlement.explain.')) {
      const key = block.title.slice('settlement.explain.'.length);
      return t.has(key as never) ? t(key as never) : t('other');
    }
    if (block.title.startsWith('policy:')) return t('policy');
    if (block.title.startsWith('components:separation_tax')) return t('exemption');
    if (block.title.startsWith('components:gratuity')) return t('gratuity');
    if (block.title.startsWith('components:bonus') || block.title.startsWith('formula:bonus')) {
      const monthParam = block.params?.month;
      return monthParam ? t('bonusMonth', { month: monthParam }) : t('bonus');
    }
    return blockWords(block.title);
  };
}

function LineRow({ line }: { line: WireLine }) {
  const t = useTranslations('settlements.line');
  const money = useMoney();
  const words = useLineWords();
  const title = useBlockTitle();
  const smooth = usePreset('smooth');
  const [open, setOpen] = useState(false);
  const detail = line.explain.some((b) => b.steps.length > 0);
  return (
    <li data-testid="line">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3">
        <span className="min-w-0 basis-full sm:basis-0 sm:flex-1">
          <span className="block text-body">{words(line)}</span>
          {line.requested && line.requested !== line.amount && (
            <span className="block text-caption text-text-2">
              {t('was', { amount: money(line.requested), paid: money(line.amount) })}
            </span>
          )}
        </span>
        <span className="num text-body font-medium">{money(line.amount)}</span>
        {detail && (
          <Button
            size="sm"
            variant="ghost"
            aria-expanded={open}
            leading={open ? <ChevronUp /> : <ChevronDown />}
            onClick={() => setOpen((v) => !v)}
            className="ml-auto sm:ml-0"
            data-testid="line-toggle"
          >
            {open ? t('hide') : t('show')}
          </Button>
        )}
      </div>
      <AnimatePresence initial={false}>
        {open && (
          <m.div
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={smooth}
            className="border-t border-border bg-surface-2 px-4 py-3"
            data-testid="line-detail"
          >
            {line.explain.map((block, i) => (
              <div key={i} className="mb-2 last:mb-0">
                <p className="text-caption font-medium text-text-2">{title(block)}</p>
                <ol className="mt-1 min-w-0 break-words font-mono text-caption">
                  {block.steps.map((step, j) => (
                    <li
                      key={j}
                      style={{ paddingLeft: `${Math.min(step.depth, 6) * 12}px` }}
                      className="text-text-2"
                    >
                      <span className="text-text">{step.text}</span> ={' '}
                      <span className="num text-text">{step.value}</span>
                    </li>
                  ))}
                </ol>
              </div>
            ))}
          </m.div>
        )}
      </AnimatePresence>
    </li>
  );
}
