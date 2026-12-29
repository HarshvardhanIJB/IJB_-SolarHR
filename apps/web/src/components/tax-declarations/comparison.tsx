'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useMoney } from '../loans/hooks';
import { monthLabel, useTaxError, type Comparison, type Regime } from './hooks';

type Ok = Extract<Comparison, { status: 'ok' }>;

/**
 * The two regimes side by side and what will be deducted each month, all from the payroll
 * calculation. Where unverified amounts stop counting inside the year, the rise is said first.
 */
export function RegimeComparison({
  taxYear,
  basis,
}: {
  taxYear: string;
  basis: 'draft' | 'submitted';
}) {
  const t = useTranslations('taxDeclarations.compare');
  const tm = useTranslations('taxDeclarations.mine');
  const fail = useTaxError();
  const money = useMoney();
  const query = trpc.taxDeclarations.compare.useQuery({ taxYear, basis }, { retry: false });

  if (query.isLoading) return <Skeleton className="h-48 w-full" aria-label={t('loading')} />;
  if (query.isLoadingError) return <LoadError query={query} title={fail(query.error)} />;
  const data = query.data;
  if (!data) return null;
  if (data.status === 'not_in_payroll') return <Banner tone="info" title={t('notInPayroll')} />;
  if (data.status === 'cannot_compute') return <Banner tone="warning" title={t('cannotCompute')} />;

  return (
    <div className="flex flex-col gap-4" data-testid="tax-comparison">
      {data.earlierMissing && <Banner tone="info" title={t('earlierMissing')} />}
      {data.rentMonthsWithoutPay > 0 && (
        <Banner tone="warning" title={t('rentWithoutPayTitle')}>
          <span data-testid="tax-rent-without-pay">
            {t('rentWithoutPay', { count: data.rentMonthsWithoutPay })}
          </span>
        </Banner>
      )}
      {data.recovery && (
        <Banner
          tone="warning"
          title={tm('recoveryTitle', { month: monthLabel(data.recovery.fromMonth) })}
        >
          <span data-testid="tax-recovery">
            {tm('recoveryText', {
              before: money(data.recovery.before),
              after: money(data.recovery.after),
            })}
          </span>
        </Banner>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        {(['new', 'old'] as const).map((regime) => (
          <Side key={regime} regime={regime} data={data} />
        ))}
      </div>
      <Months data={data} />
    </div>
  );
}

function Side({ regime, data }: { regime: Regime; data: Ok }) {
  const t = useTranslations('taxDeclarations.compare');
  const tr = useTranslations('taxDeclarations.regime');
  const money = useMoney();
  const [open, setOpen] = useState(false);
  const side = data[regime];
  const id = `tax-lines-${regime}`;
  return (
    <Card padding="md" data-testid={`side-${regime}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-headline">{tr(regime)}</h3>
        <div className="flex flex-wrap gap-1.5">
          {data.applied === regime && <Badge tone="accent">{t('applied')}</Badge>}
          {data.lower === regime && (
            <Badge tone="positive">{t('lower', { amount: money(data.difference) })}</Badge>
          )}
          {data.lower === 'equal' && <Badge>{t('same')}</Badge>}
        </div>
      </div>
      <dl className="mt-3 flex flex-col gap-1.5 text-callout">
        <div className="flex justify-between gap-3">
          <dt className="text-text-2">{t('annual')}</dt>
          <dd className="num text-headline" data-testid={`annual-${regime}`}>
            {money(side.annualTax)}
          </dd>
        </div>
        {side.nextMonth !== null && (
          <div className="flex justify-between gap-3">
            <dt className="text-text-2">{t('next')}</dt>
            <dd className="num" data-testid={`next-${regime}`}>
              {money(side.nextMonth)}
            </dd>
          </div>
        )}
        <div className="flex justify-between gap-3">
          <dt className="text-text-2">{t('total')}</dt>
          <dd className="num" data-testid={`total-${regime}`}>
            {money(side.yearTotal)}
          </dd>
        </div>
      </dl>
      <div className="mt-2">
        <Button
          variant="link"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
        >
          {t('lines')}
        </Button>
      </div>
      {open && (
        <dl id={id} className="mt-2 flex flex-col gap-1 border-t border-border pt-2 text-callout">
          {side.lines.map((line) => (
            <div key={line.key} className="flex justify-between gap-3" data-line={line.key}>
              <dt className="min-w-0 text-text-2">
                {line.label}
                {line.section && <span className="text-text-2"> · {line.section}</span>}
              </dt>
              <dd className="num shrink-0">{money(line.amount)}</dd>
            </div>
          ))}
        </dl>
      )}
    </Card>
  );
}

function Months({ data }: { data: Ok }) {
  const t = useTranslations('taxDeclarations.compare');
  const money = useMoney();
  const months = data[data.applied].months;
  return (
    <Card padding="md" data-testid="tax-months">
      <h3 className="text-headline">{t('months')}</h3>
      <Table label={t('months')} bordered={false} className="-mx-4 mt-2 max-w-none">
        <TableHead>
          <TableRow>
            <TableHeaderCell>{t('month')}</TableHeaderCell>
            <TableHeaderCell align="right">{t('tax')}</TableHeaderCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {months.map((m) => (
            <TableRow key={m.month} data-month={m.month}>
              <TableCell className="whitespace-normal">
                {monthLabel(m.month)}
                <span className="ml-2 text-caption text-text-2">
                  {m.actual ? t('deducted') : t('expected')}
                  {m.proofsOnly && !m.actual && ` · ${t('verifiedOnly')}`}
                </span>
              </TableCell>
              <TableCell align="right">{money(m.tds)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Card>
  );
}
