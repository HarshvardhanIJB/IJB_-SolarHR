'use client';

import { Check } from 'lucide-react';
import { cn, m, usePreset } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { STAGES } from '@solarhr/module-payroll-run/client';
import type { RunDetail } from './hooks';

/**
 * The five stages of a run on one rail: prepare, cross-verify, approve, lock, pay. A finished stage
 * is a tick with the name of the person who did it; the current one pulses softly; the line between
 * them fills as the run moves on. Horizontal from a tablet up, a vertical list on a phone.
 */
export function StageRail({ run }: { run: Pick<RunDetail, 'stage' | 'status' | 'actors'> }) {
  const t = useTranslations('payrollRun.stage');
  const smooth = usePreset('smooth');
  const index = run.stage.index;
  const cancelled = run.status === 'cancelled';
  const who = [
    run.actors.preparedBy,
    run.actors.verifiedBy,
    run.actors.approvedBy,
    run.actors.lockedBy,
    run.actors.paidBy,
  ];
  const fill = Math.min(index, STAGES.length - 1) / (STAGES.length - 1);
  return (
    <nav aria-label={t('label')} data-testid="stage-rail" data-status={run.status}>
      <ol className="relative grid gap-4 sm:grid-cols-5 sm:gap-2">
        <span
          aria-hidden="true"
          className="absolute left-[calc(10%+14px)] right-[calc(10%+14px)] top-[14px] hidden h-0.5 rounded-full bg-border sm:block"
        />
        <m.span
          aria-hidden="true"
          className="absolute left-[calc(10%+14px)] right-[calc(10%+14px)] top-[14px] hidden h-0.5 origin-left rounded-full bg-accent-fill sm:block"
          initial={false}
          animate={{ scaleX: cancelled ? 0 : fill }}
          transition={smooth}
        />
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
              className="relative flex items-center gap-3 sm:flex-col sm:gap-2 sm:text-center"
            >
              <span
                className={cn(
                  'relative z-10 grid size-7 shrink-0 place-items-center rounded-full text-caption',
                  done && 'bg-accent-fill text-on-accent',
                  current && 'bg-text text-bg',
                  !done && !current && 'border border-border-strong bg-surface text-text-2',
                )}
              >
                {done ? (
                  <Check aria-hidden="true" className="size-3.5" strokeWidth={3} />
                ) : (
                  <span className="num">{i + 1}</span>
                )}
                {current && (
                  <m.span
                    aria-hidden="true"
                    className="absolute -inset-1 rounded-full ring-2 ring-accent"
                    initial={{ scale: 0.6, opacity: 0 }}
                    animate={{ scale: 1, opacity: 1 }}
                    transition={smooth}
                  />
                )}
              </span>
              <span className="min-w-0">
                <span
                  className={cn(
                    'block text-callout',
                    current ? 'font-semibold text-text' : done ? 'text-text' : 'text-text-2',
                  )}
                >
                  {t(stage)}
                </span>
                <span className="block min-h-4 truncate text-caption text-text-2">
                  {name
                    ? t('by', { name })
                    : current
                      ? t('doing')
                      : done
                        ? t('done')
                        : t('waiting')}
                </span>
              </span>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
