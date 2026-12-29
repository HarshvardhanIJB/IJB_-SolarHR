'use client';

import { Check, ChevronsUpDown } from 'lucide-react';
import { Select as S } from 'radix-ui';
import type { ReactNode } from 'react';
import { cn } from '../lib/cn';
import { controlClass, useField } from './field';

export interface SelectOption {
  value: string;
  label: ReactNode;
  /** Shown to the right in the list (e.g. a count or grade). */
  meta?: ReactNode;
  disabled?: boolean;
}

export interface SelectProps {
  options: SelectOption[];
  value?: string;
  defaultValue?: string;
  onValueChange?: (v: string) => void;
  placeholder?: string;
  disabled?: boolean;
  className?: string | undefined;
  'aria-label'?: string;
  invalid?: boolean;
}

/** Native-feeling select for short, fixed lists. For long or searchable lists use Combobox. */
export function Select({
  options,
  value,
  defaultValue,
  onValueChange,
  placeholder,
  disabled,
  className,
  invalid,
  'aria-label': ariaLabel,
}: SelectProps) {
  const field = useField();
  const isInvalid = invalid ?? field?.invalid ?? false;
  return (
    <S.Root
      {...(value !== undefined ? { value } : {})}
      {...(defaultValue !== undefined ? { defaultValue } : {})}
      {...(onValueChange ? { onValueChange } : {})}
      disabled={disabled ?? field?.disabled}
    >
      <S.Trigger
        id={field?.id}
        aria-label={ariaLabel}
        aria-describedby={field?.describedBy}
        aria-invalid={isInvalid || undefined}
        data-invalid={isInvalid}
        className={cn(
          controlClass,
          'cursor-default justify-between gap-2 text-left outline-none focus-visible:border-focus focus-visible:ring-3 focus-visible:ring-focus-soft data-placeholder:text-text-2',
          className,
        )}
      >
        <span className="truncate">
          <S.Value placeholder={placeholder} />
        </span>
        <S.Icon className="text-text-2">
          <ChevronsUpDown aria-hidden="true" className="size-4" />
        </S.Icon>
      </S.Trigger>
      <S.Portal>
        <S.Content
          position="popper"
          sideOffset={6}
          collisionPadding={12}
          className="sh-pop z-50 max-h-(--radix-select-content-available-height) min-w-(--radix-select-trigger-width) origin-(--radix-select-content-transform-origin) overflow-hidden rounded-card border border-border bg-surface p-1 text-text shadow-popover"
        >
          <S.Viewport>
            {options.map((o) => (
              <S.Item
                key={o.value}
                value={o.value}
                disabled={o.disabled}
                className="relative flex min-h-(--sh-control-sm) cursor-default select-none items-center gap-2 rounded-control pl-7 pr-2 text-body outline-none data-highlighted:bg-primary-fill data-highlighted:text-on-primary data-disabled:opacity-40"
              >
                <S.ItemIndicator className="absolute left-2 inline-flex">
                  <Check aria-hidden="true" className="size-4" strokeWidth={2} />
                </S.ItemIndicator>
                <S.ItemText>{o.label}</S.ItemText>
                {o.meta && <span className="ml-auto pl-4 text-callout opacity-70">{o.meta}</span>}
              </S.Item>
            ))}
          </S.Viewport>
        </S.Content>
      </S.Portal>
    </S.Root>
  );
}
