'use client';

import {
  Badge,
  Banner,
  Button,
  DescriptionList,
  Sheet,
  SheetContent,
  SkeletonText,
  Timeline,
  toast,
  type TimelineItem,
} from '@solarhr/ui';
import { Eye, MapPin } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { ClosedBadge, useClosedDays } from '../period-close/closed-mark';
import { CheckInPhotoButton } from './check-in-photo';
import { PlacesView } from './places-view';
import { RegularisationForm } from './regularisation-form';
import {
  FLAG_TONE,
  STATUS_TONE,
  formatClock,
  formatDay,
  formatMinutes,
  useClock,
  useErrorText,
  useFocusReturn,
  type DayDetail,
  type SiteDay,
} from './hooks';
import { LoadError } from '../load-error';

type Step = NonNullable<DayDetail['record']>['explanation'][number];

/** The day sheet: status, punches, why the status is what it is, and the corrections around it. */
/** Which device, file and line a device punch came from. */
function PunchOrigin({ punchId }: { punchId: string }) {
  const t = useTranslations('attendance.day');
  const origin = trpc.devices.origin.useQuery({ punchId }, { retry: false, staleTime: 60_000 });
  const o = origin.data;
  return (
    <span className="text-caption text-text-2" data-testid="punch-origin">
      {/* A read that failed is said: the punch still came from a device. */}
      {origin.isError && (
        <span role="alert" className="flex flex-wrap items-center gap-2">
          {t('originFailed')}
          <Button size="sm" variant="ghost" onClick={() => void origin.refetch()}>
            {t('originRetry')}
          </Button>
        </span>
      )}
      {o &&
        (o.fileName
          ? t('origin', { device: o.device, file: o.fileName, line: o.line })
          : t('originKept', { device: o.device, line: o.line }))}
    </span>
  );
}

