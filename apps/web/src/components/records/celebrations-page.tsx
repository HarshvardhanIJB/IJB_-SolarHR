'use client';

import {
  Avatar,
  Card,
  CardHeader,
  Page,
  PageHeader,
  PageSkeleton,
  Switch,
  toast,
} from '@solarhr/ui';
import type { ReactNode } from 'react';
import { trpc } from '../../trpc/client';
import { day, useErrorText, useFail, useNs } from './shared';
import { LoadError } from '../load-error';

/** Day and month only: a birthday carries no year here or anywhere. */
const dayMonth = (month: number, date: number) =>
  new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(
    new Date(Date.UTC(2000, month - 1, date)),
  );

function People({
  title,
  empty,
  rows,
}: {
  title: string;
  empty: string;
  rows: { personId: string; name: string; department: string; line: ReactNode }[];
}) {
  return (
    <Card>
      <CardHeader title={title} />
      {rows.length === 0 ? (
        <p className="text-callout text-text-2">{empty}</p>
      ) : (
        <ul className="flex flex-col gap-4">
          {rows.map((row) => (
            <li key={row.personId} className="flex items-center gap-3" data-testid="celebration">
              <Avatar name={row.name} size="sm" />
              <div className="min-w-0">
                <p className="truncate text-body">{row.name}</p>
                <p className="text-callout text-text-2">
                  {row.department} · {row.line}
                </p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export function CelebrationsPage() {
  const t = useNs('records.celebrations');
  const errorText = useErrorText();
  const fail = useFail();
  const utils = trpc.useUtils();
  const query = trpc.records.celebrations.list.useQuery(undefined, { retry: false });
  const preference = trpc.records.celebrations.preference.useQuery(undefined, { retry: false });
  const set = trpc.records.celebrations.setPreference.useMutation();
  if (query.isLoadingError)
    return (
      <Page>
        <LoadError query={query} title={errorText(query.error)} />
      </Page>
    );
  if (!query.data) return <PageSkeleton kind="dashboard" label={t('title')} />;
  const when = (inDays: number) => (inDays === 0 ? t('today') : t('inDays', { days: inDays }));
  const hide = preference.data?.hideBirthday;

  return (
    <Page>
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      {/* A refresh that failed leaves the lists on screen with the error above them. */}
      {query.isError && (
        <div className="mb-4">
          <LoadError query={query} title={errorText(query.error)} />
        </div>
      )}
      <div className="grid gap-4 lg:grid-cols-3">
        <People
          title={t('birthdays')}
          empty={t('none')}
          rows={query.data.birthdays.map((p) => ({
            ...p,
            line: `${dayMonth(p.month, p.day)} · ${when(p.inDays)}`,
          }))}
        />
        <People
          title={t('anniversaries')}
          empty={t('none')}
          rows={query.data.anniversaries.map((p) => ({
            ...p,
            line: `${t('years', { years: p.years })} · ${when(p.inDays)}`,
          }))}
        />
        <People
          title={t('joiners')}
          empty={t('none')}
          rows={query.data.joiners.map((p) => ({
            ...p,
            line: t('joined', { date: day(p.joinedOn) }),
          }))}
        />
      </div>
      {hide !== null && hide !== undefined && (
        <Card className="mt-6">
          <Switch
            label={t('hide')}
            description={t('hideHint')}
            checked={hide}
            onCheckedChange={(v) =>
              set.mutate(
                { hideBirthday: v },
                {
                  onSuccess: () => {
                    toast({ title: t('saved'), tone: 'positive' });
                    void utils.records.invalidate();
                    void utils.home.invalidate();
                  },
                  onError: fail,
                },
              )
            }
          />
        </Card>
      )}
    </Page>
  );
}
