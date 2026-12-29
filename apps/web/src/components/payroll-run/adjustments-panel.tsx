'use client';

import { SALARY_DAYS_WORKED } from '@solarhr/module-payroll-run/client';
import {
  Badge,
  Banner,
  Button,
  CardHeader,
  ConfirmDialog,
  Dialog,
  DialogContent,
  EmptyState,
  Field,
  Input,
  Select,
  Skeleton,
  Textarea,
  toast,
} from '@solarhr/ui';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { ApprovalCard, ApprovalDecisionBar, type ApprovalTexts } from '../hiring/approval-card';
import {
  rupeesToPaise,
  useErrorText,
  useMoney,
  useMonthLabel,
  useRunAccess,
  type AdjustmentRow,
  type HoldRow,
  type PersonRow,
  type RunDetail,
} from './hooks';
import { useAsk } from './use-ask';
import { useLostRefusal } from './use-lost-refusal';

const TONE = {
  pending: 'warning',
  approved: 'positive',
  rejected: 'negative',
  withdrawn: 'neutral',
  sent_back: 'warning',
  released: 'positive',
} as const;

/** One-off earnings and deductions, held pay and the release of held pay from earlier runs. */
export function AdjustmentsPanel({ run }: { run: RunDetail }) {
  const access = useRunAccess();
  const people = trpc.payrollRun.runs.people.useQuery({ runId: run.id }, { retry: false });
  return (
    <div className="flex flex-col gap-8">
      {access.adjustmentRead && <Adjustments run={run} people={people.data ?? []} />}
      {access.holdRead && <Holds run={run} people={people.data ?? []} />}
      {run.status === 'draft' && access.holdRead && run.kind !== 'off_cycle' && (
        <Releases run={run} />
      )}
    </div>
  );
}

