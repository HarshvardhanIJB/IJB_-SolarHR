'use client';

import {
  Table,
  TableBody,
  TableCell,
  TableFoot,
  TableHead,
  TableHeaderCell,
  TableRow,
  useIsPhone,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { InstalmentBadge } from './status';
import { monthText, useMoney, type InstalmentRow } from './hooks';

/** The schedule of a loan as it stands: what falls due each month, and what payroll took. */
export function ScheduleTable({ rows }: { rows: InstalmentRow[] }) {
  const t = useTranslations('loans.schedule');
  const money = useMoney();
  const total = rows.reduce((sum, r) => sum + BigInt(r.amountPaise), 0n);
  const phone = useIsPhone();
  const why = (reason: string) =>
    t(`why.${reason === 'DEDUCTION_CAP' ? 'cap' : reason === 'NEGATIVE_NET' ? 'negative' : 'pay'}`);
  // Six columns do not fit a phone, and the reason for a shortfall must not sit off screen.
  if (phone) {
    return (
      <div
        className="rounded-card border border-border bg-surface shadow-card"
        data-testid="schedule"
      >
        <ul aria-label={t('title')}>
          {rows.map((r) => (
            <li
              key={r.id}
              className="flex flex-col gap-1 border-b border-border px-4 py-3 text-callout"
              data-testid="schedule-row"
            >
              <span className="flex justify-between gap-3 text-body font-medium">
                <span>{`${r.no}. ${monthText(r.dueMonth)}`}</span>
                <span className="num">{money(r.amountPaise)}</span>
              </span>
              <span className="flex justify-between gap-3 text-text-2">
                <span>{t('taken')}</span>
                <span className="num">{money(r.recoveredPaise)}</span>
              </span>
              {BigInt(r.carriedPaise) > 0n && (
                <span className="flex justify-between gap-3 text-text-2">
                  <span>{t('carried')}</span>
                  <span className="num">{money(r.carriedPaise)}</span>
                </span>
              )}
              <span>
                <InstalmentBadge status={r.status} />
              </span>
              {r.carriedReason && (
                <span className="text-caption text-text-2" data-testid="carried-why">
                  {why(r.carriedReason)}
                </span>
              )}
            </li>
          ))}
        </ul>
        <p className="flex justify-between gap-3 px-4 py-3 text-callout font-medium">
          <span>{t('total')}</span>
          <span className="num" data-testid="schedule-total">
            {money(total)}
          </span>
        </p>
      </div>
    );
  }
  return (
    <Table label={t('title')} data-testid="schedule">
      <TableHead>
        <TableRow>
          <TableHeaderCell>{t('no')}</TableHeaderCell>
          <TableHeaderCell>{t('month')}</TableHeaderCell>
          <TableHeaderCell align="right">{t('amount')}</TableHeaderCell>
          <TableHeaderCell align="right">{t('taken')}</TableHeaderCell>
          <TableHeaderCell align="right">{t('carried')}</TableHeaderCell>
          <TableHeaderCell>{t('state')}</TableHeaderCell>
        </TableRow>
      </TableHead>
      <TableBody>
        {rows.map((r) => (
          <TableRow key={r.id} data-testid="schedule-row">
            <TableCell className="num">{r.no}</TableCell>
            <TableCell>{monthText(r.dueMonth)}</TableCell>
            <TableCell align="right">{money(r.amountPaise)}</TableCell>
            <TableCell align="right">{money(r.recoveredPaise)}</TableCell>
            <TableCell align="right">
              {BigInt(r.carriedPaise) > 0n ? money(r.carriedPaise) : '—'}
            </TableCell>
            <TableCell className="whitespace-normal">
              <InstalmentBadge status={r.status} />
              {r.carriedReason && (
                <span
                  className="mt-1 block max-w-64 text-caption text-text-2"
                  data-testid="carried-why"
                >
                  {why(r.carriedReason)}
                </span>
              )}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
      <TableFoot>
        <TableRow>
          <TableCell header colSpan={2}>
            {t('total')}
          </TableCell>
          <TableCell align="right" data-testid="schedule-total">
            {money(total)}
          </TableCell>
          <TableCell colSpan={3} />
        </TableRow>
      </TableFoot>
    </Table>
  );
}

/** The schedule a request would make, shown while it is being filled in; it adds up to the principal. */
export function PreviewTable({
  lines,
  principal,
}: {
  lines: { no: number; dueMonth: string; amountPaise: bigint }[];
  principal: bigint;
}) {
  const t = useTranslations('loans.schedule');
  const money = useMoney();
  const total = lines.reduce((sum, l) => sum + l.amountPaise, 0n);
  return (
    <div className="flex flex-col gap-2" data-testid="schedule-preview">
      <p className="text-callout text-text-2" data-testid="preview-sum">
        {t('previewSum', { count: lines.length, total: money(total), principal: money(principal) })}
      </p>
      <Table label={t('preview')} maxHeight="16rem">
        <TableHead>
          <TableRow>
            <TableHeaderCell>{t('no')}</TableHeaderCell>
            <TableHeaderCell>{t('month')}</TableHeaderCell>
            <TableHeaderCell align="right">{t('amount')}</TableHeaderCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {lines.map((l) => (
            <TableRow key={l.no} data-testid="preview-row">
              <TableCell className="num">{l.no}</TableCell>
              <TableCell>{monthText(l.dueMonth)}</TableCell>
              <TableCell align="right">{money(l.amountPaise)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
