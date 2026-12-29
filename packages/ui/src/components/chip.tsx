'use client';

import { Check, X } from 'lucide-react';
import type { ButtonHTMLAttributes, ReactElement, ReactNode } from 'react';
import { cn } from '../lib/cn';
import { useUiT } from '../i18n/use-ui-t';

export interface ChipProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onChange'> {
  selected?: boolean;
  onSelectedChange?: (selected: boolean) => void;
  /** Show a remove (×) affordance; called with no args. */
  onRemove?: () => void;
  icon?: ReactNode;
  count?: number;
  /** Wrap the main button, e.g. in a PopoverTrigger asChild (the remove button stays separate). */
  wrapButton?: (button: ReactElement) => ReactNode;
}

/** Filter chip: toggles a filter, or shows an applied filter with remove. */
export function Chip({
  wrapButton,
  selected = false,
  onSelectedChange,
  onRemove,
  icon,
  count,
  className,
  children,
  onClick,
  ...rest
}: ChipProps) {
  const t = useUiT();
  const main = (
    <button
      type="button"
      aria-pressed={onSelectedChange ? selected : undefined}
      onClick={(e) => {
        onClick?.(e);
        if (!e.defaultPrevented) onSelectedChange?.(!selected);
      }}
      className={cn(
        'inline-flex h-full items-center gap-1.5 rounded-control pl-3 focus-visible:outline-2 focus-visible:outline-focus [&_svg]:size-3.5',
        onRemove ? 'pr-1' : 'pr-3',
      )}
      {...rest}
    >
      {selected && !icon && !onRemove && <Check aria-hidden="true" strokeWidth={2.5} />}
      {icon}
      {children}
      {count !== undefined && <span className={cn('num', 'text-text-2')}>{count}</span>}
    </button>
  );
  return (
    <span
      className={cn(
        'inline-flex h-(--sh-control-sm) items-center rounded-control border text-callout transition-[background-color,border-color,transform] duration-150 active:scale-[0.97]',
        selected
          ? 'border-border-strong bg-surface-3 text-text'
          : 'border-border bg-surface text-text hover:border-border-strong',
        className,
      )}
    >
      {wrapButton ? wrapButton(main) : main}
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          aria-label={t('removeFilter')}
          className="mr-0.5 grid size-[24px] shrink-0 place-items-center rounded-xs hover:bg-hover focus-visible:outline-2 focus-visible:outline-focus [&_svg]:size-3.5"
        >
          <X aria-hidden="true" />
        </button>
      )}
    </span>
  );
}

export type TagTint = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;

const tintBg: Record<TagTint, string> = {
  1: 'bg-tint-1/12 text-text',
  2: 'bg-tint-2/12 text-text',
  3: 'bg-tint-3/14 text-text',
  4: 'bg-tint-4/14 text-text',
  5: 'bg-tint-5/16 text-text',
  6: 'bg-tint-6/12 text-text',
  7: 'bg-tint-7/12 text-text',
  8: 'bg-tint-8/16 text-text',
};
const tintDot: Record<TagTint, string> = {
  1: 'bg-tint-1',
  2: 'bg-tint-2',
  3: 'bg-tint-3',
  4: 'bg-tint-4',
  5: 'bg-tint-5',
  6: 'bg-tint-6',
  7: 'bg-tint-7',
  8: 'bg-tint-8',
};

/** Tag: a static label for categories (department, skill, source). Tinted for identity, not status. */
export function Tag({
  children,
  tint,
  className,
}: {
  children: ReactNode;
  tint?: TagTint;
  className?: string | undefined;
}) {
  return (
    <span
      className={cn(
        'inline-flex h-6 items-center gap-1.5 whitespace-nowrap rounded-control px-2 text-caption',
        tint ? tintBg[tint] : 'bg-surface-2 text-text-2',
        className,
      )}
    >
      {tint && <span aria-hidden="true" className={cn('size-1.5 rounded-full', tintDot[tint])} />}
      {children}
    </span>
  );
}

/** Secondary text on a tinted surface: the tint's own ink, never `text-2`, which misses 4.5:1 there. */
export const tintInk: Record<TagTint, string> = {
  1: 'text-tint-1-ink',
  2: 'text-tint-2-ink',
  3: 'text-tint-3-ink',
  4: 'text-tint-4-ink',
  5: 'text-tint-5-ink',
  6: 'text-tint-6-ink',
  7: 'text-tint-7-ink',
  8: 'text-tint-8-ink',
};

export { tintDot };