function Adjustments({ run, people }: { run: RunDetail; people: PersonRow[] }) {
  const t = useTranslations('payrollRun.adjustments');
  const errorText = useErrorText();
  const access = useRunAccess();
  const money = useMoney();
  const utils = trpc.useUtils();
  const list = trpc.payrollRun.adjustments.list.useQuery({ runId: run.id }, { retry: false });
  const [adding, setAdding] = useState(false);
  const withdrawing = useAsk<AdjustmentRow>();
  const withdraw = trpc.payrollRun.adjustments.withdraw.useMutation({
    onSuccess: () => void utils.payrollRun.invalidate(),
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const texts: ApprovalTexts = {
    makerCannotApprove: t('approval.makerCannotApprove'),
    rejectTitle: t('approval.rejectTitle'),
    rejectBody: t('approval.rejectBody'),
    sendBackTitle: t('approval.sendBackTitle'),
    sendBackBody: t('approval.sendBackBody'),
  };
  const canAdd = access.adjustmentRequest && run.status === 'draft';
  return (
    <section
      aria-labelledby="adj-heading"
      className="flex flex-col gap-3"
      data-testid="adjustments"
    >
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="adj-heading" className="text-title-2">
            {t('title')}
          </h2>
          <p className="text-callout text-text-2">{t('text')}</p>
        </div>
        {canAdd && (
          <Button leading={<Plus />} onClick={() => setAdding(true)} data-testid="add-adjustment">
            {t('add')}
          </Button>
        )}
      </div>
      {list.isLoading && <Skeleton className="h-24" rounded="card" />}
      {list.isError && <LoadError query={list} title={errorText(list.error)} />}
      {list.data && list.data.length === 0 && (
        <EmptyState illustration="documents" title={t('empty')} compact />
      )}
      <ul className="divide-y divide-border border-y border-border empty:hidden">
        {(list.data ?? []).map((a) => (
          <li key={a.id} className="py-3" data-testid="adjustment" data-status={a.status}>
            <div className="flex flex-wrap items-center gap-3">
              <div className="min-w-0 basis-full flex-1 sm:basis-0">
                <p className="text-headline">
                  {a.typeLabel} · {a.personName}
                </p>
                <p className="text-callout text-text-2">{a.reason}</p>
                <p className="text-caption text-text-2">{t('by', { name: a.requestedBy })}</p>
              </div>
              {a.amount !== null ? (
                <span className="num text-headline">{money(a.amount)}</span>
              ) : (
                <span className="text-callout text-text-2">{t('noFigures')}</span>
              )}
              <Badge tone={TONE[a.status as keyof typeof TONE]}>
                {t(`status_${a.status}` as never)}
              </Badge>
              {a.status === 'pending' && canAdd && (
                <Button size="sm" variant="ghost" onClick={() => withdrawing.ask(a)}>
                  {t('withdraw')}
                </Button>
              )}
            </div>
            {a.status === 'pending' && a.typeKey === SALARY_DAYS_WORKED.key && (
              <DaysWorkedNote paidDays={a.paidDays} />
            )}
            {a.status === 'pending' && a.approvalId && (
              <div className="mt-3 flex flex-col gap-3" data-testid="approval">
                <ApprovalCard requestId={a.approvalId} texts={texts} />
                <div className="flex flex-wrap items-center justify-end gap-2">
                  <ApprovalDecisionBar
                    requestId={a.approvalId}
                    texts={texts}
                    onDecided={() => void utils.payrollRun.invalidate()}
                  />
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>
      <ConfirmDialog
        open={withdrawing.asked !== null}
        onOpenChange={withdrawing.onOpenChange}
        title={t('withdrawTitle')}
        description={t('withdrawText', {
          type: withdrawing.asked?.typeLabel ?? '',
          name: withdrawing.asked?.personName ?? '',
          amount: money(withdrawing.asked?.amount),
        })}
        confirmLabel={t('withdraw')}
        cancelLabel={t('keep')}
        destructive
        onConfirm={() =>
          withdrawing.asked && withdraw.mutate({ adjustmentId: withdrawing.asked.id })
        }
      />
      {adding && <AdjustmentDialog run={run} people={people} onClose={() => setAdding(false)} />}
    </section>
  );
}

/** Nothing stops this one-off paying days the month's run already paid, so it says so. */
function DaysWorkedNote({ paidDays }: { paidDays: string | null | undefined }) {
  const t = useTranslations('payrollRun.adjustments');
  return (
    <div
      className="mt-3 rounded-control bg-surface-2 px-3 py-2 text-callout"
      data-testid="days-worked-note"
    >
      <p>{t('daysWorked')}</p>
      {paidDays != null && (
        <p className="text-text-2">{t('daysPaid', { days: Number(paidDays) })}</p>
      )}
    </div>
  );
}

function AdjustmentDialog({
  run,
  people,
  onClose,
}: {
  run: RunDetail;
  people: PersonRow[];
  onClose: () => void;
}) {
  const t = useTranslations('payrollRun.adjustments');
  const tc = useTranslations('payrollRun.common');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const types = trpc.payrollRun.adjustments.types.useQuery(undefined, { retry: false });
  const usable = (types.data ?? []).filter((x) => x.active);
  const choices = people.filter((p) => p.mode !== 'release' && p.state !== 'excluded');
  const [personId, setPersonId] = useState('');
  const [typeId, setTypeId] = useState('');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const person = personId || choices[0]?.personId || '';
  const type = typeId || usable[0]?.id || '';
  const paise = rupeesToPaise(amount);
  const forDays = usable.find((x) => x.id === type)?.key === SALARY_DAYS_WORKED.key;
  const paidDays = trpc.payrollRun.adjustments.paidDays.useQuery(
    { runId: run.id, personId: person },
    { enabled: forDays && !!person, retry: false },
  );
  const lost = useLostRefusal(errorText);
  const create = trpc.payrollRun.adjustments.request.useMutation({
    onError: lost.onError,
    onSuccess: () => {
      toast({ title: t('sent'), tone: 'positive' });
      void utils.payrollRun.invalidate();
      onClose();
    },
  });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={t('dialogTitle')}
        size="md"
        footer={
          <>
            <Button onClick={onClose}>{tc('cancel')}</Button>
            <Button
              variant="primary"
              disabled={!person || !type || !paise || reason.trim().length < 5}
              loading={create.isPending}
              onClick={() =>
                paise &&
                create.mutate({
                  runId: run.id,
                  personId: person,
                  typeId: type,
                  amount: paise,
                  reason: reason.trim(),
                })
              }
              data-testid="adjustment-send"
            >
              {t('action')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          {create.isError && <Banner tone="negative" title={errorText(create.error)} />}
          <Field label={t('person')}>
            <Select
              value={person}
              onValueChange={setPersonId}
              options={choices.map((p) => ({ value: p.personId, label: p.personName }))}
              aria-label={t('person')}
            />
          </Field>
          <Field label={t('type')}>
            <Select
              value={type}
              onValueChange={setTypeId}
              options={usable.map((x) => ({
                value: x.id,
                label: `${x.label} · ${t(`kind_${x.kind}` as never)}`,
              }))}
              aria-label={t('type')}
            />
          </Field>
          {forDays && <DaysWorkedNote paidDays={paidDays.data} />}
          <Field
            label={t('amount')}
            hint={t('amountHint')}
            error={amount.trim() && !paise ? t('amountInvalid') : undefined}
          >
            <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </Field>
          <Field label={t('reason')}>
            <Textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={3}
              maxLength={300}
            />
          </Field>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Holds({ run, people }: { run: RunDetail; people: PersonRow[] }) {
  const t = useTranslations('payrollRun.holds');
  const errorText = useErrorText();
  const access = useRunAccess();
  const utils = trpc.useUtils();
  const list = trpc.payrollRun.holds.list.useQuery({ runId: run.id }, { retry: false });
  const [holding, setHolding] = useState(false);
  const lifting = useAsk<HoldRow>();
  const lift = trpc.payrollRun.holds.lift.useMutation({
    onSuccess: () => {
      toast({ title: t('lifted') });
      void utils.payrollRun.invalidate();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const texts: ApprovalTexts = {
    makerCannotApprove: t('approval.makerCannotApprove'),
    rejectTitle: t('approval.rejectTitle'),
    rejectBody: t('approval.rejectBody'),
    sendBackTitle: t('approval.sendBackTitle'),
    sendBackBody: t('approval.sendBackBody'),
  };
  const canHold = access.holdRequest && run.status === 'draft';
  return (
    <section aria-labelledby="hold-heading" className="flex flex-col gap-3" data-testid="holds">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="hold-heading" className="text-title-2">
            {t('title')}
          </h2>
          <p className="text-callout text-text-2">{t('text')}</p>
        </div>
        {canHold && (
          <Button onClick={() => setHolding(true)} data-testid="add-hold">
            {t('hold')}
          </Button>
        )}
      </div>
      {list.isError && <LoadError query={list} title={errorText(list.error)} />}
      {list.data && list.data.length === 0 && (
        <EmptyState illustration="done" title={t('empty')} compact />
      )}
      <ul className="divide-y divide-border border-y border-border empty:hidden">
        {(list.data ?? []).map((h: HoldRow) => (
          <li key={h.id} className="py-3" data-testid="hold" data-status={h.status}>
            <div className="flex flex-wrap items-center gap-3">
              <div className="min-w-0 basis-full flex-1 sm:basis-0">
                <p className="text-headline">{h.personName}</p>
                <p className="text-callout text-text-2">{h.reason}</p>
              </div>
              <Badge tone={TONE[h.status as keyof typeof TONE]}>
                {t(`status_${h.status}` as never)}
              </Badge>
              {canHold && (h.status === 'pending' || h.status === 'approved') && (
                <Button size="sm" variant="ghost" onClick={() => lifting.ask(h)}>
                  {t('lift')}
                </Button>
              )}
            </div>
            {h.status === 'pending' && h.approvalId && (
              <div className="mt-3 flex flex-col gap-3" data-testid="approval">
                <ApprovalCard requestId={h.approvalId} texts={texts} />
                <div className="flex flex-wrap items-center justify-end gap-2">
                  <ApprovalDecisionBar
                    requestId={h.approvalId}
                    texts={texts}
                    onDecided={() => void utils.payrollRun.invalidate()}
                  />
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>
      <ConfirmDialog
        open={lifting.asked !== null}
        onOpenChange={lifting.onOpenChange}
        title={t('liftTitle', { name: lifting.asked?.personName ?? '' })}
        description={t('liftText')}
        confirmLabel={t('lift')}
        cancelLabel={t('keep')}
        destructive
        onConfirm={() => lifting.asked && lift.mutate({ holdId: lifting.asked.id })}
      />
      {holding && <HoldDialog run={run} people={people} onClose={() => setHolding(false)} />}
    </section>
  );
}

function HoldDialog({
  run,
  people,
  onClose,
}: {
  run: RunDetail;
  people: PersonRow[];
  onClose: () => void;
}) {
  const t = useTranslations('payrollRun.holds');
  const tc = useTranslations('payrollRun.common');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const choices = people.filter((p) => p.state === 'included' && p.mode !== 'release');
  const [personId, setPersonId] = useState('');
  const [reason, setReason] = useState('');
  const person = personId || choices[0]?.personId || '';
  const name = choices.find((p) => p.personId === person)?.personName ?? '';
  const lost = useLostRefusal(errorText);
  const request = trpc.payrollRun.holds.request.useMutation({
    onError: lost.onError,
    onSuccess: () => {
      toast({ title: t('sent'), tone: 'positive' });
      void utils.payrollRun.invalidate();
      onClose();
    },
  });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={t('dialogTitle', { name })}
        size="sm"
        footer={
          <>
            <Button onClick={onClose}>{tc('cancel')}</Button>
            <Button
              variant="primary"
              disabled={!person || reason.trim().length < 5}
              loading={request.isPending}
              onClick={() =>
                request.mutate({ runId: run.id, personId: person, reason: reason.trim() })
              }
              data-testid="hold-send"
            >
              {t('action')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          {request.isError && <Banner tone="negative" title={errorText(request.error)} />}
          <Field label="">
            <Select
              value={person}
              onValueChange={setPersonId}
              options={choices.map((p) => ({ value: p.personId, label: p.personName }))}
              aria-label={t('hold')}
            />
          </Field>
          <Field label={t('reason')}>
            <Textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={3}
              maxLength={300}
            />
          </Field>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Held pay from earlier runs of the pay group, to pay in this one. */
function Releases({ run }: { run: RunDetail }) {
  const t = useTranslations('payrollRun.holds');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const month = useMonthLabel();
  const releasable = trpc.payrollRun.holds.releasable.useQuery(
    { payGroupId: run.payGroupId },
    { retry: false },
  );
  const people = trpc.payrollRun.runs.people.useQuery({ runId: run.id }, { retry: false });
  const chosen = new Set((people.data ?? []).filter((p) => p.releasesHold).map((p) => p.personId));
  const onError = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });
  const done = () => void utils.payrollRun.invalidate();
  const select = trpc.payrollRun.holds.select.useMutation({ onSuccess: done, onError });
  const unselect = trpc.payrollRun.holds.unselect.useMutation({ onSuccess: done, onError });
  const dropping = useAsk<{ personId: string; personName: string }>();
  const list = releasable.data ?? [];
  if (list.length === 0 && chosen.size === 0 && !releasable.isError) return null;
  return (
    <section aria-labelledby="rel-heading" className="flex flex-col gap-3" data-testid="releases">
      <div>
        <h2 id="rel-heading" className="text-title-2">
          {t('releaseTitle')}
        </h2>
        <p className="text-callout text-text-2">{t('releaseText')}</p>
      </div>
      {releasable.isError && <LoadError query={releasable} title={errorText(releasable.error)} />}
      <ul className="divide-y divide-border border-y border-border empty:hidden">
        {list.map((h) => (
          <li key={h.id} className="py-3" data-testid="releasable">
            <div className="flex flex-wrap items-center gap-3">
              <div className="min-w-0 basis-full flex-1 sm:basis-0">
                <p className="text-headline">{h.personName}</p>
                <p className="text-callout text-text-2">
                  {t('heldIn', { period: month(h.periodFrom, true) })} · {h.reason}
                </p>
              </div>
              <Button
                size="sm"
                loading={select.isPending}
                onClick={() => select.mutate({ runId: run.id, holdId: h.id })}
                data-testid="release"
              >
                {t('release')}
              </Button>
            </div>
          </li>
        ))}
        {(people.data ?? [])
          .filter((p) => p.releasesHold)
          .map((p) => (
            <li key={p.personId} className="py-3" data-testid="release-chosen">
              <div className="flex flex-wrap items-center gap-3">
                <p className="min-w-0 basis-full flex-1 text-headline sm:basis-0">{p.personName}</p>
                <Badge tone="positive">{t('chosen')}</Badge>
                <Button size="sm" variant="ghost" onClick={() => dropping.ask(p)}>
                  {t('undo')}
                </Button>
              </div>
            </li>
          ))}
      </ul>
      <ConfirmDialog
        open={dropping.asked !== null}
        onOpenChange={dropping.onOpenChange}
        title={t('undoTitle', { name: dropping.asked?.personName ?? '' })}
        description={t('undoText')}
        confirmLabel={t('undo')}
        cancelLabel={t('keep')}
        onConfirm={() =>
          dropping.asked && unselect.mutate({ runId: run.id, personId: dropping.asked.personId })
        }
      />
    </section>
  );
}

export type { AdjustmentRow };
export { CardHeader };
