'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  Checkbox,
  Combobox,
  DatePicker,
  Dialog,
  DialogContent,
  Field,
  Input,
  Page,
  PageHeader,
  Skeleton,
  StatTile,
  toast,
} from '@solarhr/ui';
import { useLocale, useTranslations } from 'next-intl';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { DeviceDialog } from './device-dialog';
import {
  formatDay,
  useClock,
  useErrorText,
  type DeviceReport,
  type DeviceRow,
  type DeviceUsers,
} from './hooks';
import { AttendanceSectionNav } from './section-nav';

/** One device: bring its log in (dry run first), say who its user ids are, and what came in before. */
export function DevicePage() {
  const t = useTranslations('attendance.devices');
  const errorText = useErrorText();
  const params = useParams<{ id: string }>();
  const deviceId = params.id;
  const device = trpc.devices.get.useQuery({ deviceId }, { retry: false });
  const [editing, setEditing] = useState(false);
  const d = device.data;
  return (
    <Page>
      <PageHeader
        back={{ href: '/staff/attendance/devices', label: t('back') }}
        title={d?.name ?? t('title')}
        subtitle={d?.location}
        actions={
          d?.canManage ? (
            <Button onClick={() => setEditing(true)} data-testid="edit-device">
              {t('edit')}
            </Button>
          ) : undefined
        }
      />
      <AttendanceSectionNav />
      {device.isLoading && <Skeleton className="h-64" rounded="card" />}
      {device.isError && <LoadError query={device} title={errorText(device.error)} />}
      {d && (
        <div className="flex flex-col gap-6">
          {!d.active && <Banner tone="info" title={t('inactive')} />}
          {d.canImport && d.active && <ImportCard device={d} />}
          <Rejected device={d} />
          <People device={d} />
          <History deviceId={d.id} />
        </div>
      )}
      {editing && d && <DeviceDialog device={d} onClose={() => setEditing(false)} />}
    </Page>
  );
}

const TILES = [
  'rows',
  'toImport',
  'already',
  'repeats',
  'unknownReads',
  'closedReads',
  'noEmployment',
  'outsideAccess',
  'future',
  'unreadable',
] as const;

type LogFile = { name: string; base64: string };

/** The file's own bytes, as base64 (in parts, so a long log does not overflow the call stack). */
async function readLog(file: File): Promise<LogFile> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 32_768)
    binary += String.fromCharCode(...bytes.subarray(i, i + 32_768));
  return { name: file.name, base64: btoa(binary) };
}

interface Shown {
  of: 'file' | 'waiting';
  data: DeviceReport;
  /** Set once the import has run: what it did stays on screen. */
  done?: { skipped: number; unraised: number };
  /** Held reads that nobody can confirm as things stand. */
  stuck?: { reads: number; noHrAdministrator: boolean } | null;
  /** The plan moved after the dry run, so this is the new one and nothing was imported. */
  moved?: boolean;
}

