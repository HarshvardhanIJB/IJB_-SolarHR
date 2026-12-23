'use client';

import {
  Banner,
  Button,
  Field,
  Input,
  Select,
  Sheet,
  SheetContent,
  Textarea,
  toast,
} from '@solarhr/ui';
import type { inferRouterInputs } from '@trpc/server';
import { Plus, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { trpc } from '../../trpc/client';
import type { AppRouter } from '../../server/routers/_app';
import type { RouterOutputs } from '../org/hooks';
import { useCompanyErrorText, useStateOptions } from './shared';

type Entity = RouterOutputs['org']['entities']['list'][number];
type UpdateInput = Extract<
  inferRouterInputs<AppRouter>['company']['entities']['propose'],
  { kind: 'update' }
>;

const REGISTRATION_KINDS = [
  'pf',
  'esi',
  'pt',
  'lwf',
  'gst',
  'tan',
  'shops_establishment',
  'other',
] as const;
type RegistrationKind = (typeof REGISTRATION_KINDS)[number];

interface RegistrationRow {
  kind: RegistrationKind;
  stateCode: string;
  registrationNumber: string;
  authority: string;
}

interface Values {
  code: string;
  legalName: string;
  tradeName: string;
  cin: string;
  pan: string;
  addressLine1: string;
  addressLine2: string;
  city: string;
  stateCode: string;
  pincode: string;
  bankName: string;
  branch: string;
  ifsc: string;
  accountName: string;
  accountNumber: string;
  reason: string;
}

const nullable = (v: string) => (v.trim() ? v.trim() : null);

const empty: Values = {
  code: '',
  legalName: '',
  tradeName: '',
  cin: '',
  pan: '',
  addressLine1: '',
  addressLine2: '',
  city: '',
  stateCode: '',
  pincode: '',
  bankName: '',
  branch: '',
  ifsc: '',
  accountName: '',
  accountNumber: '',
  reason: '',
};

const fromEntity = (entity: Entity): Values => ({
  ...empty,
  code: entity.code,
  legalName: entity.legalName,
  tradeName: entity.tradeName ?? '',
  cin: entity.cin ?? '',
  addressLine1: entity.addressLine1,
  addressLine2: entity.addressLine2 ?? '',
  city: entity.city,
  stateCode: entity.stateCode,
  pincode: entity.pincode,
});

/**
 * Add or change a legal entity, in a sheet. Saving only proposes: a second person approves it
 * before anything is created or changed. In change mode only what differs is sent; the PAN and the
 * bank account number are blank (they are not shown again) and stay as they are unless filled in.
 */
export function EntityForm({
  open,
  onOpenChange,
  entity,
  onSent,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The entity being changed; none when adding. */
  entity?: Entity | null;
  onSent: () => void;
}) {
  const t = useTranslations('company.entities.form');
  const tk = useTranslations('company.entities.kinds');
  const tc = useTranslations('company.common');
  const errorText = useCompanyErrorText();
  const stateOptions = useStateOptions();
  const propose = trpc.company.entities.propose.useMutation();
  const [values, setValues] = useState<Values>(empty);
  const [registrations, setRegistrations] = useState<RegistrationRow[]>([]);
  const [touched, setTouched] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const editing = Boolean(entity);

  useEffect(() => {
    if (open) {
      setValues(entity ? fromEntity(entity) : empty);
      setRegistrations([]);
      setTouched(false);
      setFailure(null);
    }
  }, [open, entity]);

  const set = (key: keyof Values) => (value: string) => setValues((v) => ({ ...v, [key]: value }));
  const text = (key: keyof Values) => values[key].trim();
  const bankStarted = ['bankName', 'branch', 'ifsc', 'accountName', 'accountNumber'].some(
    (k) => text(k as keyof Values) !== '',
  );
  const bankMissing =
    bankStarted &&
    ['bankName', 'ifsc', 'accountName', 'accountNumber'].some((k) => !text(k as keyof Values));
  const requiredKeys: (keyof Values)[] = editing
    ? ['legalName', 'addressLine1', 'city', 'stateCode', 'pincode']
    : ['code', 'legalName', 'pan', 'addressLine1', 'city', 'stateCode', 'pincode'];
  const missing =
    requiredKeys.some((k) => !text(k)) ||
    registrations.some((r) => !r.registrationNumber.trim()) ||
    bankMissing;

  const error = (key: keyof Values) =>
    touched && requiredKeys.includes(key) && !text(key) ? tc('required') : undefined;
  const field = (
    key: keyof Values,
    label: string,
    extra: { hint?: string; required?: boolean; type?: string } = {},
  ) => {
    const e = error(key);
    return (
      <Field
        label={label}
        required={extra.required ?? requiredKeys.includes(key)}
        {...(extra.hint ? { hint: extra.hint } : {})}
        {...(e ? { error: e } : {})}
      >
        <Input
          value={values[key]}
          disabled={key === 'code' && editing}
          {...(extra.type ? { type: extra.type } : {})}
          onChange={(ev) => set(key)(ev.target.value)}
        />
      </Field>
    );
  };

  const submit = async () => {
    setTouched(true);
    setFailure(null);
    if (missing) return;
    const regs = registrations.map((r) => ({
      kind: r.kind,
      ...(r.stateCode ? { stateCode: r.stateCode } : {}),
      registrationNumber: r.registrationNumber.trim(),
      ...(r.authority.trim() ? { authority: r.authority.trim() } : {}),
    }));
    const bank = bankStarted
      ? {
          bankName: text('bankName'),
          ...(text('branch') ? { branch: text('branch') } : {}),
          ifsc: text('ifsc'),
          accountName: text('accountName'),
          accountNumber: text('accountNumber'),
        }
      : null;
    const reason = text('reason') ? { reason: text('reason') } : {};
    try {
      if (entity) {
        const update: UpdateInput = { kind: 'update', entityId: entity.id };
        const differs = (key: keyof Values, before: string | null | undefined) =>
          values[key].trim() !== (before ?? '');
        if (differs('legalName', entity.legalName)) update.legalName = text('legalName');
        if (differs('tradeName', entity.tradeName)) update.tradeName = nullable(values.tradeName);
        if (differs('cin', entity.cin)) update.cin = nullable(values.cin);
        if (differs('addressLine1', entity.addressLine1))
          update.addressLine1 = text('addressLine1');
        if (differs('addressLine2', entity.addressLine2))
          update.addressLine2 = nullable(values.addressLine2);
        if (differs('city', entity.city)) update.city = text('city');
        if (differs('stateCode', entity.stateCode)) update.stateCode = text('stateCode');
        if (differs('pincode', entity.pincode)) update.pincode = text('pincode');
        if (text('pan')) update.pan = text('pan');
        if (regs.length) update.registrations = regs;
        if (bank) update.salaryBank = bank;
        if (text('reason')) update.reason = text('reason');
        await propose.mutateAsync(update);
      } else {
        await propose.mutateAsync({
          kind: 'create',
          code: text('code'),
          legalName: text('legalName'),
          ...(text('tradeName') ? { tradeName: text('tradeName') } : {}),
          ...(text('cin') ? { cin: text('cin') } : {}),
          pan: text('pan'),
          addressLine1: text('addressLine1'),
          ...(text('addressLine2') ? { addressLine2: text('addressLine2') } : {}),
          city: text('city'),
          stateCode: text('stateCode'),
          pincode: text('pincode'),
          registrations: regs,
          ...(bank ? { salaryBank: bank } : {}),
          ...reason,
        });
      }
      toast({ title: tc('sentTitle'), tone: 'positive' });
      onOpenChange(false);
      onSent();
    } catch (e) {
      setFailure(errorText(e));
    }
  };

  const updateReg = (index: number, patch: Partial<RegistrationRow>) =>
    setRegistrations((rows) => rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        width="lg"
        title={editing ? t('editTitle') : t('newTitle')}
        footer={
          <>
            <Button onClick={() => onOpenChange(false)}>{tc('cancel')}</Button>
            <Button variant="primary" type="submit" form="entity-form" loading={propose.isPending}>
              {t('submit')}
            </Button>
          </>
        }
      >
        <form
          id="entity-form"
          className="flex flex-col gap-6"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <fieldset className="flex flex-col gap-4">
            <legend className="mb-2 text-headline">{t('identity')}</legend>
            {field('code', t('code'), { hint: t('codeHint') })}
            {field('legalName', t('legalName'))}
            {field('tradeName', t('tradeName'), { required: false })}
            {field('cin', t('cin'), { required: false })}
            {field(
              'pan',
              t('pan'),
              editing ? { hint: t('panHint'), required: false } : { hint: t('panHintNew') },
            )}
          </fieldset>
          <fieldset className="flex flex-col gap-4">
            <legend className="mb-2 text-headline">{t('address')}</legend>
            {field('addressLine1', t('line1'))}
            {field('addressLine2', t('line2'), { required: false })}
            {field('city', t('city'))}
            <Field
              label={t('state')}
              required
              {...(error('stateCode') ? { error: error('stateCode')! } : {})}
            >
              <Select
                options={stateOptions}
                value={values.stateCode}
                placeholder={t('statePlaceholder')}
                onValueChange={set('stateCode')}
              />
            </Field>
            {field('pincode', t('pincode'))}
          </fieldset>
          <fieldset className="flex flex-col gap-4">
            <legend className="mb-1 text-headline">{t('registrations')}</legend>
            <p className="text-callout text-text-2">{t('registrationsHint')}</p>
            {registrations.map((row, index) => (
              <div
                key={index}
                className="flex flex-col gap-3 rounded-card border border-border p-3"
              >
                <Field label={t('regKind')} required>
                  <Select
                    options={REGISTRATION_KINDS.map((k) => ({ value: k, label: tk(k) }))}
                    value={row.kind}
                    onValueChange={(v) => updateReg(index, { kind: v as RegistrationKind })}
                  />
                </Field>
                <Field label={t('regState')} optionalLabel={tc('optional')}>
                  <Select
                    options={[{ value: '-', label: tc('none') }, ...stateOptions]}
                    value={row.stateCode || '-'}
                    onValueChange={(v) => updateReg(index, { stateCode: v === '-' ? '' : v })}
                  />
                </Field>
                <Field
                  label={t('regNumber')}
                  required
                  {...(touched && !row.registrationNumber.trim() ? { error: tc('required') } : {})}
                >
                  <Input
                    value={row.registrationNumber}
                    onChange={(e) => updateReg(index, { registrationNumber: e.target.value })}
                  />
                </Field>
                <Field label={t('regAuthority')} optionalLabel={tc('optional')}>
                  <Input
                    value={row.authority}
                    onChange={(e) => updateReg(index, { authority: e.target.value })}
                  />
                </Field>
                <div>
                  <Button
                    variant="ghost"
                    leading={<Trash2 />}
                    onClick={() => setRegistrations((rows) => rows.filter((_, i) => i !== index))}
                  >
                    {t('removeRegistration')}
                  </Button>
                </div>
              </div>
            ))}
            <div>
              <Button
                leading={<Plus />}
                onClick={() =>
                  setRegistrations((rows) => [
                    ...rows,
                    { kind: 'pf', stateCode: '', registrationNumber: '', authority: '' },
                  ])
                }
              >
                {t('addRegistration')}
              </Button>
            </div>
          </fieldset>
          <fieldset className="flex flex-col gap-4">
            <legend className="mb-1 text-headline">{t('bank')}</legend>
            <p className="text-callout text-text-2">{t('bankHint')}</p>
            {(
              [
                ['bankName', t('bankName')],
                ['branch', t('branch')],
                ['ifsc', t('ifsc')],
                ['accountName', t('accountName')],
              ] as const
            ).map(([key, label]) => (
              <Field
                key={key}
                label={label}
                optionalLabel={tc('optional')}
                {...(touched && bankStarted && key !== 'branch' && !text(key)
                  ? { error: tc('required') }
                  : {})}
              >
                <Input value={values[key]} onChange={(e) => set(key)(e.target.value)} />
              </Field>
            ))}
            <Field
              label={t('accountNumber')}
              optionalLabel={tc('optional')}
              {...(editing ? { hint: t('accountNumberHint') } : {})}
              {...(touched && bankStarted && !text('accountNumber')
                ? { error: tc('required') }
                : {})}
            >
              <Input
                value={values.accountNumber}
                autoComplete="off"
                inputMode="numeric"
                onChange={(e) => set('accountNumber')(e.target.value)}
              />
            </Field>
          </fieldset>
          <Field label={t('reason')} optionalLabel={tc('optional')}>
            <Textarea value={values.reason} onChange={(e) => set('reason')(e.target.value)} />
          </Field>
          {failure && <Banner tone="negative" title={failure} />}
        </form>
      </SheetContent>
    </Sheet>
  );
}
