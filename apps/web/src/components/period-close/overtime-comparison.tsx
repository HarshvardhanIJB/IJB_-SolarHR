'use client';

import { Card, CardHeader } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useMoney } from '../payroll-run/hooks';
import { formatMinutes, useErrorText } from './hooks';

/**
 * What each eligible person is paid for overtime beside what the statutory rule would give. For HR
 * to read: it refuses nothing and appears on no payslip. Shown only to those who may see pay.
 */
export function OvertimeComparison({ periodId }: { periodId: string }) {
  const t = useTranslations('periodClose.comparison');
  const money = useMoney();
  const errorText = useErrorText();
  const list = trpc.payrollRun.overtimeComparison.useQuery({ periodId }, { retry: false });
  // A failed refresh is said above what is already loaded, which stays.
  const error = list.isError && <LoadError query={list} title={errorText(list.error)} />;
  const data = list.data;
  const nothing =
    data &&
    data.rows.length +
      data.notCompared.length +
      data.paidAfterExit.length +
      data.byAdjustment.length ===
      0;
  if (!data || nothing) return <>{error}</>;
  return (
    <Card className="mt-6">
      {error}
      <CardHeader title={t('title')} subtitle={t('note')} />
      {data.notCompared.length > 0 && (
        <p className="mb-2 text-callout text-text-2" data-testid="not-compared">
          {t('notCompared', {
            count: data.notCompared.length,
            names: data.notCompared.join(', '),
          })}
        </p>
      )}
      {data.paidAfterExit.length > 0 && (
        <p className="mb-2 text-callout text-text-2" data-testid="paid-after-exit">
          {t('paidAfterExit', { names: data.paidAfterExit.join(', ') })}
        </p>
      )}
      {data.byAdjustment.length > 0 && (
        <p className="mb-2 text-callout text-text-2" data-testid="paid-after-exit">
          {t('byAdjustment', { names: data.byAdjustment.join(', ') })}
        </p>
      )}
      <ul className="flex flex-col divide-y divide-border" data-testid="overtime-comparison">
        {data.rows.map((row) => (
          <li key={row.personId} className="flex flex-col gap-1 py-3">
            <span className="text-body">{row.personName}</span>
            <span className="text-callout text-text-2">
              {t(row.final ? 'paid' : 'wouldPay', {
                amount: money(row.overtime),
                hours: formatMinutes(row.paidMinutes),
              })}
              {row.weeklyOffHoliday === '0'
                ? ''
                : ` ${t('holiday', { amount: money(row.weeklyOffHoliday) })}`}
            </span>
            <span className="text-callout text-text-2">
              {t('statutory', {
                amount: money(row.statutory),
                hours: formatMinutes(row.statutoryMinutes),
              })}{' '}
              {t('difference', { amount: money(row.difference) })}
              {row.rejected ? ` ${t('rejected')}` : ''}
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}
