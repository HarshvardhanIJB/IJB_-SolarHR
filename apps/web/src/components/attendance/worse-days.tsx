'use client';

import { Button, Card } from '@solarhr/ui';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { formatDay, useErrorText } from './hooks';

/** How many are on screen before the rest are asked for. */
const FIRST = 20;

/**
 * Days a release worked out again that came out worse, or could not work out. Shown where HR works
 * on attendance whether or not the company has a device yet: the release runs before anyone adds one.
 */
export function WorseDays({ className }: { className: string }) {
  const t = useTranslations('attendance.devices.release');
  const status = useTranslations('attendance.day.status');
  const locale = useLocale();
  const errorText = useErrorText();
  const days = trpc.devices.worseDays.useQuery(undefined, { retry: false });
  const [all, setAll] = useState(false);
  if (days.isLoadingError) return <LoadError query={days} title={errorText(days.error)} />;
  if (!days.data || days.data.length === 0) return null;
  const shown = all ? days.data : days.data.slice(0, FIRST);
  return (
    <Card padding="md" className={className} data-testid="release-worse-days">
      <h2 className="text-headline">{t('title')}</h2>
      <p className="mt-1 text-callout text-text-2">{t('text')}</p>
      {days.isError && <LoadError query={days} title={errorText(days.error)} />}
      <ul className="mt-3 flex flex-col gap-1">
        {shown.map((x) => (
          <li key={`${x.date}|${x.employeeCode}`}>
            {x.after === null
              ? t('notWorkedOut', {
                  name: x.name,
                  date: formatDay(x.date, locale),
                  before: status(x.before as 'present'),
                })
              : t('row', {
                  name: x.name,
                  date: formatDay(x.date, locale),
                  before: status(x.before as 'present'),
                  after: status(x.after as 'present'),
                })}
          </li>
        ))}
      </ul>
      {shown.length < days.data.length && (
        <Button size="sm" className="mt-3" onClick={() => setAll(true)}>
          {t('showAll', { count: days.data.length })}
        </Button>
      )}
    </Card>
  );
}
