'use client';

import { Button, toast } from '@solarhr/ui';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { trpc } from '../../trpc/client';
import { downloadWorkbook } from '../hiring/pipeline-hooks';
import {
  AcceptanceBreakdown,
  ConversionBreakdown,
  CostBreakdown,
  SourceBreakdown,
  TimeBreakdown,
} from './breakdowns';
import { RecordedCosts } from './costs';
import { AnalyticsFrame } from './frame';
import { ANALYTICS_PATH, useAnalyticsErrorText, useAnalyticsFilter, type Measure } from './hooks';
import { FigureList } from './list';

/** The list shown before a figure is chosen. */
const FIRST_PICK: Record<Measure, string> = {
  'time-to-fill': 'timeToFill',
  conversion: 'stage:new:entered',
  sources: 'hired:received',
  acceptance: 'acceptance:decided',
  cost: 'cost',
};

const BREAKDOWNS = {
  'time-to-fill': TimeBreakdown,
  conversion: ConversionBreakdown,
  sources: SourceBreakdown,
  acceptance: AcceptanceBreakdown,
  cost: CostBreakdown,
} as const;

/** One measure: its breakdown, and the rows behind whichever figure is chosen. */
export function AnalyticsDetail({ measure }: { measure: Measure }) {
  const t = useTranslations('analytics');
  const errorText = useAnalyticsErrorText();
  const { filter, change, href, pick } = useAnalyticsFilter();
  const chosen = pick ?? FIRST_PICK[measure];
  const path = `${ANALYTICS_PATH}/${measure}`;
  const exportList = trpc.hiringAnalytics.export.useMutation({
    onSuccess: ({ fileBase64 }) =>
      downloadWorkbook(`hiring-${measure}-${filter.from}-${filter.to}.xlsx`, fileBase64),
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const Breakdown = BREAKDOWNS[measure];
  return (
    <AnalyticsFrame
      title={t(`measures.${measure}`)}
      filter={filter}
      onChange={change}
      how={[measure]}
      actions={
        <div className="flex flex-wrap gap-2">
          <Button asChild>
            <Link href={href(ANALYTICS_PATH)}>{t('back')}</Link>
          </Button>
          <Button
            loading={exportList.isPending}
            onClick={() => exportList.mutate({ ...filter, pick: chosen })}
          >
            {t('export')}
          </Button>
        </div>
      }
    >
      {(report) => (
        <>
          <Breakdown report={report} picks={{ to: (p) => href(path, p), chosen }} />
          <FigureList report={report} pick={chosen} />
          {measure === 'cost' && <RecordedCosts filter={filter} />}
        </>
      )}
    </AnalyticsFrame>
  );
}