export function DaySheet({
  personId,
  date,
  own,
  onClose,
}: {
  personId: string;
  date: string;
  own: boolean;
  onClose: () => void;
}) {
  const t = useTranslations('attendance.day');
  const tp = useTranslations('attendance.places');
  const locale = useLocale();
  const clock = useClock();
  const errorText = useErrorText();
  const detail = trpc.attendance.day.get.useQuery({ personId, date }, { retry: false });
  const selfie = trpc.attendance.selfie.view.useMutation();
  const places = trpc.attendance.places.day.useMutation();
  const [where, setWhere] = useState<SiteDay['people'][number]['events'] | null>(null);
  const [asking, setAsking] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  // A day in a closed period is frozen (period close): nothing here can change it.
  const closedOn = useClosedDays([personId], date, date);
  const closed = closedOn(personId, date);
  const returnFocus = useFocusReturn();
  const close = () => {
    onClose();
    returnFocus();
  };
  const tz = clock.timeZone;
  const d = detail.data;

  const punchItems: TimelineItem[] = (d?.punches ?? []).map((p) => ({
    id: p.id,
    title: t(p.direction === 'in' ? 'in' : 'out'),
    time: formatClock(p.at, tz),
    dateTime: p.at,
    tone: p.direction === 'in' ? 'positive' : 'neutral',
    body: (
      <span className="flex flex-wrap items-center gap-2">
        <span>
          {t(`source.${p.source as 'web'}`)} · {t(`kind.${p.kind as 'office'}`)}
        </span>
        {p.source === 'device' && <PunchOrigin punchId={p.id} />}
        {p.locationStatus === 'outside' && <Badge tone="warning">{t('outside')}</Badge>}
        {p.locationStatus === 'inside' && <Badge tone="positive">{t('inside')}</Badge>}
        {p.hasSelfie && d?.canViewSelfie && (
          <Button
            size="sm"
            variant="ghost"
            leading={<Eye />}
            loading={selfie.isPending}
            onClick={async () => {
              try {
                const link = await selfie.mutateAsync({ punchId: p.id });
                window.open(link.url, '_blank', 'noopener,noreferrer');
              } catch (error) {
                setFailure(errorText(error));
              }
            }}
          >
            {t('viewSelfie')}
          </Button>
        )}
      </span>
    ),
  }));

  // The person's own check-ins sit beside the punches, in the order they happened.
  const items: TimelineItem[] = [
    ...punchItems,
    ...(d?.checkIns ?? []).map((c): TimelineItem => ({
      id: c.id,
      title: c.place ?? t('checkIn'),
      time: formatClock(c.at, tz),
      dateTime: c.at,
      tone: 'neutral',
      body: (
        <span className="flex flex-wrap items-center gap-2">
          <span className="break-words">{[t('checkIn'), c.note].filter(Boolean).join(' · ')}</span>
          {c.hasPhoto && <CheckInPhotoButton checkInId={c.id} />}
        </span>
      ),
    })),
  ].sort((a, b) => (a.dateTime ?? '').localeCompare(b.dateTime ?? ''));

  const record = d?.record;
  return (
    <Sheet open onOpenChange={(open) => !open && close()}>
      <SheetContent
        title={formatDay(date, locale, 'long')}
        description={d?.person.name ?? ''}
        width="lg"
        footer={
          own && d && !asking && !closed && d.correction?.open !== false ? (
            <Button variant="primary" onClick={() => setAsking(true)} data-testid="ask-correction">
              {t('askCorrection')}
            </Button>
          ) : undefined
        }
      >
        {detail.isLoading && <SkeletonText lines={5} />}
        {detail.isError && <LoadError query={detail} title={errorText(detail.error)} />}
        {failure && <Banner tone="negative" title={failure} />}
        {closed && (
          <div className="mb-3" data-testid="closed-day">
            <ClosedBadge />
          </div>
        )}
        {d && asking && (
          <RegularisationForm
            date={date}
            onCancel={() => setAsking(false)}
            onDone={() => {
              setAsking(false);
              toast({ tone: 'positive', title: t('requested') });
            }}
          />
        )}
        {d && !asking && (
          <div
            role="region"
            aria-label={t('regionLabel')}
            tabIndex={0}
            className="flex flex-col gap-6 outline-none focus-visible:ring-3 focus-visible:ring-accent-soft"
          >
            <div className="flex flex-wrap items-center gap-2">
              {record ? (
                <Badge tone={STATUS_TONE[record.status as keyof typeof STATUS_TONE]}>
                  {d.code?.name ?? t(`status.${record.status as 'present'}`)}
                </Badge>
              ) : (
                <Badge tone="neutral">{t('noRecord')}</Badge>
              )}
              {record?.holidayLabel && <Badge tone="accent">{record.holidayLabel}</Badge>}
              {record?.flags.map((flag) => (
                <Badge key={flag} tone={FLAG_TONE[flag] ?? 'neutral'} icon={false}>
                  {t(`flag.${flag as 'late'}`)}
                </Badge>
              ))}
            </div>

            {own && d.correction && !closed && (
              <p className="text-callout text-text-2" data-testid="correction-until">
                {t(d.correction.open ? 'correctionUntil' : 'correctionClosed', {
                  date: formatDay(d.correction.lastDay, locale, 'long'),
                })}
              </p>
            )}

            {record && (
              <DescriptionList
                columns={2}
                items={[
                  { label: t('worked'), value: formatMinutes(record.workedMinutes) },
                  { label: t('expected'), value: formatMinutes(record.expectedMinutes) },
                  { label: t('late'), value: formatMinutes(record.lateMinutes) },
                  { label: t('early'), value: formatMinutes(record.earlyMinutes) },
                  {
                    label: t('firstIn'),
                    value: record.firstInAt ? formatClock(record.firstInAt, tz) : '—',
                  },
                  {
                    label: t('lastOut'),
                    value: record.lastOutAt ? formatClock(record.lastOutAt, tz) : '—',
                  },
                ]}
              />
            )}

            <section aria-labelledby="day-punches">
              <h3 id="day-punches" className="mb-2 text-headline">
                {t('punches')}
              </h3>
              {items.length > 0 ? (
                <Timeline items={items} />
              ) : (
                <p className="text-callout text-text-2">{t('noPunches')}</p>
              )}
              {d.canViewLocations && where === null && (
                <Button
                  size="sm"
                  className="mt-3"
                  leading={<MapPin />}
                  loading={places.isPending}
                  data-testid="show-where"
                  onClick={async () => {
                    setFailure(null);
                    try {
                      setWhere((await places.mutateAsync({ personId, date })).events);
                    } catch (error) {
                      setFailure(errorText(error));
                    }
                  }}
                >
                  {tp('showDay')}
                </Button>
              )}
              {where !== null && (
                <div className="mt-4">
                  {where.length === 0 ? (
                    <p className="text-callout text-text-2">{tp('noEvents')}</p>
                  ) : (
                    <PlacesView rows={where.map((event) => ({ event }))} timeZone={tz} />
                  )}
                </div>
              )}
            </section>

            {record && (
              <section aria-labelledby="day-why">
                <h3 id="day-why" className="mb-2 text-headline">
                  {t('why')}
                </h3>
                <ol className="flex flex-col gap-2" data-testid="explanation">
                  {record.explanation.map((step, index) => (
                    <li key={index} className="rounded-control bg-surface-2 px-3 py-2 text-callout">
                      <Explain step={step} />
                      {step.versionIds.length > 0 && (
                        <span className="mt-1 block text-caption text-text-2">
                          {t('ruleVersion', { id: step.versionIds.join(', ') })}
                        </span>
                      )}
                    </li>
                  ))}
                </ol>
              </section>
            )}

            {d.regularisations.length > 0 && (
              <section aria-labelledby="day-corrections">
                <h3 id="day-corrections" className="mb-2 text-headline">
                  {t('corrections')}
                </h3>
                <ul className="flex flex-col gap-2">
                  {d.regularisations.map((r) => (
                    <li
                      key={r.id}
                      className="flex items-center justify-between gap-3 rounded-control bg-surface-2 px-3 py-2 text-callout"
                    >
                      <span>{t(`request.${r.kind as 'wfh'}`)}</span>
                      <Badge
                        tone={
                          r.status === 'approved'
                            ? 'positive'
                            : r.status === 'rejected'
                              ? 'negative'
                              : 'accent'
                        }
                      >
                        {t(`requestStatus.${r.status as 'pending'}`)}
                      </Badge>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {d.claim && (
              <section aria-labelledby="day-claim">
                <h3 id="day-claim" className="mb-2 text-headline">
                  {t('claim')}
                </h3>
                <p className="flex items-center justify-between gap-3 rounded-control bg-surface-2 px-3 py-2 text-callout">
                  <span>{t(`outcome.${d.claim.outcome as 'comp_off'}`)}</span>
                  <Badge
                    tone={
                      d.claim.status === 'approved'
                        ? 'positive'
                        : d.claim.status === 'rejected'
                          ? 'negative'
                          : 'accent'
                    }
                  >
                    {t(`requestStatus.${d.claim.status as 'pending'}`)}
                  </Badge>
                </p>
              </section>
            )}
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

function Explain({ step }: { step: Step }) {
  const t = useTranslations('attendance.explain');
  const ts = useTranslations('attendance.day');
  const params: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(step.params)) {
    if (key === 'status') params[key] = ts(`status.${String(value) as 'present'}`);
    else if (key === 'type') params[key] = t(`dayTypeWord.${String(value) as 'working'}`);
    else if (key === 'label') params[key] = value ? ` ${String(value)}` : '';
    else if (key === 'kind' && step.code === 'marker')
      params[key] = ts(`kind.${String(value) as 'wfh'}`);
    else if (key === 'kind' && step.code === 'worked_on_off_day')
      params[key] = ts(`dayType.${String(value) as 'holiday'}`);
    else if (key === 'outcome') params[key] = t(`outcome.${String(value) as 'full'}`);
    else if (key === 'portion') params[key] = ts(`portion.${String(value) as 'full'}`);
    else params[key] = typeof value === 'boolean' ? String(value) : value;
  }
  return <>{t(step.code as 'status', params)}</>;
}
