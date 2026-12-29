'use client';

import {
  Banner,
  Button,
  Card,
  DatePicker,
  Field,
  Input,
  MoneyInput,
  Page,
  PageHeader,
  PageSkeleton,
  SegmentedControl,
  Select,
  toast,
  ConfirmDialog,
} from '@solarhr/ui';
import { Camera } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { offered } from '@solarhr/module-expenses/client';
import { trpc } from '../../trpc/client';
import { putToSignedUrl } from '../documents/upload';
import { askPosition } from '../expenses/position';
import { LoadError } from '../load-error';
import { useErrorText, useFail, useMoney } from './hooks';
import { voucherValues } from './read-values';
import { useAsk } from '../use-ask';

/**
 * A new voucher or a draft, short enough for a phone at a site: amount, who, what, the bill from
 * the camera, and post. Posting gives the number.
 */
export function VoucherForm({ floatId, draftId }: { floatId: string; draftId?: string }) {
  const t = useTranslations('pettyCash.voucherForm');
  const c = useTranslations('pettyCash.common');
  const pay = useTranslations('pettyCash.payment');
  const money = useMoney();
  const router = useRouter();
  const errorText = useErrorText();
  const fail = useFail();
  const utils = trpc.useUtils();
  const options = trpc.pettyCash.vouchers.formOptions.useQuery({ floatId }, { retry: false });
  const existing = trpc.pettyCash.vouchers.draft.useQuery(
    { id: draftId ?? '' },
    { enabled: !!draftId, retry: false },
  );

  const [savedId, setSavedId] = useState<string | null>(draftId ?? null);
  const [type, setType] = useState<'payment' | 'receipt'>('payment');
  const [amount, setAmount] = useState<bigint | null>(null);
  const [party, setParty] = useState('');
  const [purpose, setPurpose] = useState('');
  const [category, setCategory] = useState('');
  const [date, setDate] = useState<string | null>(null);
  const [project, setProject] = useState('');
  const [costCentre, setCostCentre] = useState('');
  const [billNumber, setBillNumber] = useState('');
  const [hasBill, setHasBill] = useState(false);
  const [adding, setAdding] = useState(false);
  /** Set when posting found the bill already paid: it goes on only with a reason. */
  const [found, setFound] = useState<{
    bill: string;
    flags: { source: string; match: string; ref: string }[];
  } | null>(null);
  const [reason, setReason] = useState('');
  /** "Use these values" was pressed: only then is a save a confirmation of what was read. */
  const [usedReading, setUsedReading] = useState(false);
  const discarding = useAsk<true>();

  const loaded = existing.data?.draft;
  useEffect(() => {
    if (!loaded) return;
    setType(loaded.type as 'payment' | 'receipt');
    setAmount(BigInt(loaded.amountPaise));
    setParty(loaded.party);
    setPurpose(loaded.purpose);
    setCategory(loaded.categoryCode);
    setDate(loaded.txnDate);
    setProject(loaded.projectCode ?? '');
    setCostCentre(loaded.costCentreCode ?? '');
    setBillNumber(loaded.billNumber ?? '');
    setHasBill(loaded.hasBill);
  }, [loaded]);

  const today = options.data?.today;
  const txnDate = date ?? today ?? null;
  // What was found, and the reason for it, hold only for the bill as it was then.
  const billNow = `${party}|${String(amount)}|${billNumber}|${txnDate ?? ''}`;
  const flags = found?.bill === billNow ? found.flags : [];
  const ready =
    amount !== null &&
    amount > 0n &&
    party.trim().length >= 2 &&
    purpose.trim().length >= 3 &&
    category !== '' &&
    txnDate !== null;

  const warning = trpc.pettyCash.vouchers.cashCheck.useQuery(
    {
      floatId,
      party: party.trim(),
      date: txnDate ?? '',
      amountPaise: String(amount ?? 0n),
    },
    { enabled: type === 'payment' && ready, retry: false },
  );

  const reader = trpc.expenses.photos.reading.useQuery(undefined, { retry: false });
  // What was read from the attached photo: looked for again while the reading is under way.
  const photoDraft = trpc.pettyCash.vouchers.draft.useQuery(
    { id: savedId ?? '' },
    {
      enabled: !!savedId && hasBill,
      retry: false,
      refetchInterval: (query) => {
        const state = query.state.data?.photo?.reading?.state;
        return state === 'queued' || state === 'running' ? 2_000 : false;
      },
    },
  );
  const reading = photoDraft.data?.photo?.reading ?? null;
  // Nothing sure enough to fill in is the same as not read.
  const read =
    reading?.state === 'done'
      ? voucherValues(offered(reading.proposed), options.data?.categories.map((c) => c.code) ?? [])
      : null;

  const applyRead = () => {
    if (!read) return;
    setUsedReading(true);
    if (read.amountPaise) setAmount(BigInt(read.amountPaise));
    if (read.vendor) setParty(read.vendor);
    if (read.billNumber) setBillNumber(read.billNumber);
    if (read.billDate) setDate(read.billDate);
    if (read.categoryCode) setCategory(read.categoryCode);
  };

  const save = trpc.pettyCash.vouchers.save.useMutation({ onError: fail });
  const post = trpc.pettyCash.vouchers.post.useMutation({ onError: fail });
  const discard = trpc.pettyCash.vouchers.discard.useMutation({ onError: fail });
  const requestUpload = trpc.pettyCash.vouchers.requestUpload.useMutation();
  const completeUpload = trpc.pettyCash.vouchers.completeUpload.useMutation();

  const saveNow = async (): Promise<string> => {
    const result = await save.mutateAsync({
      floatId,
      draftId: savedId,
      type,
      txnDate: txnDate!,
      party,
      purpose,
      categoryCode: category,
      amountPaise: String(amount),
      billNumber: billNumber || null,
      projectCode: project || null,
      costCentreCode: costCentre || null,
      fromReading: usedReading,
    });
    setSavedId(result.draftId);
    return result.draftId;
  };

  const attach = async (file: File) => {
    // Asked at the moment the bill is photographed, not after the upload.
    const position = askPosition();
    setAdding(true);
    try {
      const id = await saveNow();
      const ticket = await requestUpload.mutateAsync({
        draftId: id,
        fileName: file.name,
        mediaType: file.type,
        sizeBytes: file.size,
      });
      await putToSignedUrl(ticket.url, ticket.headers, file, () => undefined);
      await completeUpload.mutateAsync({
        draftId: id,
        intentId: ticket.intentId,
        position: await position,
      });
      setHasBill(true);
      // Another photo: what was taken from the one before says nothing about this one.
      setUsedReading(false);
      void utils.pettyCash.vouchers.draft.invalidate({ id });
      toast({ title: t('billAttached'), tone: 'positive' });
    } catch (error) {
      fail(error);
    } finally {
      setAdding(false);
    }
  };

  const done = () => {
    void utils.pettyCash.floats.get.invalidate({ id: floatId });
    void utils.pettyCash.floats.list.invalidate();
    router.push(`/staff/petty-cash/${floatId}`);
  };

  const submit = async () => {
    try {
      const id = await saveNow();
      const result = await post.mutateAsync({
        draftId: id,
        ...(flags.length > 0 ? { duplicateReason: reason } : {}),
      });
      if (result.status === 'needs_reason') {
        setFound({ bill: billNow, flags: result.flags });
        setReason('');
        return;
      }
      if (result.status === 'posted') {
        toast({ title: t('posted', { label: result.label }), tone: 'positive' });
      } else {
        toast({
          title: t('sentForApproval'),
          description: result.reasons.includes('duplicate_bill')
            ? t('sentDuplicate')
            : t('sentOverLimit'),
          tone: 'info',
        });
      }
      done();
    } catch {
      // The mutation has already said what went wrong.
    }
  };

  if (options.isLoading || (draftId && existing.isLoading)) {
    return <PageSkeleton kind="record" label={t('title')} />;
  }
  if (!options.data) return <LoadError query={options} title={errorText(options.error)} />;
  const data = options.data;
  const select = (
    label: string,
    value: string,
    onChange: (v: string) => void,
    list: { code: string; name: string }[],
    optional: boolean,
  ) => (
    <Field label={label} required={!optional}>
      <Select
        aria-label={label}
        value={value}
        onValueChange={(v) => onChange(v === 'none' ? '' : v)}
        options={[
          ...(optional ? [{ value: 'none', label: t('none') }] : []),
          ...list.map((d) => ({ value: d.code, label: d.name })),
        ]}
      />
    </Field>
  );

  return (
    <Page width="reading">
      <PageHeader
        title={draftId ? t('editTitle') : t('title')}
        subtitle={`${data.float.code} · ${data.float.name} · ${c('balance')} ${money(data.float.balancePaise)}`}
        back={{ href: `/staff/petty-cash/${floatId}`, label: c('backFloat') }}
      />
      {!data.canRecord ? (
        <Banner tone="info" title={t('notCustodian')} />
      ) : (
        <Card padding="md">
          <form
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (ready) void submit();
            }}
          >
            <SegmentedControl
              aria-label={t('type')}
              fullWidth
              value={type}
              onValueChange={setType}
              options={[
                { value: 'payment', label: t('paidTo') },
                { value: 'receipt', label: t('receivedFrom') },
              ]}
            />
            <Field label={c('amount')} required>
              <MoneyInput value={amount} onValueChange={setAmount} />
            </Field>
            {type === 'payment' && (
              <p className="text-caption text-text-2">
                {t('limitHint', { limit: money(data.voucherLimitPaise) })}
              </p>
            )}
            <Field label={type === 'payment' ? t('paidTo') : t('receivedFrom')} required>
              <Input value={party} maxLength={120} onChange={(e) => setParty(e.target.value)} />
            </Field>
            <Field label={t('purpose')} required>
              <Input value={purpose} maxLength={300} onChange={(e) => setPurpose(e.target.value)} />
            </Field>
            {select(t('category'), category, setCategory, data.categories, false)}
            <Field label={t('date')} hint={t('dateHint')} required>
              <DatePicker
                value={txnDate}
                onValueChange={setDate}
                min={data.earliestDate}
                max={data.today}
                today={data.today}
                clearable={false}
              />
            </Field>
            {data.projects.length > 0 &&
              select(t('project'), project, setProject, data.projects, true)}
            {data.costCentres.length > 0 &&
              select(t('costCentre'), costCentre, setCostCentre, data.costCentres, true)}
            <Field label={t('billNumber')}>
              <Input
                value={billNumber}
                maxLength={60}
                onChange={(e) => setBillNumber(e.target.value)}
              />
            </Field>
            <div className="flex flex-col gap-1">
              <span className="text-caption text-text-2">{t('billHint')}</span>
              <label className="inline-flex rounded-control focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-focus">
                <input
                  type="file"
                  className="sr-only"
                  accept="image/jpeg,image/png,image/webp,application/pdf"
                  capture="environment"
                  data-testid="attach-bill"
                  aria-label={t('bill')}
                  disabled={adding || !ready}
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (file) void attach(file);
                    event.target.value = '';
                  }}
                />
                <span className="inline-flex h-11 cursor-pointer items-center gap-2 rounded-control border border-border bg-surface px-4 text-callout hover:bg-surface-2 focus-within:outline-2">
                  <Camera aria-hidden="true" className="size-4" />
                  {adding ? t('addingBill') : hasBill ? t('replaceBill') : t('takePhoto')}
                </span>
              </label>
              {hasBill && (
                <span className="text-caption text-text-2" data-testid="bill-attached">
                  {t('billAttached')}
                </span>
              )}
              <p className="text-caption text-text-2">
                {reader.data?.available === 'ready' ? `${t('sentNotice')} ` : ''}
                {t('locationNotice')}
              </p>
            </div>
            {reading && (
              <div
                className="flex flex-col gap-2 rounded-card border border-border p-3"
                data-testid="petty-reading"
              >
                <p role="status" className="text-callout">
                  {reading.state === 'queued' || reading.state === 'running'
                    ? t('reading')
                    : read
                      ? t('readTitle')
                      : reading.errorCode === 'not_configured'
                        ? t('readNoKey')
                        : t('readFailed')}
                </p>
                {reading.proposed.currency && (
                  <Banner
                    tone="warning"
                    title={t('notRupees', { currency: reading.proposed.currency.value })}
                  />
                )}
                {read && (
                  <>
                    <p className="num text-callout text-text-2">
                      {[
                        read.vendor,
                        read.billNumber,
                        read.billDate,
                        read.amountPaise ? money(read.amountPaise) : null,
                        data.categories.find((d) => d.code === read.categoryCode)?.name,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                    <div>
                      <Button type="button" size="sm" onClick={applyRead}>
                        {t('useRead')}
                      </Button>
                    </div>
                  </>
                )}
              </div>
            )}
            {flags.length > 0 && (
              <div className="flex flex-col gap-3" data-testid="petty-duplicate">
                <Banner tone="warning" title={t('duplicateTitle')}>
                  <ul>
                    {flags.map((flag) => (
                      <li key={`${flag.source}:${flag.ref}`}>
                        {pay(`flag_${flag.source}_${flag.match}` as 'flag_expense_file', {
                          ref: flag.ref,
                        })}
                      </li>
                    ))}
                  </ul>
                </Banner>
                <Field label={t('duplicateReason')} hint={t('duplicateHint')} required>
                  <Input
                    value={reason}
                    maxLength={300}
                    onChange={(e) => setReason(e.target.value)}
                  />
                </Field>
              </div>
            )}
            {warning.data?.limitPaise && (
              <Banner
                tone="warning"
                title={t('cashWarning', { limit: money(warning.data.limitPaise) })}
              />
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                type="submit"
                variant="primary"
                disabled={!ready || (flags.length > 0 && reason.trim().length < 5)}
                loading={post.isPending}
              >
                {t('post')}
              </Button>
              <Button
                type="button"
                disabled={!ready}
                loading={save.isPending && !post.isPending}
                onClick={() => {
                  void saveNow()
                    .then(() => {
                      toast({ title: t('saved'), tone: 'positive' });
                      done();
                    })
                    .catch(() => undefined);
                }}
              >
                {t('save')}
              </Button>
              {savedId && (
                <Button
                  type="button"
                  variant="ghost"
                  loading={discard.isPending}
                  onClick={() => discarding.ask(true)}
                >
                  {t('discard')}
                </Button>
              )}
            </div>
          </form>
        </Card>
      )}
      <ConfirmDialog
        open={discarding.asked !== null}
        onOpenChange={discarding.onOpenChange}
        title={t('discardTitle')}
        description={t('discardText')}
        confirmLabel={t('discard')}
        destructive
        onConfirm={() => savedId && discard.mutate({ draftId: savedId }, { onSuccess: done })}
      />
    </Page>
  );
}
