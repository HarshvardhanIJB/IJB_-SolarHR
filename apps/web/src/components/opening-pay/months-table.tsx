'use client';

import {
  Badge,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
} from '@solarhr/ui';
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
        <Table label={label} pinFirstColumn bordered={false} className="-mx-4 max-w-none">
          <TableHead>
            <TableRow>
              <TableHeaderCell className="whitespace-normal">{t('month')}</TableHeaderCell>
              {columns.map((c) => (
                <TableHeaderCell key={c} align="right" className="whitespace-normal">
                  {t(c)}
                </TableHeaderCell>
              ))}
              <TableHeaderCell align="right" className="whitespace-normal">
                {t('onRecord')}
              </TableHeaderCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.month} data-testid="opening-month" data-month={row.month}>
                <TableCell header>{monthText(row.month)}</TableCell>
                {columns.map((c) => (
                  <TableCell key={c} align="right">
                    {money(row[c])}
                  </TableCell>
                ))}
                <TableCell align="right">
                  {record(row)} {row.flagged && <Badge tone="warning">{t('differs')}</Badge>}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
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
