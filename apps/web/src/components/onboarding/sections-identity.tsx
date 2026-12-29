'use client';

import { Banner, Button, Card, formatDate } from '@solarhr/ui';
import { Lock } from 'lucide-react';
import { useState } from 'react';
import { ConsentRow, SectionCard, SelectField, TextField } from './fields';
import { useFlow } from './flow';
import { useT } from './hooks';
import { orNull, str, useSectionForm } from './section-form';

/*
 * Identity numbers and the bank account. What is typed here is sealed on the server; after it is
 * saved the person sees only the last four characters of their own numbers, and typing a number again
 * replaces it. Nothing here keeps a number in the address bar, in a title or in a log.
 */

type Rec = Record<string, unknown>;
const day = (iso: string | null) => (iso ? formatDate(iso) : '—');
interface NumberView {
  masked: string;
  state: 'draft' | 'pending' | 'active';
  recordId: string | null;
}
interface DocView {
  masked: string;
  expiryDate: string | null;
  issuingCountry: string | null;
  state: string;
}
interface IdentityData {
  numbers: Record<'aadhaar' | 'pan' | 'uan' | 'esic', NumberView | null>;
  passport: DocView | null;
  drivingLicence: DocView | null;
  aadhaarConsent: boolean;
  wording: { title: string; body: string; version: string };
}

interface IdentityState {
  aadhaar: string;
  pan: string;
  uan: string;
  esic: string;
  passportNumber: string;
  passportExpiry: string;
  passportCountry: string;
  licenceNumber: string;
  licenceExpiry: string;
  consent: boolean;
  edit: Record<string, boolean>;
}
const blank: IdentityState = {
  aadhaar: '',
  pan: '',
  uan: '',
  esic: '',
  passportNumber: '',
  passportExpiry: '',
  passportCountry: '',
  licenceNumber: '',
  licenceExpiry: '',
  consent: false,
  edit: {},
};

/** A number field that shows the filed number masked, and the input only when the person chooses to type one. */
function NumberField({
  id,
  label,
  hint,
  filed,
  value,
  editing,
  onEdit,
  onChange,
  optional,
  upper,
  numeric,
  length,
}: {
  id: string;
  label: string;
  hint?: string;
  filed: NumberView | null;
  value: string;
  editing: boolean;
  onEdit: () => void;
  onChange: (v: string) => void;
  optional?: boolean;
  upper?: boolean;
  numeric?: boolean;
  length: number;
}) {
  const t = useT('common');
  if (filed && !editing) {
    return (
      <div
        className="flex items-center justify-between gap-3 rounded-card border border-border bg-surface-2 p-4"
        data-testid={`number-${id}`}
      >
        <div className="min-w-0">
          <p className="text-caption text-text-2">{label}</p>
          <p className="num text-headline" data-testid={`masked-${id}`}>
            {filed.masked}
          </p>
          <p className="mt-0.5 flex items-center gap-1 text-caption text-text-2">
            <Lock aria-hidden="true" className="size-3" />
            {t(
              filed.state === 'active'
                ? 'filedApproved'
                : filed.state === 'pending'
                  ? 'filedWaiting'
                  : 'filedSaved',
            )}
          </p>
        </div>
        <Button variant="secondary" size="sm" onClick={onEdit}>
          {t('change')}
        </Button>
      </div>
    );
  }
  return (
    <TextField
      label={label}
      hint={hint}
      value={value}
      onChange={(x) =>
        onChange(
          upper
            ? x.toUpperCase().replace(/\s/g, '').slice(0, length)
            : numeric
              ? x.replace(/\D/g, '').slice(0, length)
              : x.slice(0, length),
        )
      }
      inputMode={numeric ? 'numeric' : 'text'}
      optional={optional}
      testId={`input-${id}`}
    />
  );
}

