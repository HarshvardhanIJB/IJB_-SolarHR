'use client';

import {
  Banner,
  Button,
  Card,
  Combobox,
  DatePicker,
  Field,
  Input,
  Page,
  PageHeader,
  Select,
  SkeletonText,
  toast,
} from '@solarhr/ui';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useOrgToday } from '../org-today';
import { formatDay, useErrorText } from './hooks';
import { LeaveSectionNav } from './section-nav';

/**
 * The company's leave settings: when the leave year starts, when HR is told of an absence without
 * leave, and where people are based (a seat elsewhere is a posting, for site rotation leave).
 */
export function SettingsPage() {
  const t = useTranslations('leave.settings');
  const errorText = useErrorText();
  const current = trpc.leave.settings.get.useQuery(undefined, { retry: false });
  return (
    <Page>
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      <LeaveSectionNav />
      {current.isLoadingError && <LoadError query={current} title={errorText(current.error)} />}
      {current.isLoading && <SkeletonText lines={4} />}
      {current.data && <YearForm initial={current.data} />}
      <Bases />
    </Page>
  );
}

function YearForm({
  initial,
}: {
  initial: { yearStartMonth: number; absenceAlertDays: number | null };
}) {
  const t = useTranslations('leave.settings');
  const locale = useLocale();
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const save = trpc.leave.settings.save.useMutation();
  const [month, setMonth] = useState(String(initial.yearStartMonth));
  const [days, setDays] = useState(
    initial.absenceAlertDays === null ? '' : String(initial.absenceAlertDays),
  );
  const [failure, setFailure] = useState<string | null>(null);
  const names = new Intl.DateTimeFormat(locale, { month: 'long', timeZone: 'UTC' });
  return (
    <Card>
      <form
        className="flex max-w-md flex-col gap-4"
        aria-label={t('title')}
        onSubmit={async (e) => {
          e.preventDefault();
          setFailure(null);
          try {
            await save.mutateAsync({
              yearStartMonth: Number(month),
              absenceAlertDays: days === '' ? null : Number(days),
            });
            await utils.leave.invalidate();
            toast({ tone: 'positive', title: t('saved') });
          } catch (error) {
            setFailure(errorText(error));
          }
        }}
      >
        {failure && <Banner tone="negative" title={failure} />}
        <Field label={t('yearStart')} hint={t('yearStartHint')}>
          <Select
            aria-label={t('yearStart')}
            value={month}
            onValueChange={setMonth}
            options={Array.from({ length: 12 }, (_, i) => ({
              value: String(i + 1),
              label: names.format(new Date(Date.UTC(2000, i, 1))),
            }))}
          />
        </Field>
        <Field label={t('absenceDays')} hint={t('absenceHint')}>
          <Input
            inputMode="numeric"
            value={days}
            onChange={(e) => setDays(e.target.value.replace(/\D/g, ''))}
            placeholder={t('never')}
          />
        </Field>
        <Button type="submit" variant="primary" className="self-start" loading={save.isPending}>
          {t('save')}
        </Button>
      </form>
    </Card>
  );
}

function Bases() {
  const t = useTranslations('leave.settings');
  const locale = useLocale();
  const errorText = useErrorText();
  const today = useOrgToday();
  const utils = trpc.useUtils();
  const bases = trpc.leave.settings.bases.useQuery(undefined, { retry: false });
  const choices = trpc.leave.settings.choices.useQuery(undefined, { retry: false });
  const missing = trpc.leave.settings.missingPostings.useQuery(undefined, { retry: false });
  const save = trpc.leave.settings.saveBase.useMutation();
  const [personId, setPersonId] = useState('');
  const [locationId, setLocationId] = useState('');
  const [from, setFrom] = useState('');
  const [failure, setFailure] = useState<string | null>(null);
  return (
    <section aria-labelledby="bases" className="mt-8 flex flex-col gap-4">
      <div>
        <h2 id="bases" className="text-headline">
          {t('basesTitle')}
        </h2>
        <p className="text-callout text-text-2">{t('basesText')}</p>
      </div>
      {bases.isLoadingError && <LoadError query={bases} title={errorText(bases.error)} />}
      {(missing.data ?? []).length > 0 && (
        <Banner
          tone="warning"
          title={t('missing', {
            people: (missing.data ?? [])
              .map((m) => `${m.personName} (${t(`missingWhat.${m.missing}`)})`)
              .join(', '),
          })}
        />
      )}
      <form
        className="grid gap-3 sm:grid-cols-[1fr_1fr_1fr_auto]"
        aria-label={t('addBase')}
        onSubmit={async (e) => {
          e.preventDefault();
          setFailure(null);
          try {
            await save.mutateAsync({ personId, locationId, effectiveFrom: from });
            await utils.leave.settings.invalidate();
            toast({ tone: 'positive', title: t('saved') });
          } catch (error) {
            setFailure(errorText(error));
          }
        }}
      >
        <Field label={t('person')}>
          <Combobox
            aria-label={t('person')}
            value={personId || null}
            onValueChange={(v) => setPersonId(v ?? '')}
            options={(choices.data?.people ?? []).map((p) => ({ value: p.id, label: p.name }))}
          />
        </Field>
        <Field label={t('location')}>
          <Select
            aria-label={t('location')}
            value={locationId}
            onValueChange={setLocationId}
            options={(choices.data?.locations ?? []).map((l) => ({ value: l.id, label: l.name }))}
          />
        </Field>
        <Field label={t('from')}>
          <DatePicker value={from || null} today={today} onValueChange={(d) => setFrom(d ?? '')} />
        </Field>
        <Button
          type="submit"
          className="self-end"
          disabled={!personId || !locationId || !from}
          loading={save.isPending}
        >
          {t('addBase')}
        </Button>
      </form>
      {failure && <Banner tone="negative" title={failure} />}
      <ul className="flex flex-col divide-y divide-border">
        {(bases.data ?? []).map((base) => (
          <li key={base.id} className="py-2 text-callout">
            {t('baseLine', {
              name: base.personName,
              place: base.locationName,
              from: formatDay(base.effectiveFrom, locale, 'full'),
            })}
          </li>
        ))}
      </ul>
    </section>
  );
}
