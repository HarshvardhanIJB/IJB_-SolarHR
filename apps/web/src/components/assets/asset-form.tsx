'use client';

import {
  Button,
  Field,
  Input,
  MoneyInput,
  Select,
  Sheet,
  SheetContent,
  Textarea,
  toast,
} from '@solarhr/ui';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { DateField, useFail, useNs, useReturnFocus } from '../records/shared';

export interface AssetValues {
  typeId: string;
  tag: string;
  serialNo: string;
  name: string;
  purchaseDate: string;
  purchaseValue: bigint | null;
  warrantyEnd: string;
  locationId: string;
  legalEntityId: string;
  departmentId: string;
  note: string;
}

const EMPTY: AssetValues = {
  typeId: '',
  tag: '',
  serialNo: '',
  name: '',
  purchaseDate: '',
  purchaseValue: null,
  warrantyEnd: '',
  locationId: '',
  legalEntityId: '',
  departmentId: '',
  note: '',
};

const NONE = 'none';

/** Adds or edits one piece of equipment. */
export function AssetForm({
  open,
  onOpenChange,
  assetId,
  initial,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  assetId?: string;
  initial?: AssetValues;
}) {
  const t = useNs('assets.form');
  const fail = useFail();
  useReturnFocus(open);
  const utils = trpc.useUtils();
  const options = trpc.assets.options.useQuery(undefined, { enabled: open });
  const types = trpc.assets.types.list.useQuery(undefined, { enabled: open });
  const create = trpc.assets.register.create.useMutation();
  const update = trpc.assets.register.update.useMutation();
  const [values, setValues] = useState<AssetValues>(initial ?? EMPTY);
  const set = <K extends keyof AssetValues>(key: K, value: AssetValues[K]) =>
    setValues((v) => ({ ...v, [key]: value }));

  const payload = () => ({
    typeId: values.typeId,
    tag: values.tag,
    serialNo: values.serialNo || null,
    name: values.name,
    purchaseDate: values.purchaseDate || null,
    purchaseValuePaise: values.purchaseValue === null ? null : String(values.purchaseValue),
    warrantyEnd: values.warrantyEnd || null,
    locationId: values.locationId || null,
    legalEntityId: values.legalEntityId || null,
    departmentId: values.departmentId || null,
    note: values.note || null,
  });
  const done = () => {
    toast({ title: t('saved'), tone: 'positive' });
    void utils.assets.invalidate();
    onOpenChange(false);
    if (!assetId) setValues(EMPTY);
  };
  const save = () => {
    if (assetId) update.mutate({ assetId, values: payload() }, { onSuccess: done, onError: fail });
    else create.mutate(payload(), { onSuccess: done, onError: fail });
  };

  const choose = (
    key: 'locationId' | 'legalEntityId' | 'departmentId',
    label: string,
    list: { id: string; name: string }[],
  ) => (
    <Field label={label}>
      <Select
        value={values[key] || NONE}
        onValueChange={(v) => set(key, v === NONE ? '' : v)}
        options={[
          { value: NONE, label: t('none') },
          ...list.map((x) => ({ value: x.id, label: x.name })),
        ]}
      />
    </Field>
  );

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        title={assetId ? t('editTitle') : t('addTitle')}
        footer={
          <Button
            variant="primary"
            loading={create.isPending || update.isPending}
            disabled={!values.typeId || !values.tag.trim() || !values.name.trim()}
            onClick={save}
            data-testid="asset-save"
          >
            {t('save')}
          </Button>
        }
      >
        <div className="flex flex-col gap-4">
          <Field label={t('type')} required>
            <Select
              value={values.typeId}
              disabled={Boolean(assetId)}
              onValueChange={(v) => set('typeId', v)}
              options={(types.data ?? [])
                .filter((x) => x.family === 'equipment' && x.active)
                .map((x) => ({ value: x.id, label: x.name }))}
            />
          </Field>
          <Field label={t('tag')} required>
            <Input value={values.tag} onChange={(e) => set('tag', e.target.value)} />
          </Field>
          <Field label={t('serial')}>
            <Input value={values.serialNo} onChange={(e) => set('serialNo', e.target.value)} />
          </Field>
          <Field label={t('name')} required>
            <Input value={values.name} onChange={(e) => set('name', e.target.value)} />
          </Field>
          <Field label={t('purchased')}>
            <DateField value={values.purchaseDate} onChange={(v) => set('purchaseDate', v)} />
          </Field>
          <Field label={t('value')}>
            <MoneyInput
              value={values.purchaseValue}
              onValueChange={(v) => set('purchaseValue', v)}
            />
          </Field>
          <Field label={t('warranty')}>
            <DateField value={values.warrantyEnd} onChange={(v) => set('warrantyEnd', v)} />
          </Field>
          {choose('locationId', t('location'), options.data?.locations ?? [])}
          {choose('legalEntityId', t('entity'), options.data?.entities ?? [])}
          {choose('departmentId', t('department'), options.data?.departments ?? [])}
          <Field label={t('note')}>
            <Textarea rows={2} value={values.note} onChange={(e) => set('note', e.target.value)} />
          </Field>
        </div>
      </SheetContent>
    </Sheet>
  );
}
