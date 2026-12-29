'use client';

import {
  Badge,
  Button,
  Card,
  EmptyState,
  MonthPicker,
  Page,
  PageHeader,
  Skeleton,
} from '@solarhr/ui';
import { Plus } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { DeviceDialog } from './device-dialog';
import { formatDay, useAccess, useClock, useErrorText } from './hooks';
import { AttendanceSectionNav } from './section-nav';

/** The company's biometric devices, and the days that rest on their reads alone. */
export function DevicesPage() {
  const t = useTranslations('attendance.devices');
  const locale = useLocale();
  const errorText = useErrorText();
  const access = useAccess();
  const list = trpc.devices.list.useQuery(undefined, { retry: false });
  const [adding, setAdding] = useState(false);
  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          access.deviceManage ? (
            <Button
              variant="primary"
              leading={<Plus />}
              onClick={() => setAdding(true)}
              data-testid="add-device"
            >
              {t('add')}
            </Button>
          ) : undefined
        }
      />
      <AttendanceSectionNav />
      {list.isLoading && <Skeleton className="h-48" rounded="card" />}
      {list.isError && <LoadError query={list} title={errorText(list.error)} />}
      {list.data && list.data.length === 0 && (
        <EmptyState illustration="documents" title={t('emptyTitle')} description={t('emptyText')} />
      )}
      <ul className="flex flex-col gap-3" data-testid="devices">
        {(list.data ?? []).map((d) => (
          <Card key={d.id} as="li" padding="md" data-testid="device-row">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <div className="min-w-0 flex-1 basis-56">
                <p className="text-headline">{d.name}</p>
                <p className="text-callout text-text-2">
                  {d.location} ·{' '}
                  {d.lastImportOn
                    ? t('lastImport', { when: formatDay(d.lastImportOn, locale) })
                    : t('neverImported')}
                </p>
              </div>
              {d.waiting > 0 && <Badge tone="warning">{t('waiting', { count: d.waiting })}</Badge>}
              {!d.active && <Badge tone="neutral">{t('inactive')}</Badge>}
              <Button size="sm" asChild>
                <Link
                  href={`/staff/attendance/devices/${d.id}`}
                  aria-label={t('openNamed', { name: d.name })}
                >
                  {t('open')}
                </Link>
              </Button>
            </div>
          </Card>
        ))}
      </ul>
      {list.data && list.data.length > 0 && (
        <DeviceOnlyDays
          // Opens on the month the latest log reached, so it does not open on a month with none.
          latest={
            list.data
              .flatMap((d) => (d.lastReadOn ? [d.lastReadOn] : []))
              .sort()
              .at(-1) ?? null
          }
        />
      )}
      {adding && <DeviceDialog device={null} onClose={() => setAdding(false)} />}
    </Page>
  );
}

function DeviceOnlyDays({ latest }: { latest: string | null }) {
  const t = useTranslations('attendance.devices.onlyDays');
  const locale = useLocale();
  const errorText = useErrorText();
  const clock = useClock();
  const [picked, setPicked] = useState<string | null>(null);
  const month = picked ?? latest?.slice(0, 7) ?? clock.today?.slice(0, 7) ?? null;
  const range = month
    ? {
        from: `${month}-01`,
        to: new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0))
          .toISOString()
          .slice(0, 10),
      }
    : null;
  const days = trpc.devices.onlyDays.useQuery(range ?? { from: '', to: '' }, {
    retry: false,
    enabled: range !== null,
  });
  return (
    <Card padding="md" className="mt-6" data-testid="device-only-days">
      <h2 className="text-headline">{t('title')}</h2>
      <p className="mt-1 text-callout text-text-2">{t('text')}</p>
      <div className="mt-3 max-w-56">
        {month && (
          <MonthPicker
            aria-label={t('month')}
            value={month}
            onValueChange={setPicked}
            clearable={false}
            {...(clock.today ? { today: clock.today } : {})}
          />
        )}
      </div>
      {clock.failed && <LoadError query={clock} title={errorText(clock.error)} />}
      {days.isLoading && <Skeleton className="mt-3 h-24" rounded="card" />}
      {days.isError && <LoadError query={days} title={errorText(days.error)} />}
      {days.data && days.data.length === 0 && (
        <p className="mt-3 text-callout text-text-2">{t('empty')}</p>
      )}
      {days.data && days.data.length > 0 && (
        <div className="mt-3 overflow-x-auto">
          <table
            className="w-full min-w-[24rem] border-collapse text-callout"
            aria-label={t('title')}
          >
            <thead>
              <tr className="text-left text-caption text-text-2">
                <th scope="col" className="py-2 pr-3">
                  {t('date')}
                </th>
                <th scope="col" className="px-3 py-2">
                  {t('person')}
                </th>
                <th scope="col" className="px-3 py-2 text-right">
                  {t('reads')}
                </th>
              </tr>
            </thead>
            <tbody>
              {days.data.map((d) => (
                <tr key={`${d.date}|${d.personId}`} className="border-t border-border">
                  <td className="py-2 pr-3">{formatDay(d.date, locale)}</td>
                  <td className="px-3 py-2">
                    {d.name} <span className="text-text-2">{d.employeeCode}</span>
                  </td>
                  <td className="num px-3 py-2 text-right">{d.reads}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
