'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  ConfirmDialog,
  Page,
  PageHeader,
  SectionHeader,
  Skeleton,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  toast,
} from '@solarhr/ui';
import { TRPCClientError } from '@trpc/client';
import { useFormatter, useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { CompanySectionNav, NoAccess, forbidden } from '../company/shared';
import { useCan, type RouterOutputs } from '../org/hooks';

type Overview = RouterOutputs['calendarSync']['overview'];

function useErrorText() {
  const t = useTranslations('calendarSync.errors');
  return (error: unknown) => {
    const code = error instanceof TRPCClientError ? String(error.message) : '';
    const key = code.replace(/^errors\.calendar\./, '');
    return key !== code && t.has(key as never) ? t(key as never) : t('generic');
  };
}

/** Settings › Company › Staff calendars. Counts and switches only: never anybody's entries. */
export function StaffCalendarsPage() {
  const t = useTranslations('calendarSync');
  const overview = trpc.calendarSync.overview.useQuery(undefined, {
    retry: false,
    // A check is made by the worker within a minute or two.
    refetchInterval: (query) => (query.state.data?.check.waiting ? 10_000 : false),
  });

  if (forbidden(overview.error)) {
    return (
      <Page>
        <CompanySectionNav />
        <NoAccess />
      </Page>
    );
  }
  const data = overview.data;
  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        tabs={<CompanySectionNav inHeader />}
      />
      {overview.isError && (
        <LoadError query={{ refetch: overview.refetch }} title={t('loadFailed')} />
      )}
      {overview.isLoading && <Skeleton className="h-40" />}
      {data && (
        <div className="flex flex-col gap-8">
          <Company data={data} />
          <Connection data={data} />
          <Entries data={data} />
          {(data.people.length > 0 || data.failed.length > 0) && <People data={data} />}
        </div>
      )}
    </Page>
  );
}

function useSaved() {
  const utils = trpc.useUtils();
  const errorText = useErrorText();
  return (message: string) => ({
    onSuccess: () => {
      toast({ title: message, tone: 'positive' });
      void utils.calendarSync.invalidate();
    },
    onError: (e: unknown) => toast({ title: errorText(e), tone: 'negative' }),
  });
}

function Company({ data }: { data: Overview }) {
  const t = useTranslations('calendarSync.company');
  const common = useTranslations('company.common');
  const saved = useSaved();
  const save = trpc.calendarSync.save.useMutation(saved(t('saved')));
  const [asking, setAsking] = useState(false);
  const mayChange = useCan().can('core.org.manage');
  const change = (values: { enabled: boolean; holidays: boolean }) =>
    save.mutate(values, { onSettled: () => setAsking(false) });
  return (
    <section aria-labelledby="calendars-company-heading">
      <SectionHeader
        title={<span id="calendars-company-heading">{t('title')}</span>}
        description={t('body')}
      />
      <Card className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-body" data-testid="calendars-company-state">
            {data.enabled ? t('on') : t('off')}
          </p>
          {mayChange && (
            <Button
              variant={data.enabled ? 'destructive-quiet' : 'primary'}
              onClick={() => setAsking(true)}
            >
              {data.enabled ? t('turnOff') : t('turnOn')}
            </Button>
          )}
        </div>
        {!mayChange && <p className="text-callout text-text-2">{t('adminOnly')}</p>}
        <Switch
          label={t('holidays')}
          description={t('holidaysHint')}
          checked={data.holidays}
          disabled={!mayChange || save.isPending}
          onCheckedChange={(holidays) => change({ enabled: data.enabled, holidays })}
        />
      </Card>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={data.enabled ? t('offTitle') : t('onTitle')}
        description={data.enabled ? t('offBody') : t('onBody')}
        confirmLabel={data.enabled ? t('turnOff') : t('turnOn')}
        cancelLabel={common('cancel')}
        destructive={data.enabled}
        confirmLoading={save.isPending}
        onConfirm={() => change({ enabled: !data.enabled, holidays: data.holidays })}
      />
    </section>
  );
}

