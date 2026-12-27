'use client';

import { Badge } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { monthText, useMoney } from '../loans/hooks';
import type { OpeningMonthRow } from './hooks';

/**
 * A person's months: a table on a wide screen, one block per month on a phone (nothing scrolls
 * sideways at 360 px).
 */
export function MonthsTable({ rows, label }: { rows: OpeningMonthRow[]; label: string }) {
  const t = useTranslations('openingPay.month');
  const money = useMoney();
  const columns = ['taxable', 'tds', 'professionalTax', 'basic', 'hra', 'gross'] as const;
  const record = (row: OpeningMonthRow) =>
    row.onRecord === null ? t('none') : money(row.onRecord);
  return (
    <>
      <div className="hidden md:block">
        <table className="w-full text-callout" aria-label={label}>
          <thead>
            <tr className="text-left text-text-2">
              <th scope="col">{t('month')}</th>
              {columns.map((c) => (
                <th key={c} scope="col" className="text-right">
                  {t(c)}
                </th>
              ))}
              <th scope="col" className="text-right">
                {t('onRecord')}
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.month} data-testid="opening-month" data-month={row.month}>
                <th scope="row" className="py-1 text-left font-normal">
                  {monthText(row.month)}
                </th>
                {columns.map((c) => (
                  <td key={c} className="num text-right">
                    {money(row[c])}
                  </td>
                ))}
                <td className="num text-right">
                  {record(row)} {row.flagged && <Badge tone="warning">{t('differs')}</Badge>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="divide-y divide-border md:hidden" aria-label={label}>
        {rows.map((row) => (
          <li key={row.month} className="py-2" data-testid="opening-month-card">
            <p className="flex flex-wrap items-center justify-between gap-2 text-callout font-medium">
              {monthText(row.month)}
              {row.flagged && <Badge tone="warning">{t('differs')}</Badge>}
            </p>
            <dl className="mt-1 grid grid-cols-2 gap-x-3 text-caption text-text-2">
              {columns.map((c) => (
                <div key={c} className="flex justify-between gap-2">
                  <dt>{t(c)}</dt>
                  <dd className="num">{money(row[c])}</dd>
                </div>
              ))}
              <div className="col-span-2 flex justify-between gap-2">
                <dt>{t('onRecord')}</dt>
                <dd className="num">{record(row)}</dd>
              </div>
            </dl>
          </li>
        ))}
      </ul>
    </>
  );
}
