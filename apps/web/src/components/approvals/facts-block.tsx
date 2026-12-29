'use client';

import { Banner, DescriptionList, formatDate } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { formatDays, type HomeOutputs } from '../home/hooks';

type Answer = HomeOutputs['inbox']['detail']['facts'];
type Facts = Extract<Answer, { state: 'ok' }>['facts'];
type Say = (key: string, values?: Record<string, string | number>) => string;

const day = (date: string) => formatDate(date, 'en-IN', 'medium');
const hoursOf = (minutes: number) => Math.round((minutes / 60) * 10) / 10;

/**
 * What the approver needs to decide: read from the owning module under their own session. When that
 * read refuses them (a delegate outside the module's scope) the decision stays and the sheet says
 * plainly that the details are not available to them.
 */
export function FactsBlock({ facts }: { facts: Answer }) {
  const t = useTranslations('home.inbox.facts');
  if (facts.state === 'none') return null;
  if (facts.state === 'unavailable') {
    return (
      <Banner tone="warning" title={t('unavailableTitle')}>
        {t('unavailableBody')}
      </Banner>
    );
  }
  return (
    <div className="border-t border-border pt-4" data-testid="request-facts">
      <h3 className="mb-2 text-headline">{t('title')}</h3>
      <DescriptionList columns={2} items={rows(facts.facts, t as unknown as Say)} />
    </div>
  );
}

function rows(f: Facts, t: Say): { label: string; value: string }[] {
  const line = (label: string, value: string | null | undefined) =>
    value ? [{ label: t(label), value }] : [];
  const days = (milli: number) => t('days', { count: Number(formatDays(milli)) });
  switch (f.kind) {
    case 'leave_request': {
      const halves = [
        f.startPortion !== 'full' ? t('startsIn', { part: t(`portion.${f.startPortion}`) }) : null,
        f.endPortion !== 'full' ? t('endsIn', { part: t(`portion.${f.endPortion}`) }) : null,
      ].filter(Boolean);
      return [
        ...line('type', f.paid ? f.typeName : t('unpaidType', { type: f.typeName })),
        ...line(
          'dates',
          f.from === f.to ? day(f.from) : t('range', { from: day(f.from), to: day(f.to) }),
        ),
        ...line('length', [days(f.milliDays), ...halves].join(' · ')),
        ...line(
          'balance',
          f.availableMilli === null ? t('balanceUnknown') : days(f.availableMilli),
        ),
        ...line('reason', f.reason),
      ];
    }
    case 'leave_cancellation':
      return [
        ...line('type', f.typeName),
        ...line('dates', t('range', { from: day(f.from), to: day(f.to) })),
        ...line('endsFrom', day(f.cancelFrom)),
        ...line('reason', f.reason),
      ];
    case 'leave_adjustment':
      return [
        ...line('type', f.typeName),
        ...line(
          'change',
          f.milliDays >= 0
            ? t('added', { days: days(f.milliDays) })
            : t('removed', { days: days(-f.milliDays) }),
        ),
        ...line('reason', f.reason),
      ];
    case 'attendance_regularisation':
      return [
        ...line('day', day(f.date)),
        ...line('correction', t(`correctionKind.${f.correction}`)),
        ...line(
          'recorded',
          f.recordedStatus
            ? [
                t(`status.${f.recordedStatus}`),
                f.recordedIn ? t('inAt', { time: f.recordedIn }) : null,
                f.recordedOut ? t('outAt', { time: f.recordedOut }) : null,
              ]
                .filter(Boolean)
                .join(' · ')
            : t('nothingRecorded'),
        ),
        ...line(
          'asked',
          f.requestedIn || f.requestedOut
            ? [
                f.requestedIn ? t('inAt', { time: f.requestedIn }) : null,
                f.requestedOut ? t('outAt', { time: f.requestedOut }) : null,
              ]
                .filter(Boolean)
                .join(' · ')
            : t(`correctionCounts.${f.correction}`),
        ),
        ...line('reason', f.reason),
      ];
    case 'attendance_holiday_work':
      return [
        ...line('day', f.holidayLabel ? `${day(f.date)} · ${f.holidayLabel}` : day(f.date)),
        ...line('dayType', t(`dayKind.${f.dayKind}`)),
        ...line(
          'worked',
          t('hours', { hours: Math.floor(f.workedMinutes / 60), minutes: f.workedMinutes % 60 }),
        ),
        ...line('earns', t(`outcome.${f.outcome}`)),
      ];
    case 'attendance_duty_request':
      return [
        ...line('day', day(f.workDate)),
        ...line('duty', t(`dutyKind.${f.duty}`)),
        ...line('plannedHours', String(f.plannedMinutes / 60)),
        ...line('reason', f.reason),
        ...line('late', f.lateness ? t(`lateness.${f.lateness}`) : null),
        // Someone eligible for statutory overtime: the legal limits, as facts.
        ...(f.standing
          ? [
              ...line(
                'weekSoFar',
                t('ofHours', {
                  used: hoursOf(f.standing.weekWorkedMinutes),
                  limit: hoursOf(f.standing.weeklyMinutes),
                }),
              ),
              ...line('dailyLimit', t('hoursOnly', { hours: hoursOf(f.standing.dailyMinutes) })),
              ...line(
                'quarter',
                t(
                  f.standing.quarterUsedMinutes + f.plannedMinutes > f.standing.quarterLimitMinutes
                    ? 'quarterPast'
                    : 'ofHours',
                  {
                    used: hoursOf(f.standing.quarterUsedMinutes),
                    limit: hoursOf(f.standing.quarterLimitMinutes),
                  },
                ),
              ),
            ]
          : []),
      ];
    case 'period_close_overtime':
      return [
        ...line('counted', t('hoursOnly', { hours: hoursOf(f.countedMinutes) })),
        ...line('payEffect', t(`effect.${f.payRule}`)),
      ];
    case 'people_overtime_class':
      return [
        ...line('classFrom', f.from ? t(`overtimeClass.${f.from}`) : t('overtimeClass.none')),
        ...line('classTo', t(`overtimeClass.${f.to}`)),
        ...line('effectiveFrom', day(f.effectiveFrom)),
        ...line('reason', f.reason),
      ];
    case 'org_position_change':
      return [
        ...line('change', t(`changeKind.${f.changeKind}`)),
        ...line('position', f.label),
        ...line('effective', day(f.effectiveFrom)),
        ...line('reason', f.reason),
      ];
  }
}
