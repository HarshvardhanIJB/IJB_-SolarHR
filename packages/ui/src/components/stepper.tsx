'use client';

import { Check } from 'lucide-react';
import { m } from 'motion/react';
import type { ReactNode } from 'react';
import { cn } from '../lib/cn';
import { usePreset } from '../motion/provider';
import { useUiT } from '../i18n/use-ui-t';

export interface StepDef {
  id: string;
  label: ReactNode;
  description?: ReactNode;
}

export interface StepperProps {
  steps: StepDef[];
  current: number;
  /** Allow jumping back to completed steps. */
  onStepClick?: (index: number) => void;
  orientation?: 'horizontal' | 'vertical';
  className?: string | undefined;
  label: string;
}

/** Wizard stepper: done ✓, current, upcoming. Completed steps are revisitable. */
export function Stepper({
  steps,
  current,
  onStepClick,
  orientation = 'horizontal',
  className,
  label,
}: StepperProps) {
  const spring = usePreset('smooth');
  const t = useUiT();
  const vertical = orientation === 'vertical';
  const currentLabel = steps[current]?.label;
  return (
    <nav aria-label={label} className={className}>
      <ol className={cn('flex', vertical ? 'flex-col gap-1' : 'items-center gap-2')}>
        {steps.map((s, i) => {
          const done = i < current;
          const active = i === current;
          const clickable = done && !!onStepClick;
          const content = (
            <>
              <span
                className={cn(
                  'relative grid size-6 shrink-0 place-items-center rounded-full text-caption transition-colors duration-200',
                  done && 'bg-primary-fill text-on-primary',
                  active && 'bg-signal text-on-signal',
                  !done && !active && 'border border-border-strong text-text-2',
                )}
              >
                {done ? (
                  <Check aria-hidden="true" className="size-3.5" strokeWidth={3} />
                ) : (
                  <span className="num">{i + 1}</span>
                )}
              </span>
              {/* On narrow screens only the current step keeps its name in view. */}
              <span
                className={cn(
                  'min-w-0 text-left',
                  !vertical && !active && 'sr-only lg:not-sr-only',
                )}
              >
                <span
                  className={cn(
                    'block truncate text-callout',
                    active ? 'font-semibold text-text' : 'text-text-2',
                  )}
                >
                  {s.label}
                </span>
                {!active && (
                  <span className="sr-only">
                    {done ? t('stepper.done') : t('stepper.upcoming')}
                  </span>
                )}
                {vertical && s.description && (
                  <span className="block text-caption text-text-2">{s.description}</span>
                )}
              </span>
            </>
          );
          return (
            <li
              key={s.id}
              className={cn(
                'flex min-w-0 items-center gap-2',
                !vertical && i < steps.length - 1 && 'flex-1',
              )}
              aria-current={active ? 'step' : undefined}
            >
              {clickable ? (
                <button
                  type="button"
                  onClick={() => onStepClick(i)}
                  className="flex min-w-0 items-center gap-2 rounded-control p-1 hover:bg-hover"
                >
                  {content}
                </button>
              ) : (
                <span className="flex min-w-0 items-center gap-2 p-1">{content}</span>
              )}
              {!vertical && i < steps.length - 1 && (
                <span
                  aria-hidden="true"
                  className="relative h-0.5 min-w-4 flex-1 overflow-hidden rounded-full bg-border"
                >
                  <m.span
                    className="absolute inset-0 origin-left bg-primary-fill"
                    initial={false}
                    animate={{ scaleX: done ? 1 : 0 }}
                    transition={spring}
                  />
                </span>
              )}
            </li>
          );
        })}
      </ol>
      <p className="sr-only" aria-live="polite">
        {typeof currentLabel === 'string'
          ? t('stepper.position', {
              current: current + 1,
              total: steps.length,
              label: currentLabel,
            })
          : null}
      </p>
    </nav>
  );
}
