'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  EmptyState,
  Field,
  Input,
  MonthPicker,
  Page,
  PageHeader,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  toast,
} from '@solarhr/ui';
import { Plus } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { DecisionButtons, useDecidable } from './decision';
import { DeviceDialog } from './device-dialog';
import { Report } from './device-page';
import { formatDay, useAccess, useClock, useErrorText, type DeviceSettings } from './hooks';
import { AttendanceSectionNav } from './section-nav';
import { WorseDays } from './worse-days';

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
        tabs={<AttendanceSectionNav inHeader />}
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
      {access.deviceImport && <Confirmations />}
      {list.isLoading && <Skeleton className="h-48" rounded="card" />}
      {list.isError && <LoadError query={list} title={errorText(list.error)} />}
      {list.data && list.data.length === 0 && (
        <EmptyState illustration="documents" title={t('emptyTitle')} description={t('emptyText')} />
      )}
      {list.data && list.data.length > 0 && (
        <Table label={t('title')} pinFirstColumn data-testid="devices">
          <TableHead>
            <TableRow>
              <TableHeaderCell>{t('device')}</TableHeaderCell>
              <TableHeaderCell>{t('form.site')}</TableHeaderCell>
              <TableHeaderCell>{t('lastImportHead')}</TableHeaderCell>
              <TableHeaderCell>{t('state')}</TableHeaderCell>
              <TableHeaderCell>
                <span className="sr-only">{t('open')}</span>
              </TableHeaderCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {list.data.map((d) => (
              <TableRow key={d.id} data-testid="device-row">
                <TableCell header>{d.name}</TableCell>
                <TableCell className="text-text-2">{d.location}</TableCell>
                <TableCell className="text-text-2">
                  {d.lastImportOn ? formatDay(d.lastImportOn, locale) : t('neverImported')}
                </TableCell>
                <TableCell>
                  <span className="flex flex-wrap items-center gap-2">
                    {d.waiting > 0 && (
                      <Badge tone="warning">{t('waiting', { count: d.waiting })}</Badge>
                    )}
                    {!d.active && <Badge tone="neutral">{t('inactive')}</Badge>}
                  </span>
                </TableCell>
                <TableCell align="right">
                  <Button size="sm" asChild>
                    <Link
                      href={`/staff/attendance/devices/${d.id}`}
                      aria-label={t('openNamed', { name: d.name })}
                    >
                      {t('open')}
                    </Link>
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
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
      {access.deviceRead && <WorseDays className="mt-6" />}
      {access.deviceManage && <AgeSetting />}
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
        <Table label={t('title')} bordered={false} className="mt-3">
          <TableHead>
            <TableRow>
              <TableHeaderCell>{t('date')}</TableHeaderCell>
              <TableHeaderCell>{t('person')}</TableHeaderCell>
              <TableHeaderCell align="right">{t('reads')}</TableHeaderCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {days.data.map((d) => (
              <TableRow key={`${d.date}|${d.personId}`}>
                <TableCell header>{formatDay(d.date, locale)}</TableCell>
                <TableCell>
                  {d.name} <span className="text-text-2">{d.employeeCode}</span>
                </TableCell>
                <TableCell align="right">{d.reads}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </Card>
  );
}

/** Device reads waiting for a second person, with what they would do, and the decision. */
function Confirmations() {
  const t = useTranslations('attendance.devices.confirm');
  const locale = useLocale();
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const pending = trpc.devices.pending.useQuery(undefined, { retry: false });
  const decidable = useDecidable('attendance.device_import');
  const look = trpc.devices.confirmation.useMutation({
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const [decided, setDecided] = useState<{ deviceId: string; confirmationId: string } | null>(null);
  if (pending.isLoading) return <Skeleton className="mb-6 h-24" rounded="card" />;
  if (pending.isLoadingError) return <LoadError query={pending} title={errorText(pending.error)} />;
  const rows = pending.data ?? [];
  // What the last decision did stays on screen after its row has gone.
  const outcome = decided && <Outcome {...decided} />;
  // Nothing waiting: no card.
  if (rows.length === 0) return outcome;
  return (
    <Card padding="md" className="mb-6" data-testid="confirmations">
      <h2 className="text-headline">{t('title')}</h2>
      <p className="mt-1 text-callout text-text-2">{t('text')}</p>
      {outcome}
      {pending.isError && <LoadError query={pending} title={errorText(pending.error)} />}
      <ul className="mt-3 flex flex-col gap-4">
        {rows.map((x) => {
          const what = t(x.about ? 'rowOf' : 'row', {
            device: x.device,
            by: x.by ?? '',
            date: formatDay(x.on, locale),
            about: x.about ?? '',
          });
          const which = { deviceId: x.deviceId, confirmationId: x.confirmationId };
          const looking = look.variables?.confirmationId === x.confirmationId;
          return (
            <li
              key={x.confirmationId}
              className="flex flex-col gap-3"
              data-testid="confirmation-row"
            >
              <div className="flex flex-wrap items-center gap-3">
                <span className="min-w-0 flex-1 basis-56">{what}</span>
                <Button
                  size="sm"
                  loading={look.isPending && looking}
                  onClick={() => look.mutate(which)}
                  data-testid="see-confirmation"
                >
                  {t('see')}
                </Button>
                {!decidable.has(x.requestId) && <Badge tone="neutral">{t('another')}</Badge>}
                {/* Decided only with what would go in on screen. */}
                {decidable.has(x.requestId) && look.data && looking && (
                  <DecisionButtons
                    requestId={x.requestId}
                    subject={what}
                    onDone={() => {
                      look.reset();
                      setDecided(which);
                      void utils.devices.invalidate();
                    }}
                    onRefused={() => look.mutate(which)}
                  />
                )}
              </div>
              {x.unassigned && (
                <div data-testid="unassigned-confirmation">
                  <Banner
                    tone="negative"
                    title={t(x.noHrAdministrator ? 'noHrAdministrator' : 'nobody')}
                  >
                    <p>{t('wayOut')}</p>
                  </Banner>
                </div>
              )}
              {look.data && looking && (
                <div className="flex flex-col gap-4">
                  <Report report={look.data} />
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

/** What a confirmation took and what it left; nothing when it was rejected or sent back. */
function Outcome({ deviceId, confirmationId }: { deviceId: string; confirmationId: string }) {
  const t = useTranslations('attendance.devices.confirm');
  const errorText = useErrorText();
  const done = trpc.devices.confirmed.useQuery({ deviceId, confirmationId }, { retry: false });
  if (done.isLoadingError) return <LoadError query={done} title={errorText(done.error)} />;
  if (!done.data) return null;
  const failed = done.data.skipped + done.data.unraised;
  return (
    <div className="my-3" data-testid="confirmation-outcome">
      {done.isError && <LoadError query={done} title={errorText(done.error)} />}
      <Banner
        tone={done.data.waiting + failed > 0 ? 'warning' : 'positive'}
        title={t('outcome', {
          imported: done.data.imported,
          waiting: done.data.waiting,
          failed,
        })}
      />
    </div>
  );
}

/** Whether reads added to a punched day need a second person. Changing it takes two people. */
function PunchedDaysRule({ on, proposed }: { on: boolean; proposed: DeviceSettings['proposed'] }) {
  const t = useTranslations('attendance.devices.rule');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const ask = trpc.devices.requestRule.useMutation({
    onSuccess: () => {
      toast({ title: t('asked'), tone: 'positive' });
      void utils.devices.invalidate();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const withdraw = trpc.approvals.request.withdraw.useMutation({
    onSuccess: () => {
      toast({ title: t('withdrawn'), tone: 'positive' });
      void utils.devices.invalidate();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  return (
    <Card padding="md" className="mt-6" data-testid="punched-days-rule">
      <h2 className="text-headline">{t('title')}</h2>
      <p className="mt-1 text-callout text-text-2">{t('text')}</p>
      <p className="mt-3">{t(on ? 'on' : 'off')}</p>
      {proposed ? (
        <div className="mt-2 flex flex-col items-start gap-2" data-testid="rule-proposed">
          <p className="text-callout text-text-2">
            {t(
              proposed.sentBack
                ? 'sentBack'
                : proposed.confirmPunchedDays
                  ? 'waitingOn'
                  : 'waitingOff',
              { by: proposed.by ?? '' },
            )}
          </p>
          {proposed.unassigned && (
            <Banner tone="negative" title={t(proposed.noHrAdministrator ? 'noRole' : 'nobody')}>
              <p>{t('wayOut')}</p>
            </Banner>
          )}
          {proposed.mine && (
            <Button
              size="sm"
              loading={withdraw.isPending}
              onClick={() => withdraw.mutate({ id: proposed.requestId })}
              data-testid="withdraw-rule-change"
            >
              {t('withdraw')}
            </Button>
          )}
        </div>
      ) : (
        <Button
          size="sm"
          className="mt-3"
          loading={ask.isPending}
          onClick={() => ask.mutate({ confirmPunchedDays: !on })}
          data-testid="ask-rule-change"
        >
          {t(on ? 'askOff' : 'askOn')}
        </Button>
      )}
    </Card>
  );
}

/** How old a read may be before a second person confirms it. */
function AgeSetting() {
  const errorText = useErrorText();
  const settings = trpc.devices.settings.useQuery(undefined, { retry: false });
  if (settings.isLoadingError)
    return <LoadError query={settings} title={errorText(settings.error)} />;
  if (!settings.data) return <Skeleton className="mt-6 h-32" rounded="card" />;
  return (
    <>
      {settings.isError && <LoadError query={settings} title={errorText(settings.error)} />}
      <AgeForm days={settings.data.confirmOlderThanDays} />
      <PunchedDaysRule on={settings.data.confirmPunchedDays} proposed={settings.data.proposed} />
    </>
  );
}

function AgeForm({ days }: { days: number }) {
  const t = useTranslations('attendance.devices.age');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const [typed, setTyped] = useState(String(days));
  const save = trpc.devices.saveSettings.useMutation({
    onSuccess: () => {
      toast({ title: t('saved'), tone: 'positive' });
      void utils.devices.invalidate();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const value = Number(typed);
  return (
    <Card padding="md" className="mt-6" data-testid="age-setting">
      <h2 className="text-headline">{t('title')}</h2>
      <p className="mt-1 text-callout text-text-2">{t('text')}</p>
      <div className="mt-3 flex items-end gap-3">
        <Field label={t('label')}>
          <Input
            type="number"
            min={1}
            max={3650}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            className="w-28"
          />
        </Field>
        <Button
          loading={save.isPending}
          disabled={!/^\d+$/.test(typed) || value < 1 || value > 3650}
          onClick={() => save.mutate({ confirmOlderThanDays: value })}
        >
          {t('save')}
        </Button>
      </div>
    </Card>
  );
}
