'use client';

import { useTranslations } from 'next-intl';
import { lineKeyOf } from '@solarhr/module-offers/client';
import { loose, rupees } from './hooks';

export interface BreakdownLines {
  lines: {
    code: string;
    label: string;
    section: string;
    effect: 'earning' | 'deduction' | 'employer';
    amount: string;
  }[];
  totals: { gross: string; deductions: string; net: string; employer: string; cost: string };
}

const GROUPS = [
  { effect: 'earning', total: 'gross', totalKey: 'gross' },
  { effect: 'deduction', total: 'deductions', totalKey: 'deductions' },
  { effect: 'employer', total: 'employer', totalKey: 'employer' },
] as const;

/** The worked monthly breakdown as the payroll engine produced it: earnings, deductions, employer cost. */
export function BreakdownTable({ data, testId }: { data: BreakdownLines; testId?: string }) {
  const t = useTranslations('offers.breakdown');
  const tl = loose(useTranslations('offers.breakdown.lines'));
  /** A structure's own label as it is; an engine line by its key; a line with no name as neutral text, never the key. */
  const nameOf = (line: { label: string }) => {
    const key = lineKeyOf(line.label);
    if (key === null) return line.label;
    return tl.has(key) ? tl(key) : tl('other');
  };
  return (
    <div className="flex flex-col gap-5" data-testid={testId ?? 'offer-breakdown'}>
      {GROUPS.map((group) => {
        const lines = data.lines.filter(
          (l) => l.effect === group.effect && BigInt(l.amount) !== 0n,
        );
        if (lines.length === 0) return null;
        return (
          <section key={group.effect} aria-label={t(`groups.${group.effect}`)}>
            <h4 className="mb-1 text-callout font-medium text-text-2">
              {t(`groups.${group.effect}`)}
            </h4>
            <ul className="divide-y divide-border rounded-control border border-border">
              {lines.map((line) => (
                <li
                  key={line.code}
                  className="flex items-baseline justify-between gap-3 px-3 py-2"
                  data-testid={`line-${line.code}`}
                >
                  <span className="min-w-0 truncate">{nameOf(line)}</span>
                  <span className="num shrink-0">{rupees(line.amount)}</span>
                </li>
              ))}
              <li className="flex items-baseline justify-between gap-3 bg-surface-2 px-3 py-2 font-medium">
                <span>{t(`totals.${group.totalKey}`)}</span>
                <span className="num">{rupees(data.totals[group.total])}</span>
              </li>
            </ul>
          </section>
        );
      })}
      <div className="flex items-baseline justify-between gap-3 rounded-control bg-accent-soft px-3 py-3">
        <span className="text-body font-semibold text-accent-ink">{t('totals.net')}</span>
        <span className="num text-title-3 font-semibold text-accent-ink" data-testid="net-pay">
          {rupees(data.totals.net)}
        </span>
      </div>
      <p className="text-caption text-text-2">{t('note')}</p>
    </div>
  );
}
