import { AlertTriangle, CheckCircle2, Circle, Clock, XCircle } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '../lib/cn';

export type Tone = 'neutral' | 'accent' | 'positive' | 'warning' | 'negative';

export type BadgeEmphasis = 'quiet' | 'wash';

const washClass: Record<Tone, string> = {
  neutral: 'bg-neutral-wash text-text-2',
  accent: 'bg-accent-wash text-accent-ink',
  positive: 'bg-positive-wash text-positive-ink',
  warning: 'bg-warning-wash text-warning-ink',
  negative: 'bg-negative-wash text-negative-ink',
};

const quietClass: Record<Tone, string> = {
  neutral: 'text-text-2',
  accent: 'text-accent-ink',
  positive: 'text-positive-ink',
  warning: 'text-warning-ink',
  negative: 'text-negative-ink',
};

/** Colour marks the exception: a normal state is plain text, one that needs someone gets a fill. */
const defaultEmphasis: Record<Tone, BadgeEmphasis> = {
  neutral: 'quiet',
  positive: 'quiet',
  accent: 'wash',
  warning: 'wash',
  negative: 'wash',
};

const toneIcon: Record<Tone, ReactNode> = {
  neutral: <Circle aria-hidden="true" />,
  accent: <Clock aria-hidden="true" />,
  positive: <CheckCircle2 aria-hidden="true" />,
  warning: <AlertTriangle aria-hidden="true" />,
  negative: <XCircle aria-hidden="true" />,
};

export interface BadgeProps {
  /** `accent` reads as "waiting on someone". */
  tone?: Tone;
  /** Default by tone: neutral and positive are quiet (no fill); the others have a wash. */
  emphasis?: BadgeEmphasis;
  children: ReactNode;
  /** Status is never colour alone: an icon is shown by default. Pass false only if the label says it all. */
  icon?: ReactNode | false;
  className?: string | undefined;
}

/** Status badge: icon + label, with a fill only when the state needs attention. */
export function Badge({ tone = 'neutral', emphasis, children, icon, className }: BadgeProps) {
  const wash = (emphasis ?? defaultEmphasis[tone]) === 'wash';
  const glyph = icon === false ? null : (icon ?? toneIcon[tone]);
  return (
    <span
      className={cn(
        'inline-flex h-(--sh-pill) shrink-0 items-center gap-1 whitespace-nowrap text-caption [&_svg]:size-3.5',
        wash ? cn('rounded-[4px] px-[6px]', washClass[tone]) : quietClass[tone],
        className,
      )}
    >
      {glyph}
      {children}
    </span>
  );
}

/** Small count bubble (sidebar, tabs, columns). `accent` is the signal colour: these need you. */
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
        'num inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-1.5 text-caption',
        tone === 'neutral' && 'bg-surface-2 text-text-2',
        tone === 'accent' && 'bg-signal text-on-signal',
        tone === 'negative' && 'bg-negative-fill text-on-negative',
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
        'num inline-flex h-[20px] shrink-0 items-center rounded-[4px] border border-border-strong px-1.5 text-caption text-text-2',
        className,
      )}
    >
      {grade}
    </span>
  );
}