function ImportCard({ device }: { device: DeviceRow }) {
  const t = useTranslations('attendance.devices.import');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const [file, setFile] = useState<LogFile | null>(null);
  const [hold, setHold] = useState(false);
  const [report, setReport] = useState<Shown | null>(null);
  const failed = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });
  const preview = trpc.devices.preview.useMutation({ onError: failed });
  const run = trpc.devices.run.useMutation();
  const request = (of: 'file' | 'waiting', held: boolean) => ({
    deviceId: device.id,
    ...(of === 'file' && file ? { file } : {}),
    holdOpenDays: held,
  });
  const dryRun = (of: 'file' | 'waiting', held = hold, moved = false) => {
    setReport(null);
    preview.mutate(request(of, held), {
      onSuccess: (data) => setReport({ of, data, ...(moved ? { moved } : {}) }),
    });
  };
  const commit = (shown: Shown) => {
    run.mutate(
      { ...request(shown.of, hold), expect: shown.data.fingerprint },
      {
        onSuccess: (done) => {
          toast({ title: t('done', { count: done.toImport }), tone: 'positive' });
          setReport({
            of: shown.of,
            data: done,
            done: done.recompute,
            stuck: done.confirmation?.stuck ?? null,
          });
          void utils.devices.invalidate();
        },
        onError: (error) => {
          failed(error);
          // What would happen now is shown before anything is confirmed again.
          if (error.message === 'errors.attendance.devicePlanChanged') dryRun(shown.of, hold, true);
        },
      },
    );
  };
  const r = report?.data;
  const waits = r
    ? r.unknown.reduce((n, x) => n + x.reads, 0) +
      r.closed.reads +
      r.noEmployment +
      r.outsideAccess +
      r.held +
      r.toConfirm
    : 0;
  return (
    <Card padding="md" data-testid="device-import">
      <h2 className="text-headline">{t('title')}</h2>
      <p className="mt-1 text-callout text-text-2">{t('text')}</p>
      <div className="mt-3 flex flex-wrap items-end gap-3">
        <Field label={t('file')}>
          <input
            type="file"
            accept=".dat,.txt,.csv,text/plain,text/csv"
            aria-label={t('file')}
            className="text-callout"
            data-testid="device-file"
            onChange={async (e) => {
              const chosen = e.target.files?.[0];
              setReport(null);
              setFile(chosen ? await readLog(chosen) : null);
            }}
          />
        </Field>
        <Button
          variant="primary"
          disabled={!file}
          loading={preview.isPending && !!preview.variables?.file}
          onClick={() => dryRun('file')}
          data-testid="dry-run"
        >
          {t('dryRun')}
        </Button>
        {device.waiting > 0 && (
          <Button
            loading={preview.isPending && !preview.variables?.file}
            onClick={() => dryRun('waiting')}
            data-testid="check-waiting"
          >
            {t('rerun')}
          </Button>
        )}
      </div>
      {report && r && (
        <div className="mt-4 flex flex-col gap-4" data-testid="dry-run-result">
          <h3 className="text-headline">{t(report.done ? 'imported' : 'result')}</h3>
          {report.moved && (
            <div data-testid="plan-moved">
              <Banner tone="warning" title={t('moved')} />
            </div>
          )}
          {report.done && (
            <div data-testid="import-outcome">
              {r.toConfirm > 0 && (
                <div className="mb-2" data-testid="sent-for-confirmation">
                  <Banner tone="info" title={t('sent', { count: r.toConfirm })}>
                    <p>{t('whoConfirms')}</p>
                  </Banner>
                </div>
              )}
              {report.stuck && (
                <div className="mb-2" data-testid="nobody-can-confirm">
                  <Banner
                    tone="negative"
                    title={
                      report.stuck.noHrAdministrator
                        ? t('noHrAdministrator')
                        : t('nobodyCanConfirm', { count: report.stuck.reads })
                    }
                  >
                    <p>{t('wayOut')}</p>
                  </Banner>
                </div>
              )}
              <Banner tone="positive" title={t('done', { count: r.toImport })}>
                {report.done.skipped > 0 && <p>{t('skipped', { count: report.done.skipped })}</p>}
                {report.done.unraised > 0 && (
                  <p>{t('unraised', { count: report.done.unraised })}</p>
                )}
              </Banner>
            </div>
          )}
          <Report report={r} />
          {!report.done && (
            <>
              {(r.problems.length > 0 || r.held > 0) && (
                <Checkbox
                  checked={hold}
                  onCheckedChange={(v) => {
                    setHold(v === true);
                    dryRun(report.of, v === true);
                  }}
                  label={t('hold')}
                />
              )}
              {r.toImport === 0 && waits === 0 && (
                <p className="text-callout text-text-2">{t('nothing')}</p>
              )}
              <div>
                <Button
                  variant="primary"
                  // A file's reads that must wait are kept by an import, so they can be run later.
                  disabled={r.toImport === 0 && (report.of === 'waiting' || waits === 0)}
                  loading={run.isPending}
                  onClick={() => commit(report)}
                  data-testid="import-commit"
                >
                  {r.toConfirm === 0
                    ? t('commit', { count: r.toImport })
                    : r.toImport === 0
                      ? t('send', { count: r.toConfirm })
                      : t('commitAndSend', { count: r.toImport, confirm: r.toConfirm })}
                </Button>
              </div>
            </>
          )}
        </div>
      )}
    </Card>
  );
}

