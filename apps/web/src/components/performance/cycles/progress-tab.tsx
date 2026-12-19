'use client';

import { CYCLE_STAGES } from '@solarhr/module-performance/client';
import { Banner, Card, StatTile, Tile, TileGrid, Timeline, type TimelineItem } from '@solarhr/ui';
import { Check } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useDay, type CycleView } from '../hooks';
import { STAGE_FIELD } from './model';

/**
 * The Progress tab: how many people have done what, and the stages with their dates and the one
 * the dates say is current.
 */
export function ProgressTab({ cycle }: { cycle: CycleView }) {
  const t = useTranslations('performanceCycles.record');
  const stage = useTranslations('performance.common.stage');
  const day = useDay();
  const progress = cycle.progress;
  const running = cycle.status === 'open' || cycle.status === 'calibration';
  const finished = cycle.status === 'released' || cycle.status === 'closed';
  const currentIndex = CYCLE_STAGES.indexOf(cycle.stage);

  const items: TimelineItem[] = [
    {
      id: 'cutoff',
      title: t('cutoffEvent'),
      time: day(cycle.cutoffDate),
      ...(cycle.status === 'draft'
        ? {}
        : { tone: 'positive' as const, icon: <Check aria-hidden="true" /> }),
    },
    {
      id: 'goal-lock',
      title: t('goalLockEvent'),
      time: day(cycle.goalLockDate),
    },
    ...CYCLE_STAGES.map((id, index): TimelineItem => {
      const past = finished || (running && index < currentIndex);
      const current = running && index === currentIndex;
      return {
        id,
        title: stage(id),
        time: day(cycle[STAGE_FIELD[id]]),
        ...(past
          ? { tone: 'positive' as const, icon: <Check aria-hidden="true" /> }
          : current
            ? { tone: 'accent' as const, body: t('stageCurrent') }
            : {}),
      };
    }),
  ];

  return (
    <div className="flex flex-col gap-6" data-testid="progress-tab">
      {cycle.status === 'draft' && <Banner tone="info" title={t('draftNote')} />}

      {progress && (
        <>
          {progress.withoutManager > 0 && (
            <Banner tone="warning" title={t('noManagerBanner', { count: progress.withoutManager })}>
              {t('noManagerText')}
            </Banner>
          )}
          <TileGrid className="xl:grid-cols-3">
            <Tile>
              <div data-testid="tile-people">
                <StatTile
                  label={t('tilePeople')}
                  value={progress.people}
                  {...(progress.excluded > 0
                    ? { hint: t('excluded', { count: progress.excluded }) }
                    : {})}
                />
              </div>
            </Tile>
            <Tile>
              <div data-testid="tile-self">
                <StatTile
                  label={t('tileSelf')}
                  value={progress.selfSubmitted}
                  hint={t('ofPeople', { count: progress.people })}
                />
              </div>
            </Tile>
            <Tile>
              <div data-testid="tile-manager">
                <StatTile
                  label={t('tileManager')}
                  value={progress.managerSubmitted}
                  hint={t('ofPeople', { count: progress.people })}
                />
              </div>
            </Tile>
            <Tile>
              <div data-testid="tile-released">
                <StatTile
                  label={t('tileReleased')}
                  value={progress.released}
                  hint={t('ofPeople', { count: progress.people })}
                />
              </div>
            </Tile>
            <Tile>
              <div data-testid="tile-acknowledged">
                <StatTile
                  label={t('tileAcknowledged')}
                  value={progress.acknowledged}
                  hint={t('ofPeople', { count: progress.people })}
                />
              </div>
            </Tile>
            <Tile>
              <div data-testid="tile-no-manager">
                <StatTile label={t('tileNoManager')} value={progress.withoutManager} />
              </div>
            </Tile>
          </TileGrid>
        </>
      )}

      <Card padding="md" data-testid="stage-timeline">
        <h2 className="mb-4 text-headline">{t('stagesTitle')}</h2>
        <Timeline items={items} />
      </Card>
    </div>
  );
}
