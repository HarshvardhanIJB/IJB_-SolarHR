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
import { trpc } from '../../trpc/client';
import { putToSignedUrl } from '../documents/upload';
import { LoadError } from '../load-error';
import { useErrorText, useFail, useMoney } from './hooks';
import { useAsk } from '../use-ask';

/**
 * A new voucher or a draft, short enough for a phone at a site: amount, who, what, the bill from
 * the camera, and post. Posting gives the number.
 */
export function VoucherForm({ floatId, draftId }: { floatId: string; draftId?: string }) {
  const t = useTranslations('pettyCash.voucherForm');
  const c = useTranslations('pettyCash.common');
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
    });
    setSavedId(result.draftId);
    return result.draftId;
  };

  const attach = async (file: File) => {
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
      await completeUpload.mutateAsync({ draftId: id, intentId: ticket.intentId });
      setHasBill(true);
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
      const result = await post.mutateAsync({ draftId: id });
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
              <label className="inline-flex rounded-control focus-within:ring-3 focus-within:ring-accent-soft">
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
            </div>
            {warning.data?.limitPaise && (
              <Banner
                tone="warning"
                title={t('cashWarning', { limit: money(warning.data.limitPaise) })}
              />
            )}
            <div className="flex flex-wrap gap-2">
              <Button type="submit" variant="primary" disabled={!ready} loading={post.isPending}>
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
