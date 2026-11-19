'use client';

import { Card } from '@solarhr/ui';
import { BarChart, DonutChart, FunnelChart, LineChart } from '@solarhr/ui/charts';
import { useTranslations } from 'next-intl';

export function ChartsGroup() {
  const t = useTranslations('showcase.g.charts');
  const months = ['jun', 'jul', 'aug', 'sep', 'oct', 'nov'] as const;
  const headcount = months.map((m, i) => ({
    month: t(`m.${m}`),
    headcount: [31, 32, 33, 34, 35, 37][i] ?? 0,
    vacancies: [18, 17, 17, 16, 15, 14][i] ?? 0,
  }));
  const cost = months.map((m, i) => ({
    month: t(`m.${m}`),
    projects: [14.2, 14.8, 15.1, 15.6, 16.2, 16.9][i] ?? 0,
    engineering: [8.1, 8.1, 8.4, 8.6, 8.6, 9.1][i] ?? 0,
    corporate: [12.4, 12.5, 12.5, 12.9, 13.1, 13.4][i] ?? 0,
  }));
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card padding="lg">
        <LineChart
          title={t('line.title')}
          description={t('line.description')}
          data={headcount}
          x="month"
          series={[
            { key: 'headcount', label: t('line.headcount') },
            { key: 'vacancies', label: t('line.vacancies') },
          ]}
        />
      </Card>
      <Card padding="lg">
        <BarChart
          title={t('bar.title')}
          description={t('bar.description')}
          data={cost}
          x="month"
          format={(n) => `₹${n}L`}
          series={[
            { key: 'projects', label: t('bar.projects') },
            { key: 'engineering', label: t('bar.engineering') },
            { key: 'corporate', label: t('bar.corporate') },
          ]}
        />
      </Card>
      <Card padding="lg">
        <DonutChart
          title={t('donut.title')}
          description={t('donut.description')}
          centerValue="51"
          centerLabel={t('donut.positions')}
          data={[
            { key: 'filled', label: t('donut.filled'), value: 37 },
            { key: 'vacant', label: t('donut.vacant'), value: 10 },
            { key: 'offer', label: t('donut.offer'), value: 4 },
          ]}
        />
      </Card>
      <Card padding="lg">
        <FunnelChart
          title={t('funnel.title')}
          description={t('funnel.description')}
          conversionLabel={(p) => t('funnel.moveOn', { pct: p })}
          stages={[
            { key: 'applied', label: t('funnel.applied'), value: 148 },
            { key: 'screened', label: t('funnel.screened'), value: 62 },
            { key: 'interviewed', label: t('funnel.interviewed'), value: 24 },
            { key: 'offered', label: t('funnel.offered'), value: 6 },
            { key: 'joined', label: t('funnel.joined'), value: 4 },
          ]}
        />
      </Card>
    </div>
  );
}