/** What a dry run would do, or an import did. */
export function Report({ report: r }: { report: DeviceReport }) {
  const t = useTranslations('attendance.devices.import');
  const status = useTranslations('attendance.day.status');
  const locale = useLocale();
  const count: Record<(typeof TILES)[number], number> = {
    rows: r.rows,
    toImport: r.toImport,
    already: r.already,
    repeats: r.repeats,
    unknownReads: r.unknown.reduce((n, x) => n + x.reads, 0),
    closedReads: r.closed.reads,
    noEmployment: r.noEmployment,
    outsideAccess: r.outsideAccess,
    future: r.future,
    unreadable: r.unreadableCount,
  };
  return (
    <>
      {r.from && r.to && (
        <p className="text-callout" data-testid="report-dates">
          {t('dates', {
            from: formatDay(r.from, locale),
            to: formatDay(r.to, locale),
            zone: r.timeZone,
          })}
        </p>
      )}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        {TILES.map((key) => (
          <div key={key} data-testid={`count-${key}`}>
            <StatTile label={t(key)} value={count[key]} />
          </div>
        ))}
      </div>
      <p className="text-callout" data-testid="days-changing">
        {t('daysChanging', { count: r.daysChanging })} {t('daysNew', { count: r.daysNew })}
      </p>
      {r.guessed > 0 && <Banner tone="warning" title={t('guessed', { count: r.guessed })} />}
      {r.nearPunch > 0 && <Banner tone="info" title={t('nearPunch', { count: r.nearPunch })} />}
      {r.dropped.length > 0 && (
        <div data-testid="dropped-reads">
          <Banner tone="info" title={t('droppedTitle')}>
            <ul className="list-disc pl-5">
              {r.dropped.slice(0, 20).map((x, i) => (
                <li key={`${x.date}|${x.time}|${i}`}>
                  {t(`droppedRead.${x.why}`, {
                    name: x.name,
                    date: formatDay(x.date, locale),
                    time: x.time,
                  })}
                </li>
              ))}
            </ul>
            {r.dropped.length > 20 && <p>{t('moreReads', { count: r.dropped.length - 20 })}</p>}
          </Banner>
        </div>
      )}
      {r.rejected.length > 0 && (
        <div data-testid="rejected-in-report">
          <Banner tone="warning" title={t('rejectedTitle')}>
            <ul className="list-disc pl-5">
              {r.rejected.map((x) => (
                <li key={`${x.by}|${x.on}`}>
                  {t('rejectedBy', { count: x.reads, by: x.by, date: formatDay(x.on, locale) })}
                </li>
              ))}
            </ul>
          </Banner>
        </div>
      )}
      {r.pending > 0 && <Banner tone="info" title={t('pending', { count: r.pending })} />}
      {r.statusChanges > 0 && (
        <div data-testid="needs-confirmation">
          <Banner tone="warning" title={t('statusChanges', { count: r.statusChanges })} />
        </div>
      )}
      {r.ownReads > 0 && <Banner tone="info" title={t('ownReads', { count: r.ownReads })} />}
      {r.oldReads > 0 && (
        <Banner tone="info" title={t('oldReads', { count: r.oldReads, days: r.olderThanDays })} />
      )}
      {r.worse.length > 0 && (
        <div data-testid="worse-days">
          <Banner tone="negative" title={t('worseTitle', { count: r.worse.length })}>
            <ul className="list-disc pl-5">
              {r.worse.slice(0, 20).map((x) => (
                <li key={`${x.date}|${x.employeeCode}|${x.name}`}>
                  {t('worseDay', {
                    name: x.name,
                    date: formatDay(x.date, locale),
                    before: status(x.before as 'present'),
                    after: status(x.after as 'present'),
                  })}
                </li>
              ))}
            </ul>
            {r.worse.length > 20 && <p>{t('more', { count: r.worse.length - 20 })}</p>}
          </Banner>
        </div>
      )}
      {r.held > 0 && <Banner tone="info" title={t('held', { count: r.held })} />}
      {r.later > 0 && <Banner tone="info" title={t('later', { count: r.later })} />}
      {r.otherColumns > 0 && (
        <Banner tone="warning" title={t('otherColumns', { count: r.otherColumns })} />
      )}
      {r.problems.length > 0 && (
        <div data-testid="day-problems">
          <Banner tone="warning" title={t('problemsTitle', { count: r.problems.length })}>
            <ul className="list-disc pl-5">
              {r.problems.slice(0, 20).map((x) => (
                <li key={`${x.date}|${x.employeeCode}|${x.name}`}>
                  {t(`dayProblem.${x.kind}`, { name: x.name, date: formatDay(x.date, locale) })}
                </li>
              ))}
            </ul>
            {r.problems.length > 20 && <p>{t('more', { count: r.problems.length - 20 })}</p>}
          </Banner>
        </div>
      )}
      {r.closed.dates.length > 0 && (
        <div data-testid="closed-dates">
          <Banner tone="warning" title={t('closedTitle')}>
            <p>{r.closed.dates.map((d) => formatDay(d, locale)).join(', ')}</p>
          </Banner>
        </div>
      )}
      {r.unreadable.length > 0 && (
        <Banner tone="warning" title={t('unreadableTitle')}>
          <ul className="list-disc pl-5">
            {r.unreadable.slice(0, 10).map((u) => (
              <li key={u.line}>
                {t('unreadableLine', { line: u.line, why: t(`problems.${u.code}`) })}
              </li>
            ))}
          </ul>
        </Banner>
      )}
      {r.unknown.length > 0 && (
        <div data-testid="unknown-ids">
          <Banner tone="warning" title={t('unknownTitle')}>
            <p>{t('unknownText')}</p>
            <p className="mt-1">
              {r.unknown.map((u) => `${u.deviceUserId} (${u.reads})`).join(', ')}
            </p>
          </Banner>
        </div>
      )}
      {r.people.length > 0 && (
        <div className="overflow-x-auto">
          <table
            className="w-full min-w-[36rem] border-collapse text-callout"
            aria-label={t('peopleTitle')}
            data-testid="dry-run-people"
          >
            <thead>
              <tr className="text-left text-caption text-text-2">
                <th scope="col" className="py-2 pr-3">
                  {t('userId')}
                </th>
                <th scope="col" className="px-3 py-2">
                  {t('person')}
                </th>
                <th scope="col" className="px-3 py-2 text-right">
                  {t('reads')}
                </th>
                <th scope="col" className="px-3 py-2">
                  {t('samples')}
                </th>
              </tr>
            </thead>
            <tbody>
              {r.people.map((p) => (
                <tr key={p.deviceUserId} className="border-t border-border align-top">
                  <td className="num py-2 pr-3">{p.deviceUserId}</td>
                  <td className="px-3 py-2">
                    {p.name} <span className="text-text-2">{p.employeeCode}</span>
                  </td>
                  <td className="num px-3 py-2 text-right">{p.reads}</td>
                  <td className="px-3 py-2">
                    <ul>
                      {p.samples.map((x) => (
                        <li key={x.written} className="num" data-testid="read-sample">
                          <span className="text-text-2">{x.written}</span>{' '}
                          {t(`stored.${x.direction}`, {
                            date: formatDay(x.date, locale),
                            time: x.time,
                          })}
                        </li>
                      ))}
                    </ul>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

/** Reads a second person rejected, which stay out until released. */
function Rejected({ device }: { device: DeviceRow }) {
  const t = useTranslations('attendance.devices.rejected');
  const locale = useLocale();
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const list = trpc.devices.rejected.useQuery({ deviceId: device.id }, { retry: false });
  const release = trpc.devices.releaseRejected.useMutation({
    onSuccess: (done) => {
      toast({ title: t('released', { count: done.released }), tone: 'positive' });
      void utils.devices.invalidate();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  if (list.isLoadingError) return <LoadError query={list} title={errorText(list.error)} />;
  // None rejected: no card.
  if (!list.data || list.data.length === 0) return null;
  return (
    <Card padding="md" data-testid="rejected-reads">
      <h2 className="text-headline">{t('title')}</h2>
      <p className="mt-1 text-callout text-text-2">{t('text')}</p>
      {list.isError && <LoadError query={list} title={errorText(list.error)} />}
      <ul className="mt-3 flex flex-col gap-2">
        {list.data.map((x) => (
          <li key={x.confirmationId} className="flex flex-wrap items-center gap-3">
            <span className="min-w-0 flex-1 basis-56">
              {t('row', { count: x.reads, by: x.by, date: formatDay(x.on, locale) })}
            </span>
            {x.mayRelease && device.canImport && (
              <Button
                size="sm"
                loading={
                  release.isPending && release.variables?.confirmationId === x.confirmationId
                }
                onClick={() =>
                  release.mutate({ deviceId: device.id, confirmationId: x.confirmationId })
                }
                data-testid="release-rejected"
              >
                {t('release')}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** Waiting reads left behind by a change of the user-id column: said, and cleared on request. */
function Stale({ device }: { device: DeviceRow }) {
  const t = useTranslations('attendance.devices.stale');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const clear = trpc.devices.clearStale.useMutation({
    onSuccess: (done) => {
      toast({ title: t('cleared', { count: done.cleared }), tone: 'positive' });
      void utils.devices.invalidate();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  if (device.stale === 0) return null;
  return (
    <div className="mt-3" data-testid="stale-reads">
      <Banner
        tone="warning"
        title={t('title', { count: device.stale })}
        action={
          device.canManage ? (
            <Button
              size="sm"
              loading={clear.isPending}
              onClick={() => clear.mutate({ deviceId: device.id })}
              data-testid="clear-stale"
            >
              {t('clear')}
            </Button>
          ) : undefined
        }
      >
        <p>{t('text')}</p>
      </Banner>
    </div>
  );
}

function People({ device }: { device: DeviceRow }) {
  const t = useTranslations('attendance.devices.users');
  const locale = useLocale();
  const errorText = useErrorText();
  const users = trpc.devices.users.useQuery({ deviceId: device.id }, { retry: false });
  const [matching, setMatching] = useState<string | null>(null);
  const u: DeviceUsers | undefined = users.data;
  return (
    <Card padding="md" data-testid="device-users">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-headline">{t('title')}</h2>
        {device.canManage && (
          <Button size="sm" onClick={() => setMatching('')} data-testid="add-match">
            {t('add')}
          </Button>
        )}
      </div>
      {users.isLoading && <Skeleton className="mt-3 h-24" rounded="card" />}
      {users.isError && <LoadError query={users} title={errorText(users.error)} />}
      <Stale device={device} />
      {u && u.waiting.length > 0 && (
        <p className="mt-2 text-callout text-text-2" data-testid="waiting-reasons">
          {u.waiting
            .map((w) =>
              t('waitingReason', {
                reason: t(`reasons.${w.reason as 'unmatched'}`),
                count: w.reads,
              }),
            )
            .join(' · ')}
        </p>
      )}
      {u && u.mapped.length === 0 && u.unknown.length === 0 && (
        <p className="mt-3 text-callout text-text-2">{t('empty')}</p>
      )}
      {u && u.unknown.length > 0 && (
        <ul className="mt-3 flex flex-col gap-2" data-testid="waiting-ids">
          {u.unknown.map((x) => (
            <li key={x.deviceUserId} className="flex flex-wrap items-center gap-3">
              <span className="num font-medium">{x.deviceUserId}</span>
              <Badge tone="warning">{t('unknownReads', { count: x.reads })}</Badge>
              {device.canManage && (
                <Button
                  size="sm"
                  onClick={() => setMatching(x.deviceUserId)}
                  aria-label={t('mapNamed', { id: x.deviceUserId })}
                >
                  {t('map')}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {u && u.mapped.length > 0 && (
        <div className="mt-3 overflow-x-auto">
          <table
            className="w-full min-w-[30rem] border-collapse text-callout"
            aria-label={t('title')}
          >
            <thead>
              <tr className="text-left text-caption text-text-2">
                <th scope="col" className="py-2 pr-3">
                  {t('userId')}
                </th>
                <th scope="col" className="px-3 py-2">
                  {t('person')}
                </th>
                <th scope="col" className="px-3 py-2">
                  {t('from')}
                </th>
                <th scope="col" className="px-3 py-2">
                  {t('to')}
                </th>
              </tr>
            </thead>
            <tbody>
              {u.mapped.map((m) => (
                <tr key={m.id} className="border-t border-border" data-testid="device-user-row">
                  <td className="num py-2 pr-3">{m.deviceUserId}</td>
                  <td className="px-3 py-2">
                    {m.person ? (
                      <>
                        {m.person.name} <span className="text-text-2">{m.person.employeeCode}</span>
                      </>
                    ) : (
                      <span className="text-text-2">{t('outside')}</span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-text-2">
                    {m.effectiveFrom === '2000-01-01'
                      ? t('fromStart')
                      : formatDay(m.effectiveFrom, locale)}
                  </td>
                  <td className="px-3 py-2 text-text-2">
                    {m.effectiveTo ? formatDay(m.effectiveTo, locale) : t('now')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {matching !== null && (
        <MatchDialog deviceId={device.id} userId={matching} onClose={() => setMatching(null)} />
      )}
    </Card>
  );
}

function MatchDialog({
  deviceId,
  userId,
  onClose,
}: {
  deviceId: string;
  userId: string;
  onClose: () => void;
}) {
  const t = useTranslations('attendance.devices.users');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const clock = useClock();
  const people = trpc.devices.people.useQuery(undefined, { retry: false });
  const [deviceUserId, setDeviceUserId] = useState(userId);
  const [personId, setPersonId] = useState<string | null>(null);
  const [from, setFrom] = useState<string | null>(null);
  const save = trpc.devices.mapUser.useMutation({
    onSuccess: () => {
      toast({ title: t('saved'), tone: 'positive' });
      void utils.devices.invalidate();
      onClose();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={t('dialogTitle')}
        description={t('dialogText')}
        size="md"
        footer={
          <>
            <Button onClick={onClose}>{t('cancel')}</Button>
            <Button
              variant="primary"
              disabled={!personId || deviceUserId.trim() === ''}
              loading={save.isPending}
              onClick={() =>
                save.mutate({
                  deviceId,
                  deviceUserId: deviceUserId.trim(),
                  personId: personId!,
                  ...(from ? { effectiveFrom: from } : {}),
                })
              }
              data-testid="match-save"
            >
              {t('save')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Field label={t('deviceUserId')}>
            <Input
              value={deviceUserId}
              onChange={(e) => setDeviceUserId(e.target.value)}
              maxLength={32}
              spellCheck={false}
              autoComplete="off"
              data-testid="match-id"
            />
          </Field>
          {people.isError && <LoadError query={people} title={errorText(people.error)} />}
          <Field label={t('employee')}>
            <Combobox
              aria-label={t('employee')}
              placeholder={t('choose')}
              value={personId}
              onValueChange={setPersonId}
              disabled={!people.data}
              options={(people.data ?? []).map((p) => ({
                value: p.personId,
                label: p.name,
                hint: p.employeeCode,
                keywords: [p.employeeCode],
              }))}
            />
          </Field>
          <Field label={t('effectiveFrom')}>
            {clock.today && <DatePicker value={from} onValueChange={setFrom} today={clock.today} />}
          </Field>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function History({ deviceId }: { deviceId: string }) {
  const t = useTranslations('attendance.devices.history');
  const locale = useLocale();
  const errorText = useErrorText();
  const list = trpc.devices.imports.useQuery({ deviceId }, { retry: false });
  const waiting = (c: Record<string, number>) =>
    (c.unknown ?? 0) +
    (c.closed ?? 0) +
    (c.noEmployment ?? 0) +
    (c.outsideAccess ?? 0) +
    (c.later ?? 0) +
    (c.held ?? 0) +
    (c.otherColumns ?? 0) +
    (c.rejected ?? 0) +
    (c.toConfirm ?? 0);
  return (
    <Card padding="md" data-testid="device-history">
      <h2 className="text-headline">{t('title')}</h2>
      {list.isLoading && <Skeleton className="mt-3 h-24" rounded="card" />}
      {list.isError && <LoadError query={list} title={errorText(list.error)} />}
      {list.data && list.data.length === 0 && (
        <p className="mt-3 text-callout text-text-2">{t('empty')}</p>
      )}
      {list.data && list.data.length > 0 && (
        <div className="mt-3 overflow-x-auto">
          <table
            className="w-full min-w-[40rem] border-collapse text-callout"
            aria-label={t('title')}
          >
            <thead>
              <tr className="text-left text-caption text-text-2">
                <th scope="col" className="py-2 pr-3">
                  {t('when')}
                </th>
                <th scope="col" className="px-3 py-2">
                  {t('by')}
                </th>
                <th scope="col" className="px-3 py-2">
                  {t('file')}
                </th>
                <th scope="col" className="px-3 py-2 text-right">
                  {t('imported')}
                </th>
                <th scope="col" className="px-3 py-2 text-right">
                  {t('waiting')}
                </th>
                <th scope="col" className="px-3 py-2 text-right">
                  {t('other')}
                </th>
                <th scope="col" className="px-3 py-2 text-right">
                  {t('notTaken')}
                </th>
              </tr>
            </thead>
            <tbody>
              {list.data.map((i) => (
                <tr key={i.id} className="border-t border-border" data-testid="import-row">
                  <td className="py-2 pr-3">{formatDay(i.on, locale)}</td>
                  <td className="px-3 py-2">{i.by ?? ''}</td>
                  <td className="px-3 py-2">
                    <span className="break-all">{i.fileName ?? t('rerun')}</span>
                    {i.sha256 && (
                      <span className="num block text-caption text-text-2">
                        {t('hash', { value: i.sha256.slice(0, 16) })}
                      </span>
                    )}
                  </td>
                  <td className="num px-3 py-2 text-right">
                    {(i.counts.imported ?? 0) + (i.confirmed?.imported ?? 0)}
                    {i.confirmed && (
                      <span
                        className="block text-caption text-text-2"
                        data-testid="confirmed-later"
                      >
                        {t('confirmed', { count: i.confirmed.imported })}
                        {i.confirmed.skipped + i.confirmed.unraised > 0 &&
                          ` ${t('failed', { count: i.confirmed.skipped + i.confirmed.unraised })}`}
                      </span>
                    )}
                  </td>
                  <td className="num px-3 py-2 text-right">
                    {Math.max(
                      0,
                      waiting(i.counts) -
                        (i.confirmed?.imported ?? 0) -
                        (i.confirmed?.repeats ?? 0),
                    )}
                  </td>
                  <td className="num px-3 py-2 text-right">
                    {(i.counts.already ?? 0) +
                      (i.counts.repeats ?? 0) +
                      (i.counts.nearPunch ?? 0) +
                      (i.confirmed?.repeats ?? 0)}
                    {(i.counts.nearPunch ?? 0) > 0 && (
                      <span className="block text-caption text-text-2">
                        {t('near', { count: i.counts.nearPunch ?? 0 })}
                      </span>
                    )}
                  </td>
                  <td className="num px-3 py-2 text-right">
                    {(i.counts.future ?? 0) + (i.counts.unreadable ?? 0)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
