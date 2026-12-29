'use client';

import { LayoutGroup, m } from 'motion/react';
import { ToggleGroup } from 'radix-ui';
import { useId, type ReactNode } from 'react';
import { cn } from '../lib/cn';
import { usePreset } from '../motion/provider';

export interface SegmentedOption<T extends string> {
  value: T;
  label: ReactNode;
  icon?: ReactNode;
  /** Required when label is an icon only. */
  ariaLabel?: string;
}

export interface SegmentedControlProps<T extends string> {
  options: SegmentedOption<T>[];
  value: T;
  onValueChange: (v: T) => void;
  size?: 'sm' | 'md';
  className?: string | undefined;
  'aria-label': string;
  fullWidth?: boolean;
}

/** Mutually exclusive views or modes. The selected thumb glides between segments. */
export function SegmentedControl<T extends string>({
  options,
  value,
  onValueChange,
  size = 'md',
  className,
  fullWidth,
  'aria-label': ariaLabel,
}: SegmentedControlProps<T>) {
  const id = useId();
  const spring = usePreset('snappy');
  return (
    <ToggleGroup.Root
      type="single"
      value={value}
      onValueChange={(v) => v && onValueChange(v as T)}
      aria-label={ariaLabel}
      className={cn(
        'inline-flex items-center rounded-card bg-surface-2 p-[2px]',
        fullWidth && 'flex w-full',
        className,
      )}
    >
      <LayoutGroup id={id}>
        {options.map((o) => {
          const active = o.value === value;
          return (
            <ToggleGroup.Item
              key={o.value}
              value={o.value}
              aria-label={o.ariaLabel}
              className={cn(
                'relative inline-flex flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-control font-medium transition-colors duration-150',
                size === 'sm'
                  ? 'h-[calc(var(--sh-control-sm)-var(--sh-segment-inset))] px-2.5 text-callout'
                  : 'h-[calc(var(--sh-control-md)-var(--sh-segment-inset))] px-3.5 text-callout',
                active ? 'text-text' : 'text-text-2 hover:text-text',
                '[&_svg]:size-4',
              )}
            >
              {active && (
                <m.span
                  layoutId="thumb"
                  transition={spring}
                  className="absolute inset-0 rounded-control border border-border-strong bg-surface dark:bg-surface-3"
                />
              )}
              <span className="relative z-10 inline-flex items-center gap-1.5">
                {o.icon}
                {o.label}
              </span>
            </ToggleGroup.Item>
          );
        })}
      </LayoutGroup>
    </ToggleGroup.Root>
  );
}
