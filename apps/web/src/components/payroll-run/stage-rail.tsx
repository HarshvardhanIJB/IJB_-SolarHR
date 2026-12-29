'use client';

import { Check, ChevronRight } from 'lucide-react';
import { cn } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { STAGES } from '@solarhr/module-payroll-run/client';
import type { RunDetail } from './hooks';

/**
 * The five stages of a run as one trail: prepare, cross-verify, approve, lock, pay. A finished stage is
 * a tick with the name of the person who did it; the current one carries the signal mark. One line that
 * wraps from a tablet up, one stage per line on a phone.
 */
export function StageRail({ run }: { run: Pick<RunDetail, 'stage' | 'status' | 'actors'> }) {
  const t = useTranslations('payrollRun.stage');
  const index = run.stage.index;
  const cancelled = run.status === 'cancelled';
  const who = [
    run.actors.preparedBy,
    run.actors.verifiedBy,
    run.actors.approvedBy,
    run.actors.lockedBy,
    run.actors.paidBy,
  ];
  return (
    <nav aria-label={t('label')} data-testid="stage-rail" data-status={run.status}>
      <ol className="flex flex-col gap-1.5 text-callout sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-2 sm:gap-y-1">
        {STAGES.map((stage, i) => {
          const done = !cancelled && i < index;
          const current = !cancelled && i === index && run.status !== 'paid';
          const name = who[i];
          return (
            <li
              key={stage}
              data-testid="stage"
              data-stage={stage}
              data-state={done ? 'done' : current ? 'current' : 'waiting'}
              aria-current={current ? 'step' : undefined}
              className="flex min-w-0 max-w-full items-center gap-1.5"
            >
              <span aria-hidden="true" className="grid size-[16px] shrink-0 place-items-center">
                {done ? (
                  <Check className="size-[14px] text-positive" strokeWidth={2.5} />
                ) : (
                  <span
                    className={cn(
                      'size-[8px] rounded-full',
                      current ? 'bg-signal' : 'border border-border-control',
                    )}
                  />
                )}
              </span>
              <span
                className={cn(
                  'whitespace-nowrap',
                  current ? 'font-semibold' : done ? 'font-medium' : 'text-text-2',
                )}
              >
                {t(stage)}
              </span>
              <span className="min-w-0 truncate text-text-2">
                {name ? t('by', { name }) : current ? t('doing') : done ? t('done') : t('waiting')}
              </span>
              {i < STAGES.length - 1 && (
                <ChevronRight
                  aria-hidden="true"
                  className="hidden size-[14px] shrink-0 text-text-2 sm:block"
                />
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
