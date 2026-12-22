'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  Page,
  PageHeader,
  SegmentedControl,
  Skeleton,
  StatTile,
  Tile,
  TileGrid,
  formatMoney,
} from '@solarhr/ui';
import { dayFirst } from '@solarhr/module-expenses/client';
import { BarChart } from '@solarhr/ui/charts';
import { ClipboardCheck, Settings2, Wallet, ListChecks } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useDay, useErrorText, useExpenseAccess, useMoney } from './hooks';

type Preset = 'month' | 'quarter' | 'year';

/** First day of the financial year (April) a date is in, by text only. */
const yearStart = (today: string): string => {
  const [y, m] = today.split('-').map(Number) as [number, number];
  return `${m >= 4 ? y : y - 1}-04-01`;
};
const monthsBack = (today: string, n: number): string => {
  const [y, m] = today.split('-').map(Number) as [number, number];
  const total = y * 12 + (m - 1) - n;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}-01`;
};
const rangeOf = (today: string, preset: Preset) => ({
  from:
    preset === 'month'
      ? `${today.slice(0, 7)}-01`
      : preset === 'quarter'
        ? monthsBack(today, 2)
        : yearStart(today),
  to: today,
});

const rupees = (paise: string): number => Number(BigInt(paise) / 100n);

/**
 * Spend and ageing (EXP-11): what was paid by category, department and month, and what is waiting
 * by stage and age. Figures for groups; nothing here lists one person's claims.
 */
export function DashboardPage() {
  const t = useTranslations('expenses.dashboard');
  const errorText = useErrorText();
  const money = useMoney();
  const day = useDay();
  const access = useExpenseAccess();
  const todayQuery = trpc.expenses.claims.today.useQuery(undefined, { retry: false });
  const today = todayQuery.data?.today ?? '';
  const [preset, setPreset] = useState<Preset>('year');
  const range = today ? rangeOf(today, preset) : null;
  const report = trpc.expenses.spend.report.useQuery(range!, {
    enabled: Boolean(range) && access.spend,
    retry: false,
  });
  const data = report.data;
  const categories = useMemo(
    () => (data?.byCategory ?? []).map((c) => ({ name: c.name, amount: rupees(c.amountPaise) })),
    [data],
  );
  const months = useMemo(
    () =>
      (data?.byMonth ?? []).map((m) => ({
        month: dayFirst(`${m.month}-01`).slice(2),
        amount: rupees(m.amountPaise),
      })),
    [data],
  );
  const links = [
    access.verify && {
      href: '/staff/expenses/verify',
      icon: <ClipboardCheck />,
      label: t('linkVerify'),
    },
    access.pay && { href: '/staff/expenses/payments', icon: <Wallet />, label: t('linkPayments') },
    access.read && { href: '/staff/expenses/claims', icon: <ListChecks />, label: t('linkClaims') },
    access.settings && {
      href: '/staff/expenses/settings',
      icon: <Settings2 />,
      label: t('linkSettings'),
    },
  ].filter(Boolean) as { href: string; icon: React.ReactNode; label: string }[];

  return (
    <Page width="full">
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          <div className="flex flex-wrap gap-2">
            {links.map((l) => (
              <Button key={l.href} asChild leading={l.icon}>
                <Link href={l.href}>{l.label}</Link>
              </Button>
            ))}
          </div>
        }
      />
      {!access.spend && access.ready && <Banner tone="info" title={t('noRight')} />}
      {todayQuery.isError && <LoadError query={todayQuery} title={errorText(todayQuery.error)} />}
      {report.isError && <LoadError query={report} title={errorText(report.error)} />}
      {access.spend && (
        <div className="mb-6 flex flex-wrap items-center gap-3">
          <SegmentedControl
            aria-label={t('period')}
            value={preset}
            onValueChange={setPreset}
            options={[
              { value: 'month', label: t('month') },
              { value: 'quarter', label: t('quarter') },
              { value: 'year', label: t('year') },
            ]}
          />
          {range && (
            <span className="text-callout text-text-2" data-testid="dashboard-range">
              {day(range.from)} – {day(range.to)}
            </span>
          )}
        </div>
      )}
      {report.isLoading && <Skeleton className="h-64" rounded="card" />}
      {data && (
        <div className="flex flex-col gap-6" data-testid="dashboard">
          {data.emergencyOpen.count > 0 && (
            <Banner tone="warning" title={t('emergencyOpen', { count: data.emergencyOpen.count })}>
              {t('emergencyOpenText', { days: data.emergencyOpen.oldestDays })}
            </Banner>
          )}
          <TileGrid>
            <Tile>
              <div data-testid="tile-paid-total">
                <StatTile
                  label={t('paidTotal')}
                  value={BigInt(data.paid.totalPaise)}
                  format={(n) => formatMoney(BigInt(n), { paise: 'always' })}
                  hint={t('paidCount', { count: data.paid.count })}
                />
              </div>
            </Tile>
            <Tile>
              <div data-testid="tile-salary">
                <StatTile
                  label={t('withSalary')}
                  value={BigInt(data.paid.salaryPaise)}
                  format={(n) => formatMoney(BigInt(n), { paise: 'always' })}
                />
              </div>
            </Tile>
            <Tile>
              <div data-testid="tile-separate">
                <StatTile
                  label={t('separately')}
                  value={BigInt(data.paid.separatePaise)}
                  format={(n) => formatMoney(BigInt(n), { paise: 'always' })}
                />
              </div>
            </Tile>
            <Tile>
              <div data-testid="tile-taxable">
                <StatTile
                  label={t('taxable')}
                  value={BigInt(data.paid.taxablePaise)}
                  format={(n) => formatMoney(BigInt(n), { paise: 'always' })}
                  hint={t('taxableHint')}
                />
              </div>
            </Tile>
            <Tile span={2}>
              <BarChart
                title={t('byMonth')}
                data={months}
                x="month"
                series={[{ key: 'amount', label: t('amount') }]}
                format={(n) => formatMoney(BigInt(Math.round(n)) * 100n, { paise: 'never' })}
              />
            </Tile>
            <Tile span={2}>
              <BarChart
                title={t('byCategory')}
                data={categories}
                x="name"
                series={[{ key: 'amount', label: t('amount') }]}
                format={(n) => formatMoney(BigInt(Math.round(n)) * 100n, { paise: 'never' })}
              />
            </Tile>
          </TileGrid>
          <div className="grid gap-6 lg:grid-cols-2">
            <Card padding="md">
              <h2 className="mb-3 text-headline">{t('categoryTable')}</h2>
              <table className="w-full text-callout" data-testid="category-table">
                <thead>
                  <tr className="text-left text-text-2">
                    <th scope="col" className="pb-2 font-normal">
                      {t('category')}
                    </th>
                    <th scope="col" className="pb-2 text-right font-normal">
                      {t('claims')}
                    </th>
                    <th scope="col" className="pb-2 text-right font-normal">
                      {t('amount')}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {data.byCategory.map((c) => (
                    <tr key={c.code} className="border-t border-border">
                      <td className="py-1.5">{c.name}</td>
                      <td className="num py-1.5 text-right">{c.count}</td>
                      <td className="num py-1.5 text-right">{money(c.amountPaise)}</td>
                    </tr>
                  ))}
                  {data.byCategory.length === 0 && (
                    <tr>
                      <td colSpan={3} className="py-3 text-text-2">
                        {t('nothingPaid')}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </Card>
            <Card padding="md">
              <h2 className="mb-3 text-headline">{t('departmentTable')}</h2>
              <table className="w-full text-callout" data-testid="department-table">
                <thead>
                  <tr className="text-left text-text-2">
                    <th scope="col" className="pb-2 font-normal">
                      {t('department')}
                    </th>
                    <th scope="col" className="pb-2 text-right font-normal">
                      {t('claims')}
                    </th>
                    <th scope="col" className="pb-2 text-right font-normal">
                      {t('amount')}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {data.byDepartment.map((d) => (
                    <tr key={d.id ?? 'none'} className="border-t border-border">
                      <td className="py-1.5">{d.name || t('noDepartment')}</td>
                      <td className="num py-1.5 text-right">{d.count}</td>
                      <td className="num py-1.5 text-right">{money(d.amountPaise)}</td>
                    </tr>
                  ))}
                  {data.byDepartment.length === 0 && (
                    <tr>
                      <td colSpan={3} className="py-3 text-text-2">
                        {t('nothingPaid')}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </Card>
          </div>
          <Card padding="md">
            <h2 className="text-headline">{t('ageing')}</h2>
            <p className="mb-3 text-callout text-text-2">{t('ageingText')}</p>
            <div
              className="relative overflow-x-auto"
              role="region"
              aria-label={t('ageing')}
              tabIndex={0}
            >
              <table className="w-full min-w-[520px] text-callout" data-testid="ageing-table">
                <thead>
                  <tr className="text-left text-text-2">
                    <th scope="col" className="pb-2 font-normal">
                      {t('stage')}
                    </th>
                    {data.pending[0]!.buckets.map((b) => (
                      <th key={b.bucket} scope="col" className="pb-2 text-right font-normal">
                        {t('days', { range: b.bucket })}
                      </th>
                    ))}
                    <th scope="col" className="pb-2 text-right font-normal">
                      {t('total')}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {data.pending.map((row) => (
                    <tr
                      key={row.stage}
                      className="border-t border-border"
                      data-testid="ageing-row"
                      data-stage={row.stage}
                    >
                      <th scope="row" className="py-1.5 text-left font-normal">
                        {t(`stage_${row.stage}` as never)}
                      </th>
                      {row.buckets.map((b) => (
                        <td key={b.bucket} className="num py-1.5 text-right" data-bucket={b.bucket}>
                          {b.count > 0 ? (
                            <>
                              {b.count}
                              <span className="block text-caption text-text-2">
                                {money(b.amountPaise)}
                              </span>
                            </>
                          ) : (
                            <span className="text-text-3">0</span>
                          )}
                        </td>
                      ))}
                      <td className="num py-1.5 text-right">
                        {row.count}
                        <span className="block text-caption text-text-2">
                          {money(row.amountPaise)}
                        </span>
                        {row.oldestDays > 14 && (
                          <Badge tone="warning" icon={false}>
                            {t('oldest', { days: row.oldestDays })}
                          </Badge>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      )}
    </Page>
  );
}
