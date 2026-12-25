'use client';

import {
  Button,
  DatePicker,
  Field,
  FileUploader,
  Input,
  MoneyInput,
  Select,
  type SelectOption,
} from '@solarhr/ui';
import { FileText, Paperclip, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState, type ReactNode } from 'react';
import { trpc } from '../../trpc/client';
import type { BillView, DimensionRow } from './hooks';
import { useMoney } from './hooks';
import { askPosition, type BillPosition } from './position';

export interface BillDraft {
  billDate: string;
  categoryCode: string;
  vendor: string;
  billNumber: string;
  description: string;
  amount: bigint | null;
  projectCode: string;
  costCentreCode: string;
  gstin: string;
  taxableValue: bigint | null;
  cgst: bigint | null;
  sgst: bigint | null;
  igst: bigint | null;
  cess: bigint | null;
}

const NONE = '__none';

export const draftFromBill = (bill: BillView): BillDraft => ({
  billDate: bill.billDate,
  categoryCode: bill.categoryCode,
  vendor: bill.vendor,
  billNumber: bill.billNumber ?? '',
  description: bill.description,
  amount: BigInt(bill.amountPaise),
  projectCode: bill.projectCode ?? '',
  costCentreCode: bill.costCentreCode ?? '',
  gstin: bill.gstin ?? '',
  taxableValue: bill.taxableValuePaise ? BigInt(bill.taxableValuePaise) : null,
  cgst: bill.cgstPaise ? BigInt(bill.cgstPaise) : null,
  sgst: bill.sgstPaise ? BigInt(bill.sgstPaise) : null,
  igst: bill.igstPaise ? BigInt(bill.igstPaise) : null,
  cess: bill.cessPaise ? BigInt(bill.cessPaise) : null,
});

export const blankDraft = (today: string): BillDraft => ({
  billDate: today,
  categoryCode: '',
  vendor: '',
  billNumber: '',
  description: '',
  amount: null,
  projectCode: '',
  costCentreCode: '',
  gstin: '',
  taxableValue: null,
  cgst: null,
  sgst: null,
  igst: null,
  cess: null,
});

const paiseOrNull = (value: string | undefined) => (value ? BigInt(value) : null);

/** The form of a bill read from its photo: what was sure is filled in, the rest is empty. */
export const draftFromPhoto = (offered: Readonly<Record<string, string>>): BillDraft => ({
  billDate: offered.billDate ?? '',
  categoryCode: offered.categoryCode ?? '',
  vendor: offered.vendor ?? '',
  billNumber: offered.billNumber ?? '',
  description: '',
  amount: paiseOrNull(offered.amountPaise),
  projectCode: '',
  costCentreCode: '',
  gstin: offered.gstin ?? '',
  taxableValue: paiseOrNull(offered.taxableValuePaise),
  cgst: paiseOrNull(offered.cgstPaise),
  sgst: paiseOrNull(offered.sgstPaise),
  igst: paiseOrNull(offered.igstPaise),
  cess: paiseOrNull(offered.cessPaise),
});

const toOptions = (rows: DimensionRow[]): SelectOption[] =>
  rows.map((r) => ({ value: r.code, label: r.name }));

/**
 * One bill: the photo or file, then what it says. The limits that apply to the chosen category are
 * shown while typing (from policy, by the claim's grade). A bill that started from its photo shows
 * the photo beside the fields and says which values were read; each field keeps a note of where its
 * value came from.
 */
