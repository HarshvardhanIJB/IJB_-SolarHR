'use client';

import {
  Button,
  Card,
  DatePicker,
  EmptyState,
  Field,
  Page,
  PageHeader,
  Select,
  Skeleton,
} from '@solarhr/ui';
import { Download } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { saveWorkbook, useErrorText, useFail, usePettyAccess } from './hooks';
import { VoucherList } from './parts';

/** Every posted voucher of the floats the person may see, with the Excel export. */
export function RegisterPage() {
  const t = useTranslations('pettyCash.register');
  const c = useTranslations('pettyCash.common');
  const access = usePettyAccess();
  const errorText = useErrorText();
  const fail = useFail();
  const today = trpc.pettyCash.vouchers.today.useQuery();
  const floats = trpc.pettyCash.floats.list.useQuery(undefined, { retry: false });
  const [floatId, setFloatId] = useState('');
  const [from, setFrom] = useState<string | null>(null);
  const [to, setTo] = useState<string | null>(null);
  const day = today.data?.today;
  // The financial year so far, until other dates are picked.
  const start = day
    ? `${Number(day.slice(0, 4)) - (Number(day.slice(5, 7)) < 4 ? 1 : 0)}-04-01`
    : null;
  const range = { from: from ?? start, to: to ?? day ?? null };
  const input =
    range.from && range.to
      ? { from: range.from, to: range.to, ...(floatId ? { floatId } : {}) }
      : null;
  const list = trpc.pettyCash.vouchers.register.useQuery(input ?? { from: '', to: '' }, {
    enabled: input !== null,
    retry: false,
  });
  const exporting = trpc.pettyCash.export.register.useMutation({
    onSuccess: (file) => saveWorkbook(file.base64, file.fileName),
    onError: fail,
  });
  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        back={{ href: '/staff/petty-cash', label: c('back') }}
        actions={
          access.export && (
            <Button
              leading={<Download />}
              disabled={!input}
              loading={exporting.isPending}
              onClick={() => input && exporting.mutate(input)}
            >
              {t('export')}
            </Button>
          )
        }
      />
      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <Field label={t('float')}>
          <Select
            aria-label={t('float')}
            value={floatId || 'all'}
            onValueChange={(v) => setFloatId(v === 'all' ? '' : v)}
            options={[
              { value: 'all', label: t('allFloats') },
              ...(floats.data?.floats ?? []).map((f) => ({
                value: f.id,
                label: `${f.code} · ${f.name}`,
              })),
            ]}
          />
        </Field>
        <Field label={t('from')}>
          <DatePicker
            aria-label={t('from')}
            value={range.from}
            onValueChange={setFrom}
            clearable={false}
            {...(day ? { today: day } : {})}
          />
        </Field>
        <Field label={t('to')}>
          <DatePicker
            aria-label={t('to')}
            value={range.to}
            onValueChange={setTo}
            clearable={false}
            {...(day ? { today: day } : {})}
          />
        </Field>
      </div>
      {list.isError && <LoadError query={list} title={errorText(list.error)} />}
      {list.isLoading ? (
        <Skeleton className="h-48" rounded="card" />
      ) : list.data && list.data.length === 0 ? (
        <EmptyState illustration="documents" title={t('emptyTitle')} description={t('emptyText')} />
      ) : list.data ? (
        <Card padding="md">
          <VoucherList vouchers={list.data} label={t('title')} />
        </Card>
      ) : null}
    </Page>
  );
}