export function IdentitySection({ onDone }: { onDone?: () => void }) {
  const t = useT('s.identity');
  const f = useT('f');
  const flow = useFlow();
  const [readConsent, setReadConsent] = useState(false);
  const form = useSectionForm<IdentityState>('identity', () => blank, blank);
  const data = form.view?.data as IdentityData | undefined;
  const v = form.value;
  const edit = (k: string) => () => form.setValue({ ...v, edit: { ...v.edit, [k]: true } });
  const num = (kind: 'aadhaar' | 'pan' | 'uan' | 'esic') =>
    (data?.numbers?.[kind] ?? null) as NumberView | null;
  const consented = data?.aadhaarConsent === true;

  const build = () => {
    const out: Rec = {};
    for (const kind of ['aadhaar', 'pan', 'uan', 'esic'] as const) {
      if (v[kind].trim() !== '') out[kind] = v[kind];
    }
    if (v.passportNumber.trim() !== '') {
      out.passport = {
        number: v.passportNumber.trim(),
        expiryDate: v.passportExpiry,
        issuingCountry: orNull(v.passportCountry),
      };
    }
    if (v.licenceNumber.trim() !== '') {
      out.drivingLicence = { number: v.licenceNumber.trim(), expiryDate: v.licenceExpiry };
    }
    if (v.consent) out.aadhaarConsent = true;
    return out;
  };

  return (
    <SectionCard
      itemKey="identity"
      title={t('title')}
      description={t('why')}
      onDone={onDone}
      onSave={async () => {
        await flow.save('identity', build());
        form.setValue({ ...blank, edit: {} });
      }}
    >
      <Banner tone="info" title={t('sealedTitle')}>
        {t('sealedBody')}
      </Banner>
      <NumberField
        id="aadhaar"
        label={f('aadhaar')}
        hint={t('aadhaarHint')}
        filed={num('aadhaar')}
        value={v.aadhaar}
        editing={!!v.edit.aadhaar}
        onEdit={edit('aadhaar')}
        onChange={(x) => form.patch({ aadhaar: x })}
        numeric
        length={12}
      />
      {!consented && (
        <Card
          padding="md"
          className="flex flex-col gap-3 bg-surface-2"
          data-testid="aadhaar-consent"
        >
          <h3 className="text-headline">{data?.wording.title}</h3>
          <Button
            variant="link"
            className="self-start"
            onClick={() => setReadConsent(!readConsent)}
          >
            {readConsent ? t('hideWording') : t('readWording')}
          </Button>
          {readConsent && <p className="whitespace-pre-line text-callout">{data?.wording.body}</p>}
          <ConsentRow
            checked={v.consent}
            onChange={(x) => form.patch({ consent: x })}
            label={t('agreeAadhaar')}
            testId="agree-aadhaar"
          />
        </Card>
      )}
      <NumberField
        id="pan"
        label={f('pan')}
        hint={t('panHint')}
        filed={num('pan')}
        value={v.pan}
        editing={!!v.edit.pan}
        onEdit={edit('pan')}
        onChange={(x) => form.patch({ pan: x })}
        upper
        length={10}
      />
      <NumberField
        id="uan"
        label={f('uan')}
        hint={t('uanHint')}
        filed={num('uan')}
        value={v.uan}
        editing={!!v.edit.uan}
        onEdit={edit('uan')}
        onChange={(x) => form.patch({ uan: x })}
        numeric
        length={12}
        optional
      />
      <NumberField
        id="esic"
        label={f('esic')}
        hint={t('esicHint')}
        filed={num('esic')}
        value={v.esic}
        editing={!!v.edit.esic}
        onEdit={edit('esic')}
        onChange={(x) => form.patch({ esic: x })}
        numeric
        length={10}
        optional
      />
      <h3 className="text-headline">{t('passport')}</h3>
      {data?.passport && !v.edit.passport ? (
        <div
          className="flex items-center justify-between gap-3 rounded-card border border-border bg-surface-2 p-4"
          data-testid="number-passport"
        >
          <div>
            <p className="num text-headline">{data.passport.masked}</p>
            <p className="text-caption text-text-2">
              {t('validUntil', { date: day(data.passport.expiryDate) })}
            </p>
          </div>
          <Button variant="secondary" size="sm" onClick={edit('passport')}>
            {t('change')}
          </Button>
        </div>
      ) : (
        <>
          <TextField
            label={t('passportNumber')}
            value={v.passportNumber}
            onChange={(x) => form.patch({ passportNumber: x.toUpperCase().slice(0, 20) })}
            optional
          />
          <TextField
            label={t('expiry')}
            type="date"
            min={flow.today}
            today={flow.today}
            value={v.passportExpiry}
            onChange={(x) => form.patch({ passportExpiry: x })}
            optional
          />
          <TextField
            label={t('issuingCountry')}
            value={v.passportCountry}
            onChange={(x) => form.patch({ passportCountry: x })}
            optional
          />
        </>
      )}
      <h3 className="text-headline">{t('licence')}</h3>
      {data?.drivingLicence && !v.edit.licence ? (
        <div
          className="flex items-center justify-between gap-3 rounded-card border border-border bg-surface-2 p-4"
          data-testid="number-licence"
        >
          <div>
            <p className="num text-headline">{data.drivingLicence.masked}</p>
            <p className="text-caption text-text-2">
              {t('validUntil', { date: day(data.drivingLicence.expiryDate) })}
            </p>
          </div>
          <Button variant="secondary" size="sm" onClick={edit('licence')}>
            {t('change')}
          </Button>
        </div>
      ) : (
        <>
          <TextField
            label={t('licenceNumber')}
            value={v.licenceNumber}
            onChange={(x) => form.patch({ licenceNumber: x.toUpperCase().slice(0, 20) })}
            optional
          />
          <TextField
            label={t('expiry')}
            type="date"
            min={flow.today}
            today={flow.today}
            value={v.licenceExpiry}
            onChange={(x) => form.patch({ licenceExpiry: x })}
            optional
          />
        </>
      )}
    </SectionCard>
  );
}

