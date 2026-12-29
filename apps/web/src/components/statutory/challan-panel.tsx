'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  ConfirmDialog,
  DatePicker,
  Dialog,
  DialogContent,
  Field,
  FileUploader,
  Input,
  MoneyInput,
  Textarea,
  toast,
} from '@solarhr/ui';
import { Check, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRef, useState } from 'react';
import { trpc } from '../../trpc/client';
import { putToSignedUrl } from '../documents/upload';
import { useDayLabel, useErrorText, useMoney, useStatutoryAccess, type ChallanRow } from './hooks';
import { LoadError } from '../load-error';
import { useAsk } from '../payroll-run/use-ask';
import { useLostRefusal } from '../payroll-run/use-lost-refusal';

const PROOF_TYPES = ['application/pdf', 'image/png', 'image/jpeg'];
const PROOF_MAX = 25 * 1024 * 1024;

const TONE = {
  pending: 'warning',
  confirmed: 'positive',
  rejected: 'negative',
  withdrawn: 'neutral',
} as const;

/**
 * Challan and proof: the records of filing and payment with the second person's confirmation. A record
 * is made by one person and confirmed (or turned down) by another; the screen never offers the
 * recorder a confirm button, and the server refuses it anyway.
 */
export function ChallanPanel({
  obligationId,
  today,
  dueAmount,
  filingStatus,
  proofOnly,
}: {
  obligationId: string;
  today: string;
  /** Paise of the amount due, or null when the obligation has no filing (TDS). */
  dueAmount: string | null;
  filingStatus: 'open' | 'prepared' | 'filed' | 'paid';
  proofOnly: boolean;
}) {
  const t = useTranslations('statutory.filing');
  const errorText = useErrorText();
  const access = useStatutoryAccess();
  const day = useDayLabel();
  const money = useMoney();
  const utils = trpc.useUtils();
  const list = trpc.statutory.challan.list.useQuery({ obligationId }, { retry: false });
  const [recording, setRecording] = useState<'filed' | 'paid' | null>(null);
  // The button that opened the dialog gets the focus back when it closes, for keyboard users.
  const opener = useRef<HTMLElement | null>(null);
  const closeRecording = () => {
    setRecording(null);
    const back = opener.current;
    setTimeout(() => back?.focus(), 0);
  };
  const [rejecting, setRejecting] = useState<ChallanRow | null>(null);
  const refresh = () => {
    void utils.statutory.challan.list.invalidate({ obligationId });
    void utils.statutory.filing.get.invalidate({ obligationId });
    void utils.statutory.calendar.get.invalidate();
  };
  const confirm = trpc.statutory.challan.confirm.useMutation({
    onSuccess: () => {
      toast({ title: t('confirmed'), tone: 'positive' });
      refresh();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const withdraw = trpc.statutory.challan.withdraw.useMutation({
    onSuccess: () => {
      toast({ title: t('withdrawn'), tone: 'positive' });
      refresh();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const withdrawing = useAsk<ChallanRow>();
  const rows = list.data ?? [];
  // One accent button: the first record waiting for this person's confirmation, else recording proof.
  const toConfirm = access.confirm
    ? rows.find((r) => r.status === 'pending' && !r.mine)?.id
    : undefined;
  const live = (kind: 'filed' | 'paid') =>
    rows.some((r) => r.kind === kind && (r.status === 'pending' || r.status === 'confirmed'));
  const canRecord = !proofOnly ? filingStatus !== 'open' : true;
  return (
    <div className="flex flex-col gap-4" data-testid="challan-panel">
      <div>
        <h2 className="text-headline">{t('challanTitle')}</h2>
        <p className="text-callout text-text-2">
          {proofOnly ? t('challanTextTds') : t('challanTextFiling')}
        </p>
      </div>
      {!canRecord && <Banner tone="info" title={t('nothingToRecord')} />}
      {access.record && canRecord && (
        <div className="flex flex-wrap gap-2">
          {!proofOnly && (
            <Button
              onClick={(e) => {
                opener.current = e.currentTarget;
                setRecording('filed');
              }}
              disabled={live('filed') || filingStatus !== 'prepared'}
              data-testid="record-filed"
            >
              {t('recordFiled')}
            </Button>
          )}
          <Button
            variant={proofOnly && !toConfirm ? 'primary' : 'secondary'}
            onClick={(e) => {
              opener.current = e.currentTarget;
              setRecording('paid');
            }}
            disabled={live('paid') || (!proofOnly && filingStatus === 'paid')}
            data-testid="record-paid"
          >
            {t('recordPaid')}
          </Button>
        </div>
      )}
      <h3 className="text-headline">{t('trail')}</h3>
      {list.isError && <LoadError query={list} title={errorText(list.error)} />}
      {list.data && rows.length === 0 && <p className="text-callout text-text-2">{t('noTrail')}</p>}
      <ul className="flex flex-col gap-3" data-testid="challan-trail">
        {rows.map((r) => (
          <Card key={r.id} as="li" padding="md" data-testid="challan-row" data-status={r.status}>
            <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
              <div className="min-w-0 flex-1 basis-60">
                <p className="text-headline">
                  {t('trailLine', {
                    kind: t(`trailKind.${r.kind}`),
                    date: day(r.eventDate),
                    reference: r.referenceNo,
                  })}
                </p>
                {r.amount !== null && (
                  <p className="num text-callout">
                    {r.dueAmount !== null
                      ? t('amountLine', { paid: money(r.amount), due: money(r.dueAmount) })
                      : t('amountLineNoDue', { paid: money(r.amount) })}
                  </p>
                )}
                {r.differenceReason && (
                  <p className="text-callout text-text-2">
                    {t('reasonLine', { reason: r.differenceReason })}
                  </p>
                )}
                {r.proof && <p className="text-callout text-text-2">{r.proof.fileName}</p>}
                <p className="text-callout text-text-2">
                  {t('recordedBy', { name: r.recordedBy ?? '', date: day(r.recordedOn) })}
                </p>
                {r.decidedOn && (
                  <p className="text-callout text-text-2">
                    {t('decidedBy', {
                      status: t(`trailStatus.${r.status}`),
                      name: r.decidedBy ?? '',
                      date: day(r.decidedOn),
                    })}
                  </p>
                )}
                {r.decisionComment && (
                  <p className="text-callout text-text-2">
                    {t('commentLine', { comment: r.decisionComment })}
                  </p>
                )}
              </div>
              <Badge tone={TONE[r.status]}>{t(`trailStatus.${r.status}`)}</Badge>
            </div>
            {r.status === 'pending' && (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                {access.confirm && !r.mine && (
                  <>
                    <Button
                      variant={r.id === toConfirm ? 'primary' : 'secondary'}
                      size="sm"
                      leading={<Check />}
                      loading={confirm.isPending}
                      onClick={() => confirm.mutate({ challanId: r.id })}
                      data-testid="confirm-challan"
                    >
                      {t('confirm')}
                    </Button>
                    <Button
                      size="sm"
                      leading={<X />}
                      onClick={() => setRejecting(r)}
                      data-testid="reject-challan"
                    >
                      {t('reject')}
                    </Button>
                  </>
                )}
                {r.mine && (
                  <>
                    <p className="text-callout text-text-2">{t('youRecordedIt')}</p>
                    {access.record && (
                      <Button
                        size="sm"
                        loading={withdraw.isPending}
                        onClick={() => withdrawing.ask(r)}
                      >
                        {t('withdraw')}
                      </Button>
                    )}
                  </>
                )}
              </div>
            )}
          </Card>
        ))}
      </ul>
      <ConfirmDialog
        open={withdrawing.asked !== null}
        onOpenChange={withdrawing.onOpenChange}
        title={t('withdrawTitle')}
        description={
          withdrawing.asked
            ? [
                t('trailLine', {
                  kind: t(`trailKind.${withdrawing.asked.kind}`),
                  date: day(withdrawing.asked.eventDate),
                  reference: withdrawing.asked.referenceNo,
                }),
                ...(withdrawing.asked.amount !== null
                  ? [t('amountLineNoDue', { paid: money(withdrawing.asked.amount) })]
                  : []),
                t('withdrawText'),
              ].join('. ')
            : ''
        }
        confirmLabel={t('withdraw')}
        cancelLabel={t('keepRecord')}
        destructive
        onConfirm={() => withdrawing.asked && withdraw.mutate({ challanId: withdrawing.asked.id })}
      />
      {recording && (
        <RecordDialog
          obligationId={obligationId}
          kind={recording}
          today={today}
          dueAmount={dueAmount}
          onClose={closeRecording}
          onDone={() => {
            closeRecording();
            refresh();
          }}
        />
      )}
      {rejecting && (
        <RejectDialog
          row={rejecting}
          onClose={() => setRejecting(null)}
          onDone={() => {
            setRejecting(null);
            refresh();
          }}
        />
      )}
    </div>
  );
}

function RecordDialog({
  obligationId,
  kind,
  today,
  dueAmount,
  onClose,
  onDone,
}: {
  obligationId: string;
  kind: 'filed' | 'paid';
  today: string;
  dueAmount: string | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const t = useTranslations('statutory.filing');
  const errorText = useErrorText();
  const money = useMoney();
  const [date, setDate] = useState<string | null>(today);
  const [reference, setReference] = useState('');
  const [bank, setBank] = useState('');
  const [amount, setAmount] = useState<bigint | null>(
    dueAmount !== null && kind === 'paid' ? BigInt(dueAmount) : null,
  );
  const [reason, setReason] = useState('');
  const [proof, setProof] = useState<{ id: string; name: string } | null>(null);
  const [uploading, setUploading] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const request = trpc.statutory.proof.request.useMutation();
  const complete = trpc.statutory.proof.complete.useMutation();
  const lost = useLostRefusal(errorText);
  const record = trpc.statutory.challan.record.useMutation({
    onError: lost.onError,
    onSuccess: () => {
      toast({ title: t('recorded'), tone: 'positive' });
      onDone();
    },
  });
  const differs =
    kind === 'paid' && dueAmount !== null && amount !== null && amount !== BigInt(dueAmount);
  const upload = async (files: File[]) => {
    const file = files[0];
    setProblem(null);
    if (!file) return;
    if (!PROOF_TYPES.includes(file.type) || file.size === 0 || file.size > PROOF_MAX) {
      setProblem(t('proofTypes'));
      return;
    }
    setUploading(true);
    try {
      const ticket = await request.mutateAsync({
        obligationId,
        fileName: file.name,
        mediaType: file.type,
        sizeBytes: file.size,
      });
      await putToSignedUrl(ticket.url, ticket.headers, file, () => undefined);
      const done = await complete.mutateAsync({ intentId: ticket.intentId });
      if (done.status === 'completed') setProof({ id: done.documentId, name: file.name });
      else setProblem(t('proofFailed'));
    } catch (error) {
      setProblem(errorText(error));
    } finally {
      setUploading(false);
    }
  };
  const ready =
    !!date &&
    reference.trim().length >= 3 &&
    (kind === 'filed' || amount !== null) &&
    (!differs || reason.trim().length >= 10);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={kind === 'filed' ? t('recordTitleFiled') : t('recordTitlePaid')}
        description={t('recordText')}
        footer={
          <>
            <Button onClick={onClose}>{t('cancel')}</Button>
            <Button
              variant="primary"
              disabled={!ready}
              loading={record.isPending}
              data-testid="record-save"
              onClick={() =>
                record.mutate({
                  obligationId,
                  kind,
                  eventDate: date!,
                  referenceNo: reference.trim(),
                  ...(kind === 'paid' && amount !== null ? { amount: amount.toString() } : {}),
                  ...(bank.trim() ? { bankReference: bank.trim() } : {}),
                  ...(differs ? { differenceReason: reason.trim() } : {}),
                  ...(proof ? { proofDocumentId: proof.id } : {}),
                })
              }
            >
              {t('save')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          {record.isError && <Banner tone="negative" title={errorText(record.error)} />}
          <Field label={t('date')}>
            <DatePicker
              aria-label={t('date')}
              value={date}
              onValueChange={setDate}
              max={today}
              today={today}
            />
          </Field>
          <Field label={t('reference')}>
            <Input
              value={reference}
              onChange={(e) => setReference(e.target.value)}
              maxLength={40}
              spellCheck={false}
              autoComplete="off"
              data-testid="record-reference"
            />
          </Field>
          {kind === 'paid' && (
            <>
              <Field
                label={t('amount')}
                hint={
                  dueAmount !== null ? t('amountHint', { amount: money(dueAmount) }) : undefined
                }
              >
                <MoneyInput
                  value={amount}
                  onValueChange={setAmount}
                  data-testid="record-amount"
                  aria-label={t('amount')}
                />
              </Field>
              <Field label={t('bankReference')}>
                <Input
                  value={bank}
                  onChange={(e) => setBank(e.target.value)}
                  maxLength={40}
                  spellCheck={false}
                  autoComplete="off"
                />
              </Field>
            </>
          )}
          {differs && (
            <>
              <Banner
                tone="warning"
                title={t('difference', {
                  amount: money((amount! - BigInt(dueAmount!)).toString()),
                })}
              />
              <Field label={t('differenceReason')}>
                <Textarea
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  rows={3}
                  maxLength={300}
                  data-testid="record-reason"
                />
              </Field>
            </>
          )}
          <Field label={t('proof')} hint={t('proofHint')}>
            {proof ? (
              <p className="text-callout">{t('proofDone', { name: proof.name })}</p>
            ) : (
              <FileUploader
                onFiles={(f) => void upload(f)}
                accept={PROOF_TYPES.join(',')}
                compact
                disabled={uploading}
              />
            )}
          </Field>
          {problem && <Banner tone="negative" title={problem} />}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function RejectDialog({
  row,
  onClose,
  onDone,
}: {
  row: ChallanRow;
  onClose: () => void;
  onDone: () => void;
}) {
  const t = useTranslations('statutory.filing');
  const errorText = useErrorText();
  const [comment, setComment] = useState('');
  const lost = useLostRefusal(errorText);
  const reject = trpc.statutory.challan.reject.useMutation({
    onError: lost.onError,
    onSuccess: () => {
      toast({ title: t('rejected'), tone: 'positive' });
      onDone();
    },
  });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={t('rejectTitle')}
        description={t('rejectText')}
        footer={
          <>
            <Button onClick={onClose}>{t('cancel')}</Button>
            <Button
              variant="primary"
              disabled={comment.trim().length < 3}
              loading={reject.isPending}
              onClick={() => reject.mutate({ challanId: row.id, comment: comment.trim() })}
              data-testid="reject-send"
            >
              {t('rejectSend')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          {reject.isError && <Banner tone="negative" title={errorText(reject.error)} />}
          <Field label={t('rejectComment')}>
            <Textarea
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              rows={3}
              maxLength={300}
              data-testid="reject-comment"
            />
          </Field>
        </div>
      </DialogContent>
    </Dialog>
  );
}
