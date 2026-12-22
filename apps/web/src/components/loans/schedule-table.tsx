'use client';

import { useIsPhone } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { InstalmentBadge } from './status';
import { monthText, useMoney, type InstalmentRow } from './hooks';

const SHELL =
  'overflow-x-auto rounded-card border border-border bg-surface shadow-card outline-none focus-visible:ring-3 focus-visible:ring-accent';
const TABLE = 'w-full min-w-max border-collapse text-callout';
const HEAD = 'px-3 py-2 text-caption text-text-2';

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
    <div className={SHELL} tabIndex={0} role="region" aria-label={t('title')}>
      <table className={TABLE} data-testid="schedule">
        <thead>
          <tr className="bg-surface-2">
            <th scope="col" className={`${HEAD} text-left`}>
              {t('no')}
            </th>
            <th scope="col" className={`${HEAD} text-left`}>
              {t('month')}
            </th>
            <th scope="col" className={`${HEAD} text-right`}>
              {t('amount')}
            </th>
            <th scope="col" className={`${HEAD} text-right`}>
              {t('taken')}
            </th>
            <th scope="col" className={`${HEAD} text-right`}>
              {t('carried')}
            </th>
            <th scope="col" className={`${HEAD} text-left`}>
              {t('state')}
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className="border-t border-border" data-testid="schedule-row">
              <td className="px-3 py-2 num">{r.no}</td>
              <td className="px-3 py-2">{monthText(r.dueMonth)}</td>
              <td className="px-3 py-2 text-right num">{money(r.amountPaise)}</td>
              <td className="px-3 py-2 text-right num">{money(r.recoveredPaise)}</td>
              <td className="px-3 py-2 text-right num">
                {BigInt(r.carriedPaise) > 0n ? money(r.carriedPaise) : '—'}
              </td>
              <td className="px-3 py-2">
                <InstalmentBadge status={r.status} />
                {r.carriedReason && (
                  <span
                    className="mt-1 block max-w-64 text-caption text-text-2"
                    data-testid="carried-why"
                  >
                    {why(r.carriedReason)}
                  </span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="border-t border-border bg-surface-2">
            <th scope="row" colSpan={2} className="px-3 py-2 text-left text-callout">
              {t('total')}
            </th>
            <td className="px-3 py-2 text-right num" data-testid="schedule-total">
              {money(total)}
            </td>
            <td colSpan={3} />
          </tr>
        </tfoot>
      </table>
    </div>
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
      <div
        className={`${SHELL} max-h-64 overflow-y-auto`}
        tabIndex={0}
        role="region"
        aria-label={t('preview')}
      >
        <table className={TABLE} aria-label={t('preview')}>
          <thead>
            <tr className="bg-surface-2">
              <th scope="col" className={`${HEAD} text-left`}>
                {t('no')}
              </th>
              <th scope="col" className={`${HEAD} text-left`}>
                {t('month')}
              </th>
              <th scope="col" className={`${HEAD} text-right`}>
                {t('amount')}
              </th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.no} className="border-t border-border" data-testid="preview-row">
                <td className="px-3 py-2 num">{l.no}</td>
                <td className="px-3 py-2">{monthText(l.dueMonth)}</td>
                <td className="px-3 py-2 text-right num">{money(l.amountPaise)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
