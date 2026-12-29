'use client';

import {
  ApprovalTrail,
  Badge,
  Banner,
  Button,
  Card,
  ConfirmDialog,
  DatePicker,
  DescriptionList,
  Input,
  PageSkeleton,
  RecordPage,
  TabPanel,
  Timeline,
  toast,
  type TimelineItem,
} from '@solarhr/ui';
import { Check, Download, FileText, Pencil, Printer, ScanSearch, Undo2, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { putToSignedUrl } from '../documents/upload';
import { DuplicateNote, PlaceNote, ReadingNote } from './bill-photo';
import { BillFlags } from './flags';
import { openLink, useDay, useErrorText, useExpenseAccess, useMoney } from './hooks';
import type { BillView, ClaimDetail } from './hooks';
import { askPosition } from './position';
import { ClaimStatusBadge, OwnClaims } from './status';

const AMOUNT_KEYS = ['claimed', 'accepted', 'verified', 'approved', 'paid'] as const;

/**
 * One claim, as the claimant reads it and as staff in scope read it: the figures, each bill with
 * what policy and the verifier found, the trail of every step, the voucher, and (for someone the
 * approval is waiting for) the decision. `base` is where this person's list lives.
 */
export function ClaimRecord({ claimId, base }: { claimId: string; base: 'me' | 'staff' }) {
  const t = useTranslations('expenses.record');
  const say = t as unknown as (key: string, values?: Record<string, string | number>) => string;
  const errorText = useErrorText();
  const money = useMoney();
  const day = useDay();
  const access = useExpenseAccess();
  const utils = trpc.useUtils();
  const claim = trpc.expenses.claims.get.useQuery(
    { id: claimId },
    { retry: false, refetchOnWindowFocus: false },
  );
  const [confirmWithdraw, setConfirmWithdraw] = useState(false);
  const [comment, setComment] = useState('');
  const [receivedOn, setReceivedOn] = useState<string | null>(null);

  const refresh = () => {
    void utils.expenses.claims.get.invalidate({ id: claimId });
    void utils.expenses.claims.mine.invalidate();
    void utils.approvals.inbox.counts.invalidate();
  };
  const fail = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });
  const withdraw = trpc.expenses.claims.withdraw.useMutation({
    onSuccess: () => {
      setConfirmWithdraw(false);
      toast({ title: t('withdrawn'), tone: 'positive' });
      refresh();
    },
    onError: fail,
  });
  const download = trpc.expenses.bills.download.useMutation({
    onSuccess: (link) => openLink(link.url),
    onError: fail,
  });
  const voucher = trpc.expenses.voucher.status.useQuery(
    { claimId },
    {
      enabled: Boolean(claim.data?.claim.serial),
      retry: false,
      refetchInterval: (query) => (query.state.data?.state === 'queued' ? 2_000 : false),
    },
  );
  const requestVoucher = trpc.expenses.voucher.request.useMutation({
    onSuccess: () => void utils.expenses.voucher.status.invalidate({ claimId }),
    onError: fail,
  });
  const downloadVoucher = trpc.expenses.voucher.download.useMutation({
    onSuccess: (link) => openLink(link.url, link.fileName),
    onError: fail,
  });
  const requestUpload = trpc.expenses.bills.upload.request.useMutation();
  const completeUpload = trpc.expenses.bills.upload.complete.useMutation();
  const [attaching, setAttaching] = useState<string | null>(null);
  const attach = async (billId: string, file: File) => {
    const position = askPosition();
    try {
      setAttaching(billId);
      const ticket = await requestUpload.mutateAsync({
        billId,
        fileName: file.name,
        mediaType: file.type,
        sizeBytes: file.size,
      });
      await putToSignedUrl(ticket.url, ticket.headers, file, () => undefined);
      await completeUpload.mutateAsync({
        billId,
        intentId: ticket.intentId,
        position: await position,
      });
      toast({ title: t('fileAdded'), tone: 'positive' });
      refresh();
    } catch (error) {
      fail(error);
    } finally {
      setAttaching(null);
    }
  };
  const originals = trpc.expenses.pay.originals.useMutation({
    onSuccess: () => {
      toast({ title: t('originalsSaved'), tone: 'positive' });
      refresh();
    },
    onError: fail,
  });
  const approve = trpc.approvals.request.approve.useMutation({
    onSuccess: () => {
      setComment('');
      toast({ title: t('approvedToast'), tone: 'positive' });
      refresh();
    },
    onError: fail,
  });
  const sendBack = trpc.approvals.request.sendBack.useMutation({
    onSuccess: () => {
      setComment('');
      refresh();
    },
    onError: fail,
  });
  const reject = trpc.approvals.request.reject.useMutation({
    onSuccess: () => {
      setComment('');
      refresh();
    },
    onError: fail,
  });
  useEffect(() => {
    if (claim.data && receivedOn === null) setReceivedOn(claim.data.today);
  }, [claim.data, receivedOn]);

  if (claim.isLoading) return <PageSkeleton kind="record" label={t('loading')} />;
  if (claim.isLoadingError || !claim.data) {
    return (
      <div className="p-6">
        <LoadError query={claim} title={errorText(claim.error)} />
      </div>
    );
  }
  const data = claim.data;
  const c = data.claim;
  const listHref = base === 'me' ? '/staff/me/claims' : '/staff/expenses/claims';
  const deciding = data.approval?.canDecide ?? false;
  const lastNote = (action: string) =>
    data.events.filter((e) => e.action === action).at(-1)?.note ?? null;

  const detailParams = (detail: ClaimDetail['events'][number]['detail']) => {
    const out: Record<string, string | number> = {};
    for (const [key, value] of Object.entries(detail)) {
      if (value === null) continue;
      out[key] = (AMOUNT_KEYS as readonly string[]).includes(key)
        ? money(String(value))
        : typeof value === 'boolean'
          ? String(value)
          : value;
    }
    if (typeof detail.receivedOn === 'string') out.receivedOn = day(detail.receivedOn);
    if (typeof detail.paidOn === 'string') out.paidOn = day(detail.paidOn);
    return out;
  };

  const events: TimelineItem[] = [...data.events].reverse().map((e) => ({
    id: e.id,
    title: say(`trail.${e.action}`, detailParams(e.detail)),
    time: `${day(e.on)}, ${e.time}`,
    dateTime: e.at,
    ...(e.actorName ? { actor: e.actorName } : {}),
    ...(e.note ? { body: e.note } : {}),
    tone:
      e.action === 'rejected'
        ? ('negative' as const)
        : ['approved', 'paid', 'verified'].includes(e.action)
          ? ('positive' as const)
          : ('neutral' as const),
  }));

  const dl = [
    { label: t('claimant'), value: c.personName + (c.employeeCode ? ` (${c.employeeCode})` : '') },
    ...(c.departmentName ? [{ label: t('department'), value: c.departmentName }] : []),
    { label: t('submittedOn'), value: day(c.submittedOn) },
    {
      label: t('claimed'),
      value: (
        <span className="num" data-testid="claimed">
          {money(c.claimedPaise)}
        </span>
      ),
    },
    ...(c.verifiedPaise !== null
      ? [
          {
            label: t('verified'),
            value: (
              <span className="num" data-testid="verified">
                {money(c.verifiedPaise)}
              </span>
            ),
          },
        ]
      : []),
    ...(c.approvedPaise !== null
      ? [
          {
            label: t('approved'),
            value: (
              <span className="num" data-testid="approved">
                {money(c.approvedPaise)}
              </span>
            ),
          },
        ]
      : []),
    ...(c.taxablePaise !== null && c.nonTaxablePaise !== null
      ? [
          { label: t('taxablePart'), value: <span className="num">{money(c.taxablePaise)}</span> },
          {
            label: t('nonTaxablePart'),
            value: <span className="num">{money(c.nonTaxablePaise)}</span>,
          },
        ]
      : []),
    ...(c.paidPaise !== null
      ? [
          {
            label: t('paid'),
            value: (
              <span className="num" data-testid="paid">
                {money(c.paidPaise)}
              </span>
            ),
          },
          {
            label: t('paidOn'),
            value: `${day(c.paidOn)} · ${c.route === 'salary' ? t('withSalary') : t(`mode.${c.paidMode ?? 'bank_transfer'}` as never)}${c.paidReference ? ` · ${c.paidReference}` : ''}`,
          },
        ]
      : c.route
        ? [{ label: t('route'), value: t(c.route === 'salary' ? 'routeSalary' : 'routeSeparate') }]
        : []),
    {
      label: t('originals'),
      value: !c.originalsRequired
        ? t('originalsNotNeeded')
        : c.originalsReceivedOn
          ? t('originalsReceived', { date: day(c.originalsReceivedOn) })
          : t('originalsWaiting'),
    },
  ];

  const billCard = (bill: BillView) => (
    <Card key={bill.id} padding="md" data-testid="record-bill" data-line={bill.lineNo}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-headline">
            {bill.lineNo}. {bill.categoryName}
          </p>
          <p className="text-callout text-text-2">
            {bill.vendor} · {day(bill.billDate)}
            {bill.billNumber ? ` · ${bill.billNumber}` : ''}
          </p>
          <p className="text-callout text-text-2">{bill.description}</p>
          {(bill.projectName || bill.costCentreName) && (
            <p className="text-caption text-text-2">
              {[bill.projectName, bill.costCentreName].filter(Boolean).join(' · ')}
            </p>
          )}
        </div>
        <p className="num shrink-0 text-headline" data-testid="bill-amount">
          {money(bill.amountPaise)}
        </p>
      </div>
      {bill.lineStatus === 'reduced' && (
        <p className="mt-2 text-callout" data-testid="line-difference">
          {t('reducedTo', {
            accepted: money(bill.verifiedAmountPaise),
            claimed: money(bill.amountPaise),
          })}
        </p>
      )}
      {bill.verifierNote && (
        <p className="mt-1 text-callout text-text-2" data-testid="line-note">
          {t('verifierSaid', { note: bill.verifierNote })}
        </p>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        {bill.lineStatus !== 'pending' && (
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
            <span data-testid="line-status" data-status={bill.lineStatus}>
              {t(`line.${bill.lineStatus}` as never)}
            </span>
          </Badge>
        )}
        <BillFlags flags={bill.flags} inline />
      </div>
      <ReadingNote photo={bill.photo} />
      <PlaceNote place={bill.photo?.location} />
      <DuplicateNote bill={bill} />
      {(bill.gstin || bill.taxableValuePaise) && (
        <p className="mt-2 text-caption text-text-2">
          {t('gst', {
            gstin: bill.gstin ?? '—',
            taxable: bill.taxableValuePaise ? money(bill.taxableValuePaise) : '—',
          })}
        </p>
      )}
      <div className="mt-3">
        {bill.hasFile ? (
          <Button
            size="sm"
            leading={<FileText />}
            loading={download.isPending && download.variables?.billId === bill.id}
            onClick={() => download.mutate({ billId: bill.id })}
          >
            {t('viewBill')}
          </Button>
        ) : (
          <Badge tone="neutral" icon={false}>
            {t('noFile')}
          </Badge>
        )}
        {data.can.attach && (
          <label className="ml-2 inline-flex rounded-control focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-focus">
            <input
              type="file"
              className="sr-only"
              accept="image/jpeg,image/png,image/webp,application/pdf"
              data-testid="attach-file"
              aria-label={t('addFile')}
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void attach(bill.id, file);
                event.target.value = '';
              }}
            />
            <span className="inline-flex h-(--sh-control-sm) cursor-pointer items-center rounded-control border border-border-strong bg-surface px-3 text-callout font-medium hover:bg-surface-2">
              {attaching === bill.id ? t('addingFile') : t('addFile')}
            </span>
          </label>
        )}
      </div>
    </Card>
  );

  const approvalSteps = data.approval
    ? data.approval.steps.map((step, i) => ({
        id: String(i),
        approver: step.approvers.join(', ') || t('approverTbd'),
        role: step.name,
        state:
          step.status === 'approved'
            ? ('approved' as const)
            : step.status === 'rejected'
              ? ('rejected' as const)
              : step.status === 'active'
                ? ('pending' as const)
                : ('waiting' as const),
        stateLabel: t(`step.${step.status}` as never),
      }))
    : [];

  // A person's own claim is read on a phone; staff read the same record in the operational scale.
  return (
    <RecordPage
      register={base === 'me' ? 'personal' : undefined}
      notice={claim.isError ? <LoadError query={claim} /> : undefined}
      header={{
        title: c.serial ?? t('draftTitle'),
        subtitle: c.purpose,
        back: { href: listHref, label: t('back') },
        meta: (
          <OwnClaims.Provider value={base === 'me'}>
            <ClaimStatusBadge
              status={c.status}
              billsPending={c.billsPending}
              kind={c.kind}
              payHold={c.payHold}
            />
          </OwnClaims.Provider>
        ),
        actions: (
          <>
            {data.can.edit && (
              <Button asChild leading={<Pencil />}>
                <Link href={`/staff/me/claims/${c.id}/edit`}>
                  {c.status === 'sent_back' ? t('correct') : t('continueEditing')}
                </Link>
              </Button>
            )}
            {data.can.verify && (
              <Button asChild leading={<ScanSearch />} variant="primary">
                <Link href={`/staff/expenses/verify/${c.id}`}>{t('openDesk')}</Link>
              </Button>
            )}
            {data.can.pay && (
              <Button asChild variant="primary">
                <Link href="/staff/expenses/payments">{t('openPayments')}</Link>
              </Button>
            )}
            {data.can.withdraw && (
              <Button leading={<Undo2 />} onClick={() => setConfirmWithdraw(true)}>
                {t('withdraw')}
              </Button>
            )}
          </>
        ),
      }}
      tabs={[
        { value: 'bills', label: t('tabBills'), count: data.bills.length },
        { value: 'details', label: t('tabDetails') },
      ]}
      aside={
        <>
          {data.approval && (
            <Card padding="md">
              <h2 className="mb-3 text-headline">{t('approval')}</h2>
              <ApprovalTrail steps={approvalSteps} label={t('approval')} />
            </Card>
          )}
          <Card padding="md" data-testid="claim-trail">
            <h2 className="mb-3 text-headline">{t('trail.title')}</h2>
            <Timeline items={events} />
          </Card>
          {deciding && <div className="h-24 md:hidden" aria-hidden="true" />}
        </>
      }
      decisionBar={
        deciding ? (
          <div className="flex w-full flex-wrap items-center gap-2">
            <Input
              aria-label={t('comment')}
              placeholder={t('commentPlaceholder')}
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              boxClassName="min-w-0 basis-full sm:flex-1 sm:basis-0"
            />
            <Button
              variant="primary"
              leading={<Check />}
              loading={approve.isPending}
              onClick={() =>
                data.approval &&
                approve.mutate({ id: data.approval.id, ...(comment ? { comment } : {}) })
              }
            >
              {t('approve')}
            </Button>
            <Button
              leading={<Undo2 />}
              disabled={comment.trim().length < 3}
              loading={sendBack.isPending}
              onClick={() => data.approval && sendBack.mutate({ id: data.approval.id, comment })}
            >
              {t('sendBack')}
            </Button>
            <Button
              variant="destructive-quiet"
              leading={<X />}
              disabled={comment.trim().length < 3}
              loading={reject.isPending}
              onClick={() => data.approval && reject.mutate({ id: data.approval.id, comment })}
            >
              {t('reject')}
            </Button>
          </div>
        ) : undefined
      }
    >
      <TabPanel value="bills">
        <div className="flex flex-col gap-4">
          {c.billsPending && (
            <Banner tone="warning" title={t('billsPendingTitle')}>
              {t('billsPendingText')}
            </Banner>
          )}
          {c.payHold && (
            <Banner tone="warning" title={t('payHoldTitle')}>
              {t('payHoldText')}
            </Banner>
          )}
          {c.status === 'sent_back' && (
            <Banner tone="warning" title={t('sentBackTitle')}>
              {lastNote('sent_back') ?? ''}
            </Banner>
          )}
          {c.status === 'rejected' && (
            <Banner tone="negative" title={t('rejectedTitle')}>
              {lastNote('rejected') ?? ''}
            </Banner>
          )}
          {c.hasException && ['submitted', 'verified'].includes(c.status) && (
            <Banner tone="info" title={t('exceptionTitle')}>
              {t('exceptionText')}
            </Banner>
          )}
          {data.bills.map(billCard)}
        </div>
      </TabPanel>
      <TabPanel value="details">
        <div className="flex flex-col gap-4">
          <Card padding="md">
            <DescriptionList items={dl} columns={2} />
          </Card>
          {c.emergencyNote && (
            <Card padding="md">
              <h2 className="text-headline">{t('whatHappened')}</h2>
              <p className="mt-1 text-callout text-text-2">{c.emergencyNote}</p>
              {c.onBehalf && c.raisedByName && (
                <p className="mt-2 text-caption text-text-2">
                  {t('raisedBy', { name: c.raisedByName })}
                </p>
              )}
            </Card>
          )}
          {c.serial && (
            <Card padding="md" data-testid="voucher-card">
              <h2 className="text-headline">{t('voucher')}</h2>
              <p className="mt-1 text-callout text-text-2">{t('voucherText')}</p>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                {voucher.data?.state === 'ready' && (
                  <Button
                    variant="primary"
                    leading={<Download />}
                    loading={downloadVoucher.isPending}
                    onClick={() => downloadVoucher.mutate({ claimId })}
                  >
                    {t('downloadVoucher')}
                  </Button>
                )}
                {voucher.data?.state === 'queued' && (
                  <Badge tone="neutral" icon={false}>
                    {t('voucherQueued')}
                  </Badge>
                )}
                {voucher.data?.state === 'failed' && (
                  <Badge tone="negative" icon={false}>
                    {t('voucherFailed')}
                  </Badge>
                )}
                <Button
                  leading={<Printer />}
                  loading={requestVoucher.isPending}
                  disabled={voucher.data?.state === 'queued'}
                  onClick={() => requestVoucher.mutate({ claimId })}
                >
                  {voucher.data?.state === 'ready' ? t('makeAgain') : t('makeVoucher')}
                </Button>
              </div>
            </Card>
          )}
          {data.can.recordOriginals && !c.originalsReceivedOn && (
            <Card padding="md" data-testid="originals-card">
              <h2 className="text-headline">{t('originalsTitle')}</h2>
              <p className="mt-1 text-callout text-text-2">{t('originalsText')}</p>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <DatePicker
                  aria-label={t('receivedOn')}
                  value={receivedOn}
                  max={data.today}
                  today={data.today}
                  onValueChange={setReceivedOn}
                />
                <Button
                  variant="primary"
                  loading={originals.isPending}
                  disabled={!receivedOn}
                  onClick={() => receivedOn && originals.mutate({ claimId, receivedOn })}
                >
                  {t('markReceived')}
                </Button>
              </div>
            </Card>
          )}
          {!access.ready && null}
        </div>
      </TabPanel>
      <ConfirmDialog
        open={confirmWithdraw}
        onOpenChange={setConfirmWithdraw}
        title={t('withdrawTitle')}
        description={t('withdrawText')}
        confirmLabel={t('withdraw')}
        destructive
        onConfirm={() => withdraw.mutate({ id: claimId })}
      />
    </RecordPage>
  );
}
