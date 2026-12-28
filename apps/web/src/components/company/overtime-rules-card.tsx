'use client';

import { Button, Card, CardHeader, Field, Input, Select, Skeleton, toast } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useCompanyErrorText } from './shared';

type Switch =
  | 'statutoryFloor'
  | 'statutoryHours'
  | 'ceilingBinds'
  | 'dailyHoursBind'
  | 'weeklyHoursBind'
  | 'restDayBinds'
  | 'holidayRestDay'
  | 'registerRequired';

interface Rules extends Record<Switch, boolean> {
  weeklyOffMoney: 'larger' | 'both';
  rateMultipleHundredths: number;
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
  const { rateMultipleHundredths, ...current } = data.current;
  const form = draft ?? { ...current, rate: String(rateMultipleHundredths / 100) };
  const hundredths = Math.round(Number(form.rate) * 100);
  const rateValid = hundredths >= 200 && hundredths <= 500;
  const yesNo = (name: Switch) => (
    <Field label={t(name)} hint={t(`${name}Hint`)}>
      <Select
        aria-label={t(name)}
        value={form[name] ? 'yes' : 'no'}
        onValueChange={(v) => setDraft({ ...form, [name]: v === 'yes' })}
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
            statutoryFloor: form.statutoryFloor,
            statutoryHours: form.statutoryHours,
            ceilingBinds: form.ceilingBinds,
            dailyHoursBind: form.dailyHoursBind,
            weeklyHoursBind: form.weeklyHoursBind,
            restDayBinds: form.restDayBinds,
            weeklyOffMoney: form.weeklyOffMoney,
            holidayRestDay: form.holidayRestDay,
            registerRequired: form.registerRequired,
            rateMultipleHundredths: hundredths,
          });
        }}
      >
        <h3 className="text-headline">{t('payHeading')}</h3>
        {yesNo('statutoryFloor')}
        {yesNo('statutoryHours')}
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
        <Field label={t('rate')} hint={t('rateHint')}>
          <Input
            inputMode="decimal"
            aria-label={t('rate')}
            value={form.rate}
            onChange={(e) => setDraft({ ...form, rate: e.target.value.replace(/[^0-9.]/g, '') })}
          />
        </Field>
        <h3 className="text-headline">{t('bindHeading')}</h3>
        {yesNo('ceilingBinds')}
        {yesNo('dailyHoursBind')}
        {yesNo('weeklyHoursBind')}
        {yesNo('restDayBinds')}
        <h3 className="text-headline">{t('otherHeading')}</h3>
        {yesNo('holidayRestDay')}
        {yesNo('registerRequired')}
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
