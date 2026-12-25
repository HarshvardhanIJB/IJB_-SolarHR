'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  Dialog,
  DialogContent,
  DocumentViewer,
  Field,
  Input,
  Kbd,
  MoneyInput,
  Page,
  PageHeader,
  PageSkeleton,
  Textarea,
  toast,
  useHotkey,
} from '@solarhr/ui';
import { ArrowLeft, ArrowRight, Check, FileWarning, Minus, Undo2, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { DuplicateNote, PlaceNote, ReadingNote } from './bill-photo';
import { BillFlags } from './flags';
import { useDay, useErrorText, useMoney } from './hooks';
import type { BillView } from './hooks';
import { ClaimStatusBadge } from './status';

type Panel = 'none' | 'reduce' | 'reject';

/**
 * The verification desk: the bill beside what was typed, one line at a time. Keys: A accept,
 * R reject (with a reason), U reduce (amount and reason), N and P for next and previous. The
 * verifier never sees their own claim here, and the claimant sees every difference afterwards.
 */
export function VerifyDesk({ claimId }: { claimId: string }) {
  const t = useTranslations('expenses.desk');
  const router = useRouter();
  const errorText = useErrorText();
  const money = useMoney();
  const day = useDay();
  const utils = trpc.useUtils();
  const claim = trpc.expenses.claims.get.useQuery(
    { id: claimId },
    { retry: false, refetchOnWindowFocus: false },
  );
  const [index, setIndex] = useState(0);
  const [panel, setPanel] = useState<Panel>('none');
  const [amount, setAmount] = useState<bigint | null>(null);
  const [note, setNote] = useState('');
  const [fileUrl, setFileUrl] = useState<{ billId: string; url: string; fileName: string } | null>(
    null,
  );
  const [sendBackOpen, setSendBackOpen] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [comment, setComment] = useState('');
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const sendBackButton = useRef<HTMLButtonElement>(null);
  const rejectButton = useRef<HTMLButtonElement>(null);
  /** Closes the dialog and puts focus back on the button that opened it (the dialog has no trigger element of its own). */
  const closeDialog = () => {
    const back = rejectOpen ? rejectButton : sendBackButton;
    setSendBackOpen(false);
    setRejectOpen(false);
    setTimeout(() => back.current?.focus(), 0);
  };

  const fail = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });
  const refresh = () => utils.expenses.claims.get.invalidate({ id: claimId });
  const link = trpc.expenses.bills.download.useMutation({
    onSuccess: (l, v) => setFileUrl({ billId: v.billId, url: l.url, fileName: l.fileName }),
    onError: fail,
  });
  const decide = trpc.expenses.verify.decide.useMutation({
    onSuccess: async () => {
      setPanel('none');
      setNote('');
      setAmount(null);
      await refresh();
      void utils.expenses.verify.queue.invalidate();
      advance();
    },
    onError: fail,
  });
  const finish = trpc.expenses.verify.finish.useMutation({
    onSuccess: () => {
      toast({ title: t('finished'), tone: 'positive' });
      void utils.expenses.verify.queue.invalidate();
      router.push('/staff/expenses/verify');
    },
    onError: fail,
  });
  const sendBack = trpc.expenses.verify.sendBack.useMutation({
    onSuccess: () => {
      void utils.expenses.verify.queue.invalidate();
      router.push('/staff/expenses/verify');
    },
    onError: fail,
  });
  const reject = trpc.expenses.verify.reject.useMutation({
    onSuccess: () => {
      void utils.expenses.verify.queue.invalidate();
      router.push('/staff/expenses/verify');
    },
    onError: fail,
  });

  const bills = useMemo(() => claim.data?.bills ?? [], [claim.data]);
  const bill: BillView | undefined = bills[index];
  const allDecided = bills.length > 0 && bills.every((b) => b.lineStatus !== 'pending');

  useEffect(() => {
    if (bill?.hasFile && fileUrl?.billId !== bill.id && !link.isPending)
      link.mutate({ billId: bill.id });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one link per bill shown
  }, [bill?.id]);

  function advance() {
    const next = bills.findIndex((b, i) => i > index && b.lineStatus === 'pending');
    if (next >= 0) setIndex(next);
    else if (index < bills.length - 1) setIndex(index + 1);
  }
  const go = (delta: number) => {
    setPanel('none');
    setIndex((i) => Math.max(0, Math.min(bills.length - 1, i + delta)));
  };
  const busy = decide.isPending;
  const can = claim.data?.can.verify ?? false;

  useHotkey(
    'a',
    () => bill && can && !busy && decide.mutate({ billId: bill.id, decision: 'accept' }),
    { enabled: Boolean(bill) && can && panel === 'none' },
  );
  useHotkey(
    'u',
    () => {
      setPanel('reduce');
      setAmount(null);
    },
    { enabled: Boolean(bill) && can },
  );
  useHotkey(
    'r',
    () => {
      setPanel('reject');
      setTimeout(() => noteRef.current?.focus(), 0);
    },
    { enabled: Boolean(bill) && can },
  );
  useHotkey(['n', 'arrowright'], () => go(1), { enabled: Boolean(bill) });
  useHotkey(['p', 'arrowleft'], () => go(-1), { enabled: Boolean(bill) });

  if (claim.isLoading) return <PageSkeleton kind="record" label={t('loading')} />;
  if (claim.isLoadingError || !claim.data) {
    return (
      <Page>
        <LoadError query={claim} title={errorText(claim.error)} />
      </Page>
    );
  }
  const c = claim.data.claim;
  const isPdf = fileUrl?.fileName.toLowerCase().endsWith('.pdf');

  return (
    <Page width="full">
      <PageHeader
        title={c.serial ?? t('title')}
        subtitle={`${c.personName} · ${c.purpose}`}
        back={{ href: '/staff/expenses/verify', label: t('back') }}
        meta={<ClaimStatusBadge status={c.status} billsPending={c.billsPending} kind={c.kind} />}
        actions={
          c.kind === 'regular' ? (
            <>
              <Button
                leading={<Undo2 />}
                ref={sendBackButton}
                onClick={() => setSendBackOpen(true)}
                disabled={!can}
                data-testid="send-back-claim"
              >
                {t('sendBack')}
              </Button>
              <Button
                variant="destructive"
                leading={<X />}
                ref={rejectButton}
                onClick={() => setRejectOpen(true)}
                disabled={!can}
              >
                {t('rejectClaim')}
              </Button>
            </>
          ) : undefined
        }
      />
      {/* A refresh that failed leaves the claim on screen with the error above it. */}
      {claim.isError && (
        <div className="mb-4">
          <LoadError query={claim} title={errorText(claim.error)} />
        </div>
      )}
      {!can && <Banner tone="info" title={t('cannotVerify')} />}
      {c.billsPending && (
        <div className="mb-4">
          <Banner tone="warning" title={t('emergencyTitle')}>
            {t('emergencyText', { paid: c.paidPaise ? money(c.paidPaise) : money(c.claimedPaise) })}
          </Banner>
        </div>
      )}
      <ol className="mb-4 flex flex-wrap gap-2" aria-label={t('lines')}>
        {bills.map((b, i) => (
          <li key={b.id}>
            <button
              type="button"
              onClick={() => setIndex(i)}
              aria-current={i === index ? 'step' : undefined}
              data-testid="desk-line"
              data-line={b.lineNo}
              data-status={b.lineStatus}
              className="rounded-control border border-border px-3 py-1.5 text-callout aria-[current=step]:border-accent aria-[current=step]:bg-accent-soft"
            >
              {b.lineNo}
              <span className="ml-1.5">{t(`state.${b.lineStatus}` as never)}</span>
            </button>
          </li>
        ))}
      </ol>
      {bill && (
        <div className="grid gap-4 lg:grid-cols-2" data-testid="desk">
          <div className="min-h-[320px]" data-testid="desk-file">
            {bill.hasFile ? (
              fileUrl?.billId === bill.id ? (
                isPdf ? (
                  <iframe
                    title={t('billFile', { n: bill.lineNo })}
                    src={fileUrl.url}
                    className="h-[480px] w-full rounded-card border border-border bg-surface"
                  />
                ) : (
                  <DocumentViewer
                    src={fileUrl.url}
                    alt={t('billFile', { n: bill.lineNo })}
                    className="h-[480px]"
                  />
                )
              ) : (
                <Card padding="lg">{t('loadingFile')}</Card>
              )
            ) : (
              <Card padding="lg" className="flex items-center gap-3">
                <FileWarning aria-hidden="true" className="size-5 text-warning-ink" />
                <span>{t('noFile')}</span>
              </Card>
            )}
          </div>
          <Card padding="md" data-testid="desk-fields">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="text-headline">
                  {bill.lineNo}. {bill.categoryName}
                </p>
                <p className="text-callout text-text-2">
                  {bill.vendor} · {day(bill.billDate)}
                  {bill.billNumber ? ` · ${bill.billNumber}` : ''}
                </p>
              </div>
              <p className="num text-title" data-testid="desk-amount">
                {money(bill.amountPaise)}
              </p>
            </div>
            <p className="mt-2 text-callout">{bill.description}</p>
            {(bill.projectName || bill.costCentreName) && (
              <p className="text-caption text-text-2">
                {[bill.projectName, bill.costCentreName].filter(Boolean).join(' · ')}
              </p>
            )}
            <div className="mt-3">
              <BillFlags flags={bill.flags} />
            </div>
            <ReadingNote photo={bill.photo} />
            <PlaceNote place={bill.photo?.location} />
            <DuplicateNote bill={bill} />
            {(bill.gstin || bill.taxableValuePaise) && (
              <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1 text-callout">
                <dt className="text-text-2">{t('gstin')}</dt>
                <dd>{bill.gstin ?? '—'}</dd>
                <dt className="text-text-2">{t('taxable')}</dt>
                <dd className="num">{money(bill.taxableValuePaise)}</dd>
                <dt className="text-text-2">{t('cgst')}</dt>
                <dd className="num">{money(bill.cgstPaise)}</dd>
                <dt className="text-text-2">{t('sgst')}</dt>
                <dd className="num">{money(bill.sgstPaise)}</dd>
                {bill.igstPaise && (
                  <>
                    <dt className="text-text-2">{t('igst')}</dt>
                    <dd className="num">{money(bill.igstPaise)}</dd>
                  </>
                )}
              </dl>
            )}
            <div className="mt-4 border-t border-border pt-4">
              {bill.lineStatus !== 'pending' && (
                <p
                  className="mb-3 flex flex-wrap items-center gap-2 text-callout"
                  data-testid="desk-decided"
                >
                  <Badge
                    tone={
                      bill.lineStatus === 'rejected'
                        ? 'negative'
                        : bill.lineStatus === 'reduced'
                          ? 'warning'
                          : 'positive'
                    }
                    icon={false}
                  >
                    {t(`state.${bill.lineStatus}` as never)}
                  </Badge>
                  <span className="num">{money(bill.verifiedAmountPaise)}</span>
                  {bill.verifierNote && <span className="text-text-2">{bill.verifierNote}</span>}
                </p>
              )}
              {panel === 'none' && (
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="primary"
                    leading={<Check />}
                    disabled={!can}
                    loading={busy}
                    onClick={() => decide.mutate({ billId: bill.id, decision: 'accept' })}
                    data-testid="accept-line"
                  >
                    {t('accept')} <Kbd combo="A" />
                  </Button>
                  <Button
                    leading={<Minus />}
                    disabled={!can}
                    onClick={() => {
                      setPanel('reduce');
                      setAmount(null);
                    }}
                    data-testid="reduce-line"
                  >
                    {t('reduce')} <Kbd combo="U" />
                  </Button>
                  <Button
                    variant="destructive"
                    leading={<X />}
                    disabled={!can}
                    onClick={() => setPanel('reject')}
                    data-testid="reject-line"
                  >
                    {t('reject')} <Kbd combo="R" />
                  </Button>
                </div>
              )}
              {panel !== 'none' && (
                <div className="flex flex-col gap-3" data-testid="desk-panel">
                  {panel === 'reduce' && (
                    <Field
                      label={t('acceptedAmount')}
                      hint={t('acceptedHint', { claimed: money(bill.amountPaise) })}
                    >
                      <MoneyInput
                        autoFocus
                        aria-label={t('acceptedAmount')}
                        value={amount}
                        onValueChange={setAmount}
                      />
                    </Field>
                  )}
                  <Field label={t('reason')} required>
                    <Textarea
                      ref={noteRef}
                      rows={2}
                      maxLength={300}
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                      autoFocus={panel === 'reject'}
                    />
                  </Field>
                  <div className="flex gap-2">
                    <Button variant="ghost" onClick={() => setPanel('none')}>
                      {t('cancel')}
                    </Button>
                    <Button
                      variant={panel === 'reject' ? 'destructive' : 'primary'}
                      loading={busy}
                      disabled={
                        note.trim().length < 3 ||
                        (panel === 'reduce' && (amount === null || amount <= 0n))
                      }
                      onClick={() =>
                        decide.mutate({
                          billId: bill.id,
                          decision: panel === 'reduce' ? 'reduce' : 'reject',
                          ...(panel === 'reduce' && amount !== null
                            ? { amountPaise: amount.toString() }
                            : {}),
                          note,
                        })
                      }
                      data-testid="confirm-decision"
                    >
                      {panel === 'reduce' ? t('confirmReduce') : t('confirmReject')}
                    </Button>
                  </div>
                </div>
              )}
            </div>
            <div className="mt-4 flex justify-between gap-2">
              <Button
                variant="ghost"
                leading={<ArrowLeft />}
                disabled={index === 0}
                onClick={() => go(-1)}
              >
                {t('previous')}
              </Button>
              <Button
                variant="ghost"
                trailing={<ArrowRight />}
                disabled={index >= bills.length - 1}
                onClick={() => go(1)}
              >
                {t('next')}
              </Button>
            </div>
          </Card>
        </div>
      )}
      <div className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-card border border-border bg-surface p-4">
        <p className="text-callout" data-testid="desk-totals">
          {t('totals', {
            claimed: money(bills.reduce((a, b) => a + BigInt(b.amountPaise), 0n)),
            accepted: money(bills.reduce((a, b) => a + BigInt(b.verifiedAmountPaise ?? '0'), 0n)),
          })}
        </p>
        <Button
          variant="primary"
          disabled={!allDecided || !can}
          loading={finish.isPending}
          onClick={() => finish.mutate({ claimId })}
          data-testid="finish-verification"
        >
          {c.kind === 'emergency' ? t('finishEmergency') : t('finish')}
        </Button>
      </div>
      <Dialog
        open={sendBackOpen || rejectOpen}
        onOpenChange={(open) => {
          if (!open) closeDialog();
        }}
      >
        <DialogContent
          title={rejectOpen ? t('rejectClaim') : t('sendBack')}
          description={rejectOpen ? t('rejectText') : t('sendBackText')}
          footer={
            <>
              <Button variant="ghost" onClick={closeDialog}>
                {t('cancel')}
              </Button>
              <Button
                variant={rejectOpen ? 'destructive' : 'primary'}
                disabled={comment.trim().length < 3}
                loading={sendBack.isPending || reject.isPending}
                onClick={() =>
                  rejectOpen
                    ? reject.mutate({ claimId, comment })
                    : sendBack.mutate({ claimId, comment })
                }
              >
                {rejectOpen ? t('rejectClaim') : t('sendBack')}
              </Button>
            </>
          }
        >
          <Field label={t('reason')} required>
            <Input
              value={comment}
              maxLength={300}
              onChange={(e) => setComment(e.target.value)}
              autoFocus
            />
          </Field>
        </DialogContent>
      </Dialog>
    </Page>
  );
}
