'use client';

import { Search, X } from 'lucide-react';
import {
  forwardRef,
  type InputHTMLAttributes,
  type ReactNode,
  type TextareaHTMLAttributes,
} from 'react';
import { cn } from '../lib/cn';
import { useUiT } from '../i18n/use-ui-t';
import { controlClass, useField } from './field';
import { Kbd } from './kbd';

export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'size'> {
  leading?: ReactNode;
  trailing?: ReactNode;
  invalid?: boolean;
  /** Class for the outer control box. */
  boxClassName?: string;
}

/** Text input. Use inside <Field> for label, hint and inline validation. */
export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { leading, trailing, invalid, className, boxClassName, id, disabled, required, ...rest },
  ref,
) {
  const field = useField();
  const isInvalid = invalid ?? field?.invalid ?? false;
  return (
    <div className={cn(controlClass, 'gap-2', boxClassName)} data-invalid={isInvalid}>
      {leading && <span className="flex shrink-0 text-text-2 [&_svg]:size-4">{leading}</span>}
      <input
        ref={ref}
        id={id ?? field?.id}
        aria-invalid={isInvalid || undefined}
        aria-describedby={field?.describedBy}
        required={required ?? field?.required}
        disabled={disabled ?? field?.disabled}
        className={cn('h-full w-full min-w-0 bg-transparent outline-none', className)}
        {...rest}
      />
      {trailing && (
        <span className="flex shrink-0 items-center text-text-2 [&_svg]:size-4">{trailing}</span>
      )}
    </div>
  );
});

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  invalid?: boolean;
}

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
  { invalid, className, id, rows = 4, ...rest },
  ref,
) {
  const field = useField();
  const isInvalid = invalid ?? field?.invalid ?? false;
  return (
    <textarea
      ref={ref}
      id={id ?? field?.id}
      rows={rows}
      aria-invalid={isInvalid || undefined}
      aria-describedby={field?.describedBy}
      required={field?.required}
      className={cn(
        controlClass,
        'h-auto resize-y py-2 leading-[22px] outline-none focus:border-accent focus:ring-3 focus:ring-accent-soft',
        className,
      )}
      {...rest}
    />
  );
});

export interface SearchFieldProps extends Omit<InputProps, 'leading' | 'onChange' | 'value'> {
  value: string;
  onValueChange: (v: string) => void;
  /** Show a shortcut hint (e.g. "/") at the end when empty. */
  shortcut?: string;
}

/** Search input with clear button. */
export const SearchField = forwardRef<HTMLInputElement, SearchFieldProps>(function SearchField(
  { value, onValueChange, shortcut, placeholder, ...rest },
  ref,
) {
  const t = useUiT();
  return (
    <Input
      ref={ref}
      type="search"
      role="searchbox"
      value={value}
      placeholder={placeholder ?? t('search')}
      onChange={(e) => onValueChange(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && value) {
          e.stopPropagation();
          onValueChange('');
        }
      }}
      leading={<Search aria-hidden="true" />}
      trailing={
        value ? (
          <button
            type="button"
            aria-label={t('clearSearch')}
            onClick={() => onValueChange('')}
            className="grid size-5 place-items-center rounded-full bg-text-3/40 text-surface hover:bg-text-3 [&_svg]:size-3"
          >
            <X strokeWidth={2.5} />
          </button>
        ) : shortcut ? (
          <Kbd combo={shortcut} />
        ) : null
      }
      className="[&::-webkit-search-cancel-button]:hidden"
      {...rest}
    />
  );
});
