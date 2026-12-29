'use client';

import { animate, m, useMotionValue, useTransform } from 'motion/react';
import { useRef, type ReactNode } from 'react';
import { cn } from '../lib/cn';
import { springs } from '../motion/presets';

export interface SwipeAction {
  label: string;
  icon: ReactNode;
  tone?: 'accent' | 'positive' | 'negative' | 'neutral';
  onAction: () => void;
}

const toneBg = {
  accent: 'bg-primary-fill text-on-primary',
  positive: 'bg-positive text-surface',
  negative: 'bg-negative-fill text-on-negative',
  neutral: 'bg-text-2 text-surface',
};

/**
 * Phone row with swipe actions (swipe left to reveal). Actions are also reachable without swiping:
 * they are real buttons in the tab order, revealed on focus.
 */
export function SwipeRow({
  children,
  actions,
  className,
  label,
}: {
  children: ReactNode;
  actions: SwipeAction[];
  className?: string | undefined;
  /** Names the row, so its actions are not heard out of context. */
  label?: string | undefined;
}) {
  const x = useMotionValue(0);
  const width = actions.length * 76;
  const opacity = useTransform(x, [-width, -24, 0], [1, 0.6, 0]);
  const ref = useRef<HTMLDivElement>(null);
  const settle = (to: number) => animate(x, to, springs.smooth);
  return (
    <div ref={ref} className={cn('relative overflow-hidden', className)}>
      <m.div
        style={{ opacity }}
        className="absolute inset-y-0 right-0 flex"
        onFocusCapture={() => settle(-width)}
        onBlurCapture={() => settle(0)}
        {...(label ? { role: 'group', 'aria-label': label } : {})}
      >
        {actions.map((a) => (
          <button
            key={a.label}
            type="button"
            onClick={() => {
              a.onAction();
              settle(0);
            }}
            className={cn(
              'flex w-[76px] flex-col items-center justify-center gap-1 text-caption [&_svg]:size-5',
              toneBg[a.tone ?? 'neutral'],
            )}
          >
            {a.icon}
            {a.label}
          </button>
        ))}
      </m.div>
      <m.div
        style={{ x }}
        drag="x"
        dragDirectionLock
        dragConstraints={{ left: -width, right: 0 }}
        dragElastic={{ left: 0.15, right: 0 }}
        onDragEnd={(_, info) =>
          settle(info.offset.x < -width / 2 || info.velocity.x < -400 ? -width : 0)
        }
        className="relative bg-surface"
      >
        {children}
      </m.div>
    </div>
  );
}