export function BillForm({
  claimId,
  today,
  categories,
  projects,
  costCentres,
  initial,
  hasFile,
  busy,
  onSubmit,
  onCancel,
  submitLabel,
  entitlementNote,
  photo,
}: {
  claimId: string;
  today: string;
  categories: DimensionRow[];
  projects: DimensionRow[];
  costCentres: DimensionRow[];
  initial: BillDraft;
  hasFile?: boolean | undefined;
  busy: boolean;
  onSubmit: (draft: BillDraft, file: File | null, position: Promise<BillPosition> | null) => void;
  onCancel?: (() => void) | undefined;
  submitLabel: string;
  /** What the person is entitled to for this bill (a trip's fare or stay); said instead of the general sentence. */
  entitlementNote?: string | undefined;
  /** The photo the bill is made from: shown beside the fields. `read` is null when nothing was. */
  photo?: { preview: ReactNode; read: Readonly<Record<string, string>> | null } | undefined;
}) {
  const t = useTranslations('expenses.bill');
  const tp = useTranslations('expenses.photo');
  const money = useMoney();
  const [draft, setDraft] = useState(initial);
  const [file, setFile] = useState<File | null>(null);
  const [position, setPosition] = useState<Promise<BillPosition> | null>(null);
  const [showGst, setShowGst] = useState(Boolean(initial.gstin || initial.taxableValue));
  const read = photo?.read ?? null;
  /** Said under a field the reader was asked for: filled from the photo, or left to type. */
  const hintOf = (field: string) =>
    read ? { hint: read[field] === undefined ? tp('unsure') : tp('fromPhoto') } : {};
  const set = <K extends keyof BillDraft>(key: K, value: BillDraft[K]) =>
    setDraft((d) => ({ ...d, [key]: value }));
  const limits = trpc.expenses.claims.limits.useQuery(
    { claimId, categoryCode: draft.categoryCode, billDate: draft.billDate },
    { enabled: Boolean(draft.categoryCode && draft.billDate), retry: false, staleTime: 30_000 },
  );
  const over =
    limits.data && draft.amount !== null && BigInt(limits.data.perBillPaise) > 0n
      ? draft.amount > BigInt(limits.data.perBillPaise)
      : false;
  const ready =
    draft.categoryCode &&
    draft.vendor.trim().length >= 2 &&
    draft.description.trim().length >= 3 &&
    draft.amount !== null &&
    draft.amount > 0n &&
    draft.billDate;
  const form = (
    <form
      className="flex flex-col gap-4"
      data-testid="bill-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) onSubmit(draft, file, position);
      }}
    >
      <div hidden={Boolean(photo)}>
        {file ? (
          <div className="flex items-center gap-3 rounded-card border border-border bg-surface-2 p-3">
            <FileText aria-hidden="true" className="size-5 shrink-0 text-text-2" />
            <span className="min-w-0 flex-1 truncate text-callout" data-testid="bill-file-name">
              {file.name}
            </span>
            <Button variant="ghost" size="sm" leading={<X />} onClick={() => setFile(null)}>
              {t('removeFile')}
            </Button>
          </div>
        ) : (
          <FileUploader
            camera
            compact
            accept="image/jpeg,image/png,image/webp,application/pdf"
            title={hasFile ? t('replaceFile') : t('addFile')}
            hint={t('fileHint')}
            onFiles={(files) => {
              setFile(files[0] ?? null);
              // Asked at the moment the bill is chosen, not when the line is saved.
              if (files[0]) setPosition(askPosition());
            }}
          />
        )}
        {!photo && <p className="mt-1 text-caption text-text-2">{t('locationNotice')}</p>}
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t('date')} required {...hintOf('billDate')}>
          <DatePicker
            value={draft.billDate || null}
            max={today}
            today={today}
            onValueChange={(d) => set('billDate', d ?? '')}
          />
        </Field>
        <Field label={t('category')} required {...hintOf('categoryCode')}>
          <Select
            aria-label={t('category')}
            placeholder={t('categoryPlaceholder')}
            options={toOptions(categories)}
            {...(draft.categoryCode ? { value: draft.categoryCode } : {})}
            onValueChange={(v) => set('categoryCode', v)}
          />
        </Field>
        <Field label={t('vendor')} required {...hintOf('vendor')}>
          <Input
            value={draft.vendor}
            maxLength={120}
            onChange={(e) => set('vendor', e.target.value)}
          />
        </Field>
        <Field label={t('billNumber')} optionalLabel={t('optional')} {...hintOf('billNumber')}>
          <Input
            value={draft.billNumber}
            maxLength={60}
            onChange={(e) => set('billNumber', e.target.value)}
          />
        </Field>
        <Field
          label={t('description')}
          required
          className="sm:col-span-2"
          hint={t('descriptionHint')}
        >
          <Input
            value={draft.description}
            maxLength={300}
            onChange={(e) => set('description', e.target.value)}
          />
        </Field>
        <Field
          label={t('amount')}
          required
          error={over ? t('overLimit', { limit: money(limits.data!.perBillPaise) }) : undefined}
          {...hintOf('amountPaise')}
        >
          <MoneyInput
            aria-label={t('amount')}
            value={draft.amount}
            invalid={over}
            onValueChange={(v) => set('amount', v)}
          />
        </Field>
        <div
          className="flex flex-col justify-end text-callout text-text-2"
          data-testid="limits-hint"
        >
          {limits.data && !limits.data.allowed && <p>{t('notAllowed')}</p>}
          {entitlementNote && <p data-testid="entitlement-note">{entitlementNote}</p>}
          {limits.data?.allowed && (
            <ul className="flex flex-col gap-0.5">
              {BigInt(limits.data.perBillPaise) > 0n && (
                <li>{t('limitBill', { amount: money(limits.data.perBillPaise) })}</li>
              )}
              {BigInt(limits.data.perDayPaise) > 0n && (
                <li>{t('limitDay', { amount: money(limits.data.perDayPaise) })}</li>
              )}
              {BigInt(limits.data.perMonthPaise) > 0n && (
                <li>{t('limitMonth', { amount: money(limits.data.perMonthPaise) })}</li>
              )}
              {(!entitlementNote || limits.data.action === 'block') && (
                <li>{t(limits.data.action === 'block' ? 'overBlocks' : 'overException')}</li>
              )}
            </ul>
          )}
        </div>
        <Field label={t('project')} optionalLabel={t('optional')}>
          <Select
            aria-label={t('project')}
            placeholder={t('none')}
            options={[{ value: NONE, label: t('none') }, ...toOptions(projects)]}
            value={draft.projectCode || NONE}
            onValueChange={(v) => set('projectCode', v === NONE ? '' : v)}
          />
        </Field>
        <Field label={t('costCentre')} optionalLabel={t('optional')}>
          <Select
            aria-label={t('costCentre')}
            placeholder={t('none')}
            options={[{ value: NONE, label: t('none') }, ...toOptions(costCentres)]}
            value={draft.costCentreCode || NONE}
            onValueChange={(v) => set('costCentreCode', v === NONE ? '' : v)}
          />
        </Field>
      </div>
      <div>
        <Button
          variant="link"
          leading={<Paperclip />}
          onClick={() => setShowGst((v) => !v)}
          aria-expanded={showGst}
        >
          {showGst ? t('hideGst') : t('showGst')}
        </Button>
        {showGst && (
          <div className="mt-3 grid gap-4 sm:grid-cols-2" data-testid="gst-fields">
            <Field label={t('gstin')} optionalLabel={t('optional')} hint={t('gstinHint')}>
              <Input
                value={draft.gstin}
                maxLength={15}
                autoCapitalize="characters"
                onChange={(e) => set('gstin', e.target.value.toUpperCase())}
              />
            </Field>
            <Field label={t('taxableValue')} optionalLabel={t('optional')}>
              <MoneyInput
                aria-label={t('taxableValue')}
                value={draft.taxableValue}
                onValueChange={(v) => set('taxableValue', v)}
              />
            </Field>
            <Field label={t('cgst')} optionalLabel={t('optional')}>
              <MoneyInput
                aria-label={t('cgst')}
                value={draft.cgst}
                onValueChange={(v) => set('cgst', v)}
              />
            </Field>
            <Field label={t('sgst')} optionalLabel={t('optional')}>
              <MoneyInput
                aria-label={t('sgst')}
                value={draft.sgst}
                onValueChange={(v) => set('sgst', v)}
              />
            </Field>
            <Field label={t('igst')} optionalLabel={t('optional')}>
              <MoneyInput
                aria-label={t('igst')}
                value={draft.igst}
                onValueChange={(v) => set('igst', v)}
              />
            </Field>
            <Field label={t('cess')} optionalLabel={t('optional')}>
              <MoneyInput
                aria-label={t('cess')}
                value={draft.cess}
                onValueChange={(v) => set('cess', v)}
              />
            </Field>
          </div>
        )}
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        {onCancel && (
          <Button variant="ghost" onClick={onCancel}>
            {t('cancel')}
          </Button>
        )}
        <Button type="submit" variant="primary" loading={busy} disabled={!ready}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
  if (!photo) return form;
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      {photo.preview}
      {form}
    </div>
  );
}
