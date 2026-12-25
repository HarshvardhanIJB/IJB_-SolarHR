'use client';

import { Button } from '@solarhr/ui';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import {
  AcceptanceBreakdown,
  ConversionBreakdown,
  CostBreakdown,
  SourceBreakdown,
  TimeBreakdown,
} from './breakdowns';
import { RecordedCosts } from './costs';
import { AnalyticsFrame } from './frame';
import { ANALYTICS_PATH, exportHref, useAnalyticsFilter, type Measure } from './hooks';
import { FigureList } from './list';
import { useDownload } from './use-download';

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
  const { filter, change, href, pick } = useAnalyticsFilter();
  const chosen = pick ?? FIRST_PICK[measure];
  const path = `${ANALYTICS_PATH}/${measure}`;
  const Breakdown = BREAKDOWNS[measure];
  const download = useDownload();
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
            loading={download.pending}
            onClick={() => void download.start(exportHref(filter, chosen))}
          >
            {t('export')}
          </Button>
        </div>
      }
    >
      {(report) => (
        <>
          <Breakdown report={report} picks={{ to: (p) => href(path, p), chosen }} />
          {/* A new figure or filter starts its list at page one. */}
          <FigureList key={`${chosen}:${JSON.stringify(filter)}`} filter={filter} pick={chosen} />
          {measure === 'cost' && <RecordedCosts filter={filter} />}
        </>
      )}
    </AnalyticsFrame>
  );
}