function Connection({ data }: { data: Overview }) {
  const t = useTranslations('calendarSync');
  const format = useFormatter();
  const saved = useSaved();
  const check = trpc.calendarSync.check.useMutation(saved(t('connection.checking')));
  const date = data.check.at
    ? format.dateTime(new Date(data.check.at), { dateStyle: 'medium', timeStyle: 'short' })
    : null;
  return (
    <section aria-labelledby="calendars-connection-heading">
      <SectionHeader
        title={<span id="calendars-connection-heading">{t('connection.title')}</span>}
        description={t(`setupBody.${data.setup}`)}
        action={
          <Badge
            tone={
              data.paused
                ? 'negative'
                : data.setup === 'ready'
                  ? 'positive'
                  : data.setup === 'not_set_up'
                    ? 'warning'
                    : 'neutral'
            }
          >
            {data.paused ? t('connection.paused') : t(`setup.${data.setup}`)}
          </Badge>
        }
      />
      {data.paused && (
        <Banner tone="negative" title={t('connection.paused')} className="mb-3">
          {t('connection.pausedBody', { reason: data.paused.reason })}
        </Banner>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-callout text-text-2" data-testid="calendars-check">
          {data.check.waiting
            ? t('connection.checking')
            : !date
              ? t('connection.never')
              : data.check.error
                ? t('connection.failed', { date, reason: data.check.error })
                : t('connection.passed', { date })}{' '}
          {t('connection.checkHint')}
        </p>
        <Button
          variant="secondary"
          disabled={data.setup === 'not_set_up' || data.check.waiting}
          loading={check.isPending}
          onClick={() => check.mutate()}
        >
          {t('connection.check')}
        </Button>
      </div>
    </section>
  );
}

function Entries({ data }: { data: Overview }) {
  const t = useTranslations('calendarSync.entries');
  const groups = [
    { key: 'waiting' as const, rows: data.waiting },
    { key: 'failed' as const, rows: data.failed },
  ].filter((group) => group.rows.length > 0);
  return (
    <section aria-labelledby="calendars-entries-heading">
      <SectionHeader
        title={<span id="calendars-entries-heading">{t('title')}</span>}
        description={t('written', { count: data.written })}
      />
      {groups.length === 0 && <p className="text-callout text-text-2">{t('none')}</p>}
      {groups.map((group) => (
        <div key={group.key} className="mb-4">
          <h3 className="mb-2 text-callout font-medium">{t(group.key)}</h3>
          <Table label={t(group.key)}>
            <TableHead>
              <TableRow>
                <TableHeaderCell>{t('reason')}</TableHeaderCell>
                <TableHeaderCell align="right">{t('count')}</TableHeaderCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {group.rows.map((row) => (
                <TableRow key={row.reason}>
                  <TableCell header className="whitespace-normal">
                    {row.reason}
                  </TableCell>
                  <TableCell align="right">{row.count}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ))}
    </section>
  );
}

function People({ data }: { data: Overview }) {
  const t = useTranslations('calendarSync.people');
  const saved = useSaved();
  const retry = trpc.calendarSync.retry.useMutation(saved(t('retried')));
  return (
    <section aria-labelledby="calendars-people-heading">
      <SectionHeader
        title={<span id="calendars-people-heading">{t('title')}</span>}
        description={t('retryHint')}
        action={
          <Button variant="secondary" loading={retry.isPending} onClick={() => retry.mutate()}>
            {t('retry')}
          </Button>
        }
      />
      {data.people.length > 0 && (
        <Table label={t('title')}>
          <TableHead>
            <TableRow>
              <TableHeaderCell>{t('name')}</TableHeaderCell>
              <TableHeaderCell>{t('problem')}</TableHeaderCell>
              <TableHeaderCell>{t('detail')}</TableHeaderCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {data.people.map((person) => (
              <TableRow key={person.userId}>
                <TableCell header>{person.name}</TableCell>
                <TableCell className="whitespace-normal">{t(person.problem)}</TableCell>
                <TableCell className="min-w-[200px] whitespace-normal">{person.detail}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </section>
  );
}
