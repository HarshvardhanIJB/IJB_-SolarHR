'use client';

import { Button, Card, CardHeader, Field, Input, Select, Skeleton, toast } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useCompanyErrorText } from './shared';

interface Rules {
  weeklyOffMoney: 'larger' | 'both';
  holidayRestDay: boolean;
  rateMultipleHundredths: number;
  registerRequired: boolean;
}

/**
 * The company's choices about overtime for eligible staff, each with the default that applies until
 * it chooses. A change is proposed here and takes effect when a second person approves it.
 */
export function OvertimeRulesCard() {
  const t = useTranslations('company.overtime.rules');
  const errorText = useCompanyErrorText();
  const utils = trpc.useUtils();
  const setting = trpc.company.overtimeRules.get.useQuery(undefined, { retry: false });
  const propose = trpc.company.overtimeRules.propose.useMutation({
    onSuccess: () => {
      toast({ title: t('sent'), tone: 'positive' });
      setDraft(null);
      void utils.company.invalidate();
    },
    onError: (e) => toast({ title: errorText(e), tone: 'negative' }),
  });
  const [draft, setDraft] = useState<
    (Omit<Rules, 'rateMultipleHundredths'> & { rate: string }) | null
  >(null);
  if (setting.isLoadingError) {
    return (
      <LoadError query={{ refetch: setting.refetch }} title={t('loadFailed')}>
        {errorText(setting.error)}
      </LoadError>
    );
  }
  const data = setting.data;
  if (!data) return <Skeleton className="h-40" />;
  const form = draft ?? {
    weeklyOffMoney: data.current.weeklyOffMoney,
    holidayRestDay: data.current.holidayRestDay,
    registerRequired: data.current.registerRequired,
    rate: String(data.current.rateMultipleHundredths / 100),
  };
  const hundredths = Math.round(Number(form.rate) * 100);
  const rateValid = hundredths >= 200 && hundredths <= 500;
  const yesNo = (value: boolean, set: (next: boolean) => void, label: string) => (
    <Field label={label}>
      <Select
        aria-label={label}
        value={value ? 'yes' : 'no'}
        onValueChange={(v) => set(v === 'yes')}
        options={(['no', 'yes'] as const).map((v) => ({ value: v, label: t(v) }))}
      />
    </Field>
  );
  return (
    <Card>
      <CardHeader title={t('title')} subtitle={t('subtitle')} />
      {setting.isError && (
        <LoadError query={{ refetch: setting.refetch }} title={t('loadFailed')}>
          {errorText(setting.error)}
        </LoadError>
      )}
      <form
        className="flex flex-col gap-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (!rateValid) return;
          propose.mutate({
            weeklyOffMoney: form.weeklyOffMoney,
            holidayRestDay: form.holidayRestDay,
            registerRequired: form.registerRequired,
            rateMultipleHundredths: hundredths,
          });
        }}
      >
        <Field label={t('weeklyOffMoney')} hint={t('weeklyOffHint')}>
          <Select
            aria-label={t('weeklyOffMoney')}
            value={form.weeklyOffMoney}
            onValueChange={(v) =>
              setDraft({ ...form, weeklyOffMoney: v as Rules['weeklyOffMoney'] })
            }
            options={(['larger', 'both'] as const).map((v) => ({ value: v, label: t(v) }))}
          />
        </Field>
        {yesNo(
          form.holidayRestDay,
          (holidayRestDay) => setDraft({ ...form, holidayRestDay }),
          t('holidayRestDay'),
        )}
        <Field label={t('rate')} hint={t('rateHint')}>
          <Input
            inputMode="decimal"
            aria-label={t('rate')}
            value={form.rate}
            onChange={(e) => setDraft({ ...form, rate: e.target.value.replace(/[^0-9.]/g, '') })}
          />
        </Field>
        {yesNo(
          form.registerRequired,
          (registerRequired) => setDraft({ ...form, registerRequired }),
          t('registerRequired'),
        )}
        {data.pending ? (
          <p className="text-callout text-text-2">{t('waiting')}</p>
        ) : (
          data.canChange && (
            <div>
              <Button
                variant="primary"
                type="submit"
                disabled={draft === null || !rateValid}
                loading={propose.isPending}
              >
                {t('propose')}
              </Button>
            </div>
          )
        )}
      </form>
    </Card>
  );
}