// ---------------------------------------------------------------------------------------- bank

interface BankData {
  draft: {
    accountHolderName: string;
    bankName: string;
    branch: string | null;
    ifsc: string;
    micr: string | null;
    accountType: string;
    masked: string;
  } | null;
  filed: {
    accountHolderName: string;
    bankName: string;
    branch: string | null;
    ifsc: string;
    micr: string | null;
    accountType: string;
    masked: string;
    state: string;
  } | null;
}
interface BankState {
  accountHolderName: string;
  bankName: string;
  branch: string;
  ifsc: string;
  micr: string;
  accountType: string;
  accountNumber: string;
}
const bankBlank: BankState = {
  accountHolderName: '',
  bankName: '',
  branch: '',
  ifsc: '',
  micr: '',
  accountType: 'savings',
  accountNumber: '',
};

export function BankSection({ onDone }: { onDone?: () => void }) {
  const t = useT('s.bank');
  const f = useT('f');

  const form = useSectionForm<BankState>(
    'bank',
    (d) => {
      const x = d as BankData;
      const src = x.draft ?? x.filed;
      return src
        ? {
            accountHolderName: src.accountHolderName,
            bankName: src.bankName,
            branch: str(src.branch),
            ifsc: src.ifsc,
            micr: str(src.micr),
            accountType: src.accountType,
            accountNumber: '',
          }
        : bankBlank;
    },
    bankBlank,
  );
  const data = form.view?.data as BankData | undefined;
  const v = form.value;
  const shown = data?.draft ?? data?.filed ?? null;
  const [retype, setRetype] = useState(false);
  const filing = shown !== null && !retype;
  return (
    <SectionCard
      itemKey="bank"
      title={t('title')}
      description={t('why')}
      onDone={onDone}
      onSave={async () => {
        if (filing) return;
        await form.save({
          accountHolderName: v.accountHolderName,
          bankName: v.bankName,
          branch: orNull(v.branch),
          ifsc: v.ifsc,
          micr: orNull(v.micr),
          accountType: v.accountType,
          accountNumber: v.accountNumber,
        });
        form.patch({ accountNumber: '' });
        setRetype(false);
      }}
    >
      <Banner tone="info" title={t('sealedTitle')}>
        {t('sealedBody')}
      </Banner>
      {filing && shown ? (
        <div
          className="flex items-center justify-between gap-3 rounded-card border border-border bg-surface-2 p-4"
          data-testid="bank-filed"
        >
          <div className="min-w-0">
            <p className="text-headline">{shown.bankName}</p>
            <p className="text-callout text-text-2">{shown.accountHolderName}</p>
            <p className="num text-callout" data-testid="masked-bank">
              {shown.masked}
            </p>
            <p className="num text-caption text-text-2">
              {shown.ifsc}
              {shown.micr ? ` · ${shown.micr}` : ''}
            </p>
          </div>
          <Button variant="secondary" size="sm" onClick={() => setRetype(true)}>
            {t('change')}
          </Button>
        </div>
      ) : (
        <>
          <TextField
            label={t('holder')}
            value={v.accountHolderName}
            onChange={(x) => form.patch({ accountHolderName: x })}
          />
          <TextField
            label={t('bankName')}
            value={v.bankName}
            onChange={(x) => form.patch({ bankName: x })}
          />
          <TextField
            label={t('branch')}
            value={v.branch}
            onChange={(x) => form.patch({ branch: x })}
            optional
          />
          <TextField
            label={f('ifsc')}
            hint={t('ifscHint')}
            value={v.ifsc}
            onChange={(x) => form.patch({ ifsc: x.toUpperCase().replace(/\s/g, '').slice(0, 11) })}
            testId="input-ifsc"
          />
          <TextField
            label={f('micr')}
            hint={t('micrHint')}
            inputMode="numeric"
            value={v.micr}
            onChange={(x) => form.patch({ micr: x.replace(/\D/g, '').slice(0, 9) })}
            optional
            testId="input-micr"
          />
          <SelectField
            label={t('accountType')}
            value={v.accountType}
            onChange={(x) => form.patch({ accountType: x })}
            options={[
              { value: 'savings', label: t('savings') },
              { value: 'current', label: t('current') },
            ]}
          />
          <TextField
            label={t('accountNumber')}
            hint={t('accountHint')}
            inputMode="numeric"
            value={v.accountNumber}
            onChange={(x) => form.patch({ accountNumber: x.replace(/\D/g, '').slice(0, 20) })}
            testId="input-account"
          />
        </>
      )}
    </SectionCard>
  );
}
