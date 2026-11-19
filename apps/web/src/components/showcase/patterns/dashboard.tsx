'use client';

import {
  Avatar,
  Button,
  Card,
  CardHeader,
  Page,
  PageHeader,
  Sparkline,
  StatTile,
  Tile,
  TileGrid,
  formatMoney,
} from '@solarhr/ui';
import { FunnelChart, LineChart } from '@solarhr/ui/charts';
import { Download } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { people } from '../data/org';
import { payrollRun } from '../data/payroll';

export function DashboardPattern() {
  const t = useTranslations('showcase.pat.dashboard');
  const tc = useTranslations('showcase.g.charts');
  const months = ['jun', 'jul', 'aug', 'sep', 'oct', 'nov'] as const;
  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={<Button leading={<Download />}>{t('export')}</Button>}
      />
      <TileGrid>
        <StatTile
          label={t('headcount')}
          value={37}
          delta={0.028}
          deltaLabel={t('vsOct')}
          href="/showcase/patterns/collection"
          visual={<Sparkline values={[31, 32, 33, 34, 35, 37]} />}
        />
        <StatTile
          label={t('vacancies')}
          value={14}
          delta={-0.067}
          deltaLabel={t('vsOct')}
          invertDelta
          href="/showcase/screens/org-chart"
          visual={<Sparkline values={[18, 17, 17, 16, 15, 14]} tone="positive" />}
        />
        <StatTile
          label={t('payroll')}
          value={payrollRun.net}
          format={(n) => formatMoney(BigInt(Math.round(Number(n))), { compact: true })}
          delta={0.03}
          deltaLabel={t('vsOct')}
          invertDelta
          href="/showcase/screens/payroll"
        />
        <StatTile
          label={t('timeToHire')}
          value={34}
          format={(n) => t('days', { count: Math.round(Number(n)) })}
          delta={-0.1}
          deltaLabel={t('vsQ2')}
          invertDelta
          href="/showcase/screens/pipeline"
        />
        <Tile span={2} rows={2}>
          <Card padding="lg" className="h-full">
            <LineChart
              title={tc('line.title')}
              description={tc('line.description')}
              height={300}
              data={months.map((m, i) => ({
                month: tc(`m.${m}`),
                headcount: [31, 32, 33, 34, 35, 37][i] ?? 0,
                vacancies: [18, 17, 17, 16, 15, 14][i] ?? 0,
              }))}
              x="month"
              series={[
                { key: 'headcount', label: tc('line.headcount') },
                { key: 'vacancies', label: tc('line.vacancies') },
              ]}
            />
          </Card>
        </Tile>
        <Tile span={2}>
          <Card padding="lg">
            <FunnelChart
              title={tc('funnel.title')}
              description={tc('funnel.description')}
              conversionLabel={(p) => tc('funnel.moveOn', { pct: p })}
              stages={[
                { key: 'a', label: tc('funnel.applied'), value: 148 },
                { key: 's', label: tc('funnel.screened'), value: 62 },
                { key: 'i', label: tc('funnel.interviewed'), value: 24 },
                { key: 'o', label: tc('funnel.offered'), value: 6 },
              ]}
            />
          </Card>
        </Tile>
        <Tile span={2}>
          <Card padding="lg">
            <CardHeader title={t('anniversaries')} subtitle={t('thisWeek')} />
            <ul className="flex flex-col gap-3">
              {people.slice(10, 13).map((p, i) => (
                <li key={p.id} className="flex items-center gap-3">
                  <Avatar name={p.name} size="sm" decorative />
                  <span className="min-w-0 flex-1 truncate text-body">{p.name}</span>
                  <span className="num text-callout text-text-2">
                    {t('years', { count: i + 3 })}
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        </Tile>
      </TileGrid>
    </Page>
  );
}
