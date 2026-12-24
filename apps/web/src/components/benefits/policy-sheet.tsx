'use client';

import {
  Banner,
  Button,
  Checkbox,
  DatePicker,
  Field,
  Input,
  Select,
  Sheet,
  SheetContent,
  toast,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { BENEFIT_KINDS, EMPLOYMENT_TYPES, type BenefitKind } from '@solarhr/module-benefits/client';
import { trpc } from '../../trpc/client';
import { useOrgToday } from '../org-today';
import { useBenefitError } from './hooks';

/** A new policy, or a draft one changed: insurer, number, period and who it is offered to. */
export function PolicySheet({
  open,
  onClose,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const t = useTranslations('benefits.policyForm');
  const tc = useTranslations('benefits.common');
  const kindName = useTranslations('benefits.kind');
  const typeName = useTranslations('benefits.employmentType');
  const errorText = useBenefitError();
  const utils = trpc.useUtils();
  const today = useOrgToday();
  const options = trpc.benefits.policies.options.useQuery(undefined, {
    enabled: open,
    retry: false,
  });
  const [kind, setKind] = useState<BenefitKind>('health');
  const [name, setName] = useState('');
  const [insurer, setInsurer] = useState('');
  const [number, setNumber] = useState('');
  const [from, setFrom] = useState<string | null>(today);
  const [to, setTo] = useState<string | null>(null);
  const [entities, setEntities] = useState<string[]>([]);
  const [types, setTypes] = useState<string[]>([]);
  const [excludesEsi, setExcludesEsi] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const create = trpc.benefits.policies.create.useMutation({
    onSuccess: (r) => {
      toast({ title: t('created'), tone: 'positive' });
      void utils.benefits.invalidate();
      onClose();
      onSaved(r.id);
    },
    onError: (e) => setError(errorText(e)),
  });

  const submit = () => {
    setError(null);
    if (
      name.trim().length < 3 ||
      insurer.trim().length < 2 ||
      number.trim().length < 2 ||
      !from ||
      !to
    ) {
      setError(t('incomplete'));
      return;
    }
    create.mutate({
      kind,
      name: name.trim(),
      insurer: insurer.trim(),
      policyNumber: number.trim(),
      periodFrom: from,
      periodTo: to,
      legalEntityIds: entities.length > 0 ? entities : null,
      employmentTypes: types.length > 0 ? (types as (typeof EMPLOYMENT_TYPES)[number][]) : null,
      excludesEsi,
    });
  };
  const toggle = (list: string[], set: (v: string[]) => void, id: string, on: boolean) =>
    set(on ? [...list, id] : list.filter((x) => x !== id));

  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose()}>
      <SheetContent
        title={t('title')}
        footer={
          <>
            <Button onClick={onClose}>{tc('cancel')}</Button>
            <Button
              variant="primary"
              loading={create.isPending}
              onClick={submit}
              data-testid="policy-submit"
            >
              {t('create')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Field label={t('kind')} required>
            <Select
              value={kind}
              onValueChange={(v) => setKind(v as BenefitKind)}
              options={BENEFIT_KINDS.map((k) => ({ value: k, label: kindName(k) }))}
              aria-label={t('kind')}
            />
          </Field>
          <Field label={t('name')} required>
            <Input value={name} onChange={(e) => setName(e.target.value)} aria-label={t('name')} />
          </Field>
          <Field label={t('insurer')} required>
            <Input
              value={insurer}
              onChange={(e) => setInsurer(e.target.value)}
              aria-label={t('insurer')}
            />
          </Field>
          <Field label={t('number')} required>
            <Input
              value={number}
              onChange={(e) => setNumber(e.target.value)}
              aria-label={t('number')}
            />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('from')} required>
              <DatePicker value={from} onValueChange={setFrom} aria-label={t('from')} />
            </Field>
            <Field label={t('to')} required>
              <DatePicker
                value={to}
                onValueChange={setTo}
                {...(from ? { min: from } : {})}
                aria-label={t('to')}
              />
            </Field>
          </div>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-callout">{t('entities')}</legend>
            {options.data?.entities.map((e) => (
              <Checkbox
                key={e.id}
                checked={entities.includes(e.id)}
                onCheckedChange={(on) => toggle(entities, setEntities, e.id, on === true)}
                label={e.name}
              />
            ))}
            <p className="text-caption text-text-2">{t('allWhenNone')}</p>
          </fieldset>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-callout">{t('types')}</legend>
            {EMPLOYMENT_TYPES.map((type) => (
              <Checkbox
                key={type}
                checked={types.includes(type)}
                onCheckedChange={(on) => toggle(types, setTypes, type, on === true)}
                label={typeName(type)}
              />
            ))}
            <p className="text-caption text-text-2">{t('allWhenNone')}</p>
          </fieldset>
          <Checkbox
            checked={excludesEsi}
            onCheckedChange={(on) => setExcludesEsi(on === true)}
            label={t('excludesEsi')}
          />
          {error && <Banner tone="negative" title={error} />}
        </div>
      </SheetContent>
    </Sheet>
  );
}
