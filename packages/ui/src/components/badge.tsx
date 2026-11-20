import { AlertTriangle, CheckCircle2, Circle, Clock, XCircle } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '../lib/cn';

export type Tone = 'neutral' | 'accent' | 'positive' | 'warning' | 'negative';

const toneClass: Record<Tone, string> = {
  neutral: 'bg-neutral-wash text-text-2',
  accent: 'bg-accent-wash text-accent-ink',
  positive: 'bg-positive-wash text-positive-ink',
  warning: 'bg-warning-wash text-warning-ink',
  negative: 'bg-negative-wash text-negative-ink',
};

const toneIcon: Record<Tone, ReactNode> = {
  neutral: <Circle aria-hidden="true" />,
  accent: <Clock aria-hidden="true" />,
  positive: <CheckCircle2 aria-hidden="true" />,
  warning: <AlertTriangle aria-hidden="true" />,
  negative: <XCircle aria-hidden="true" />,
};

export interface BadgeProps {
  tone?: Tone;
  children: ReactNode;
  /** Status is never colour alone: an icon is shown by default. Pass false only if the label says it all. */
  icon?: ReactNode | false;
  className?: string | undefined;
}

/** Status badge: colour + icon + label. */
export function Badge({ tone = 'neutral', children, icon, className }: BadgeProps) {
  const glyph = icon === false ? null : (icon ?? toneIcon[tone]);
  return (
    <span
      className={cn(
        'inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 text-caption [&_svg]:size-3.5',
        toneClass[tone],
        className,
      )}
    >
      {glyph}
      {children}
    </span>
  );
}

/** Small count bubble (sidebar, tabs, columns). */
export function CountBadge({
  count,
  tone = 'neutral',
  className,
  label,
}: {
  count: number;
  tone?: 'neutral' | 'accent' | 'negative';
  className?: string | undefined;
  label?: string;
}) {
  return (
    <span
      aria-label={label}
      className={cn(
        'num inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-caption',
        tone === 'neutral' && 'bg-surface-2 text-text-2',
        tone === 'accent' && 'bg-accent-fill text-on-accent',
        tone === 'negative' && 'bg-negative-fill text-on-accent',
        className,
      )}
    >
      {count > 99 ? '99+' : count}
    </span>
  );
}

/** Grade pill: C-Suite, L1 … L9. Neutral, outlined; the grade is identity, not status. */
export function GradePill({ grade, className }: { grade: string; className?: string | undefined }) {
  return (
    <span
      className={cn(
        'num inline-flex h-5 shrink-0 items-center rounded-full border border-border-strong px-1.5 text-caption text-text-2',
        className,
      )}
    >
      {grade}
    </span>
  );
}
