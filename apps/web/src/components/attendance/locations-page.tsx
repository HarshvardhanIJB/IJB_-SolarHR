'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  CardHeader,
  DatePicker,
  EmptyState,
  Field,
  Page,
  PageHeader,
  Select,
  Skeleton,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useClock, useErrorText, type SiteDay } from './hooks';
import { PlacesView } from './places-view';
import { AttendanceSectionNav } from './section-nav';

/**
 * A site's day: where each person the viewer may see punched and checked in, on one drawing and in
 * one list. Nothing is read until "Show" is pressed, because each view is logged.
 */
export function LocationsPage() {
  const t = useTranslations('attendance.places');
  const clock = useClock();
  const errorText = useErrorText();
  const sites = trpc.attendance.places.sites.useQuery(undefined, { retry: false });
  const pending = trpc.attendance.places.pending.useQuery(undefined, { retry: false });
  const view = trpc.attendance.places.site.useMutation();
  const [siteId, setSiteId] = useState('');
  const [picked, setPicked] = useState<string | null>(null);
  const [shown, setShown] = useState<SiteDay | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const date = picked ?? clock.today;

  const rows = (shown?.people ?? [])
    .flatMap((p) => p.events.map((event) => ({ event, name: p.person.name })))
    .sort((a, b) => a.event.at.localeCompare(b.event.at));

  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        tabs={<AttendanceSectionNav inHeader />}
      />
      {sites.isError && <LoadError query={sites} title={errorText(sites.error)} />}
      <form
        className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-end"
        onSubmit={async (event) => {
          event.preventDefault();
          if (!siteId || !date) return;
          setFailure(null);
          try {
            setShown(await view.mutateAsync({ siteId, date }));
          } catch (error) {
            setShown(null);
            setFailure(errorText(error));
          }
        }}
      >
        <Field label={t('site')} className="min-w-0 sm:w-72">
          <Select
            aria-label={t('site')}
            value={siteId}
            onValueChange={(value) => {
              setSiteId(value);
              setShown(null);
            }}
            options={(sites.data ?? []).map((s) => ({ value: s.id, label: s.name }))}
          />
        </Field>
        <Field label={t('date')} className="sm:w-56">
          <DatePicker
            aria-label={t('date')}
            value={date}
            clearable={false}
            {...(clock.today ? { today: clock.today, max: clock.today } : {})}
            onValueChange={(value) => {
              if (!value) return;
              setPicked(value);
              setShown(null);
            }}
          />
        </Field>
        <Button type="submit" variant="primary" loading={view.isPending} disabled={!siteId}>
          {t('show')}
        </Button>
      </form>
      {failure && <Banner tone="negative" title={failure} />}
      {view.isPending && <Skeleton className="h-80 w-full" />}
      {shown &&
        (rows.length === 0 ? (
          <EmptyState illustration="people" title={t('empty')} />
        ) : (
          <Card padding="lg">
            <CardHeader title={shown.site.name} />
            <div className="mt-4">
              <PlacesView rows={rows} timeZone={clock.timeZone} />
            </div>
          </Card>
        ))}

      <section aria-labelledby="pending-h" className="mt-10">
        <h2 id="pending-h" className="mb-1 text-title-2">
          {t('pendingTitle')}
        </h2>
        <p className="mb-3 text-callout text-text-2">{t('pendingText')}</p>
        {pending.isLoading && <Skeleton className="h-24 w-full" />}
        {pending.isError && <LoadError query={pending} title={errorText(pending.error)} />}
        {pending.data && pending.data.people.length === 0 && (
          <p className="text-callout text-text-2">
            {t(pending.data.retentionDays === null ? 'pendingUnset' : 'pendingNone')}
          </p>
        )}
        {!!pending.data?.people.length && (
          <ul className="flex flex-col divide-y divide-border" data-testid="notice-pending">
            {pending.data.people.map((person) => (
              <li
                key={person.personId}
                className="flex flex-wrap items-center justify-between gap-2 py-2 text-callout"
              >
                <span>{person.name}</span>
                <Badge tone={person.mode === 'refuse' ? 'warning' : 'neutral'}>
                  {t(person.mode === 'refuse' ? 'pendingRefuse' : 'pendingFlag')}
                </Badge>
              </li>
            ))}
          </ul>
        )}
      </section>
    </Page>
  );
}
