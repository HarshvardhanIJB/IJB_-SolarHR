'use client';

import { AlertCircle } from 'lucide-react';
import { AnimatePresence, m } from 'motion/react';
import { createContext, useContext, useId, type ReactNode } from 'react';
import { cn } from '../lib/cn';
import { usePreset } from '../motion/provider';

interface FieldContextValue {
  id: string;
  describedBy: string | undefined;
  invalid: boolean;
  required: boolean;
  disabled: boolean;
}

const FieldContext = createContext<FieldContextValue | null>(null);

/** Inside a <Field>, controls pick up id, aria-describedby, aria-invalid and required. */
export function useField(): FieldContextValue | null {
  return useContext(FieldContext);
}

export interface FieldProps {
  label: ReactNode;
  children: ReactNode;
  hint?: ReactNode;
  /** Inline validation message; shown under the control and announced. */
  error?: ReactNode;
  required?: boolean;
  disabled?: boolean;
  /** Optional marker text (translated by caller), e.g. "Optional". */
  optionalLabel?: string;
  className?: string | undefined;
  /** Put the label beside the control (toggles, checkboxes in settings rows). */
  inline?: boolean;
  id?: string;
}

export function Field({
  label,
  children,
  hint,
  error,
  required = false,
  disabled = false,
  optionalLabel,
  className,
  inline = false,
  id: idProp,
}: FieldProps) {
  const auto = useId();
  const id = idProp ?? `f${auto.replace(/:/g, '')}`;
  // Only ids that are on screen: a stacked field swaps its hint for the error.
  const hintId = hint && (inline || !error) ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [errorId, hintId].filter(Boolean).join(' ') || undefined;
  const t = usePreset('snappy');

  return (
    <FieldContext.Provider value={{ id, describedBy, invalid: !!error, required, disabled }}>
      <div
        className={cn(
          inline ? 'flex items-center justify-between gap-4' : 'flex flex-col gap-1.5',
          disabled && 'opacity-60',
          className,
        )}
      >
        <div className={cn('flex flex-col', inline && 'min-w-0 flex-1')}>
          <label htmlFor={id} className="text-callout font-medium text-text">
            {label}
            {!required && optionalLabel && (
              <span className="ml-1 font-normal text-text-2">{optionalLabel}</span>
            )}
          </label>
          {inline && hint && (
            <p id={hintId} className="text-callout text-text-2">
              {hint}
            </p>
          )}
        </div>
        {children}
        {!inline && hint && !error && (
          <p id={hintId} className="text-callout text-text-2">
            {hint}
          </p>
        )}
        <AnimatePresence initial={false}>
          {error && (
            <m.p
              id={errorId}
              role="alert"
              className="flex items-center gap-1.5 text-callout text-negative-ink"
              initial={{ opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              transition={t}
            >
              <AlertCircle aria-hidden="true" className="size-3.5 shrink-0" />
              {error}
            </m.p>
          )}
        </AnimatePresence>
      </div>
    </FieldContext.Provider>
  );
}

/** After a refused submit: move to the first field marked invalid. Call once the errors are shown. */
export function focusFirstInvalid(root: ParentNode | null | undefined): boolean {
  const el = root?.querySelector<HTMLElement>('[aria-invalid="true"], button[data-invalid="true"]');
  el?.focus();
  return !!el;
}

/** Shared control chrome so every input-like control looks identical. */
export const controlClass =
  'flex h-(--sh-control-md) w-full min-w-0 items-center rounded-control border border-border-control bg-surface px-3 text-body text-text ' +
  'transition-[border-color,box-shadow] duration-150 ' +
  'hover:border-text-3 focus-within:border-focus focus-within:ring-3 focus-within:ring-focus-soft ' +
  'has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-50 ' +
  'aria-invalid:border-negative aria-invalid:focus-within:ring-negative-soft data-[invalid=true]:border-negative data-[invalid=true]:focus-within:ring-negative-soft';
