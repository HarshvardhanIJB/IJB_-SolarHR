'use client';

import { Button, Field, Input, Select, Skeleton, formatDate, toast } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { RecordSection } from '../org/record-section';
import { useErrorText } from './hooks';

type Class = 'eligible' | 'exempt';

/**
 * The person's overtime class on their employment record: what is in force, its history, and for
 * those who manage employment, a proposal with its reason that a second person approves.
 */
export function OvertimeClassCard({ personId }: { personId: string }) {
  const t = useTranslations('people.overtimeClass');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const query = trpc.people.overtimeClass.get.useQuery({ personId }, { retry: false });
  const propose = trpc.people.overtimeClass.propose.useMutation({
    onSuccess: () => {
      toast({ title: t('sent'), tone: 'positive' });
      setReason('');
      setValue(null);
      void utils.people.invalidate();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const [value, setValue] = useState<Class | null>(null);
  const [from, setFrom] = useState<string | null>(null);
  const [reason, setReason] = useState('');

  if (query.isLoading) return <Skeleton className="h-32" rounded="card" />;
  if (query.isLoadingError || !query.data) return <LoadError query={query} />;
  const data = query.data;
  const start = from ?? data.next ?? data.starts[0] ?? null;
  const pending = data.history.some((h) => h.status === 'pending');
  return (
    <RecordSection title={t('title')} subtitle={t('decides')}>
      <p className="mb-3 text-body" data-testid="overtime-class">
        {data.current ? t(data.current.overtimeClass) : t('none')}
        {data.current?.source === 'default' && (
          <span className="text-text-2"> · {t('fromDefault')}</span>
        )}
      </p>
      {data.history.length > 0 && (
        <ul className="mb-4 flex flex-col divide-y divide-border">
          {data.history.map((h) => (
            <li key={h.id} className="py-2 text-callout">
              {t(h.overtimeClass)} · {t('from', { date: formatDate(h.effectiveFrom) })} ·{' '}
              {t(`status.${h.status as 'pending'}`)}
              <span className="block text-text-2">{h.reason}</span>
            </li>
          ))}
        </ul>
      )}
      {data.canPropose && !pending && data.starts.length === 0 && (
        <p className="text-callout text-text-2">{t('noStart')}</p>
      )}
      {start && !pending && (
        <form
          className="flex max-w-xl flex-col gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (value && reason.trim().length >= 3)
              propose.mutate({
                personId,
                overtimeClass: value,
                from: start,
                reason: reason.trim(),
              });
          }}
        >
          <Field label={t('choose')}>
            <Select
              aria-label={t('choose')}
              value={value ?? ''}
              onValueChange={(v) => setValue(v as Class)}
              options={(['eligible', 'exempt'] as const).map((v) => ({ value: v, label: t(v) }))}
            />
          </Field>
          <Field label={t('start')}>
            <Select
              aria-label={t('start')}
              value={start}
              onValueChange={setFrom}
              options={data.starts.map((date) => ({ value: date, label: formatDate(date) }))}
            />
          </Field>
          <Field label={t('reason')} required>
            <Input
              value={reason}
              maxLength={1000}
              onChange={(e) => setReason(e.target.value)}
              aria-label={t('reason')}
            />
          </Field>
          <div>
            <Button
              variant="primary"
              type="submit"
              disabled={!value || reason.trim().length < 3}
              loading={propose.isPending}
            >
              {t('propose')}
            </Button>
          </div>
        </form>
      )}
    </RecordSection>
  );
}
