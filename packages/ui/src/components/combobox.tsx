'use client';

import { Command } from 'cmdk';
import { Check, ChevronsUpDown, X } from 'lucide-react';
import { useId, useRef, useState, type ReactNode } from 'react';
import { cn } from '../lib/cn';
import { useUiT } from '../i18n/use-ui-t';
import { controlClass, useField } from './field';
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from './popover';

export interface ComboboxOption {
  value: string;
  label: string;
  /** Secondary line, e.g. department or employee code. */
  hint?: string;
  leading?: ReactNode;
  /** Extra search terms. */
  keywords?: string[];
}

interface BaseProps {
  options: ComboboxOption[];
  placeholder?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  disabled?: boolean;
  className?: string | undefined;
  'aria-label'?: string;
}

export interface ComboboxProps extends BaseProps {
  multiple?: false;
  value: string | null;
  onValueChange: (v: string | null) => void;
}

export interface MultiComboboxProps extends BaseProps {
  multiple: true;
  value: string[];
  onValueChange: (v: string[]) => void;
}

/** Searchable select for long lists (people, positions, departments). Type to filter; ↑↓ ↵ to pick. */
export function Combobox(props: ComboboxProps | MultiComboboxProps) {
  const { options, placeholder, searchPlaceholder, emptyText, disabled, className } = props;
  const [open, setOpen] = useState(false);
  const field = useField();
  const t = useUiT();
  const chipId = useId();
  const control = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const isDisabled = disabled ?? field?.disabled ?? false;
  const selected = props.multiple ? props.value : props.value ? [props.value] : [];
  const selectedOptions = options.filter((o) => selected.includes(o.value));

  const toggle = (v: string) => {
    if (props.multiple) {
      props.onValueChange(
        selected.includes(v) ? selected.filter((x) => x !== v) : [...selected, v],
      );
    } else {
      props.onValueChange(v === props.value ? null : v);
      setOpen(false);
    }
  };

  const removeLast = () => {
    if (!props.multiple || props.disabled || field?.disabled) return false;
    const last = selectedOptions.at(-1);
    if (!last) return false;
    toggle(last.value);
    return true;
  };

  const ring =
    'h-auto min-h-(--sh-control-md) cursor-default justify-between gap-2 py-1 text-left outline-none focus-visible:border-focus focus-visible:ring-3 focus-visible:ring-focus-soft';
  const chips = props.multiple ? selectedOptions : [];
  const triggerProps = {
    ref: trigger,
    type: 'button' as const,
    role: 'combobox',
    'aria-expanded': open,
    'aria-haspopup': 'listbox' as const,
    'aria-label': props['aria-label'],
    id: field?.id,
    // With several picks the chips, or the placeholder, sit outside the button, so they are named
    // here to be read with it.
    'aria-describedby':
      [
        ...(props.multiple && chips.length === 0 ? [`${chipId}-empty`] : []),
        ...chips.map((_, i) => `${chipId}-${i}`),
        field?.describedBy,
      ]
        .filter(Boolean)
        .join(' ') || undefined,
    'data-invalid': field?.invalid ?? false,
  };
  const chevron = <ChevronsUpDown aria-hidden="true" className="size-4 shrink-0 text-text-2" />;
  const empty = selectedOptions.length === 0 && (
    <span
      id={props.multiple ? `${chipId}-empty` : undefined}
      className="min-w-0 truncate text-text-2"
    >
      {placeholder ?? t('select')}
    </span>
  );

  return (
    <Popover open={open} onOpenChange={setOpen}>
      {props.multiple ? (
        // A button may not hold other buttons, so the chips are siblings of the trigger. The
        // trigger is stretched under them, so a press anywhere else still opens the list.
        <PopoverAnchor asChild>
          <div
            ref={control}
            data-invalid={field?.invalid ?? false}
            className={cn(controlClass, ring, 'relative', className)}
          >
            {/* A disabled field is exempt from the contrast rule, as its button was: the chips say so. */}
            <span
              aria-disabled={isDisabled || undefined}
              className="flex min-w-0 flex-1 flex-wrap items-center gap-1"
            >
              {empty}
              {selectedOptions.map((o, i) => (
                <span
                  key={o.value}
                  onClick={(e) => {
                    // The label and the padding of a chip open the list like the rest of the field.
                    if (
                      e.target === e.currentTarget ||
                      (e.target as HTMLElement).id.startsWith(chipId)
                    )
                      trigger.current?.click();
                  }}
                  className="relative z-10 inline-flex h-6 items-center gap-1 rounded-xs bg-surface-2 pl-2 pr-1 text-callout"
                >
                  <span id={`${chipId}-${i}`}>{o.label}</span>
                  {/* Not a tab stop. Keys remove picks from the open list: Enter on a picked
                      option, or Backspace in the empty search box for the last one. */}
                  <button
                    type="button"
                    tabIndex={-1}
                    disabled={isDisabled}
                    aria-label={t('removeItem', { item: o.label })}
                    // Focus stays where it is under a pointer.
                    onPointerDown={(e) => e.preventDefault()}
                    onClick={(e) => {
                      // Without a pointer the focus is on this button, which is about to go.
                      if (e.detail === 0) trigger.current?.focus();
                      toggle(o.value);
                    }}
                    className="grid size-4 place-items-center rounded-full text-text-2 hover:bg-hover"
                  >
                    <X aria-hidden="true" className="size-3" />
                  </button>
                </span>
              ))}
            </span>
            <PopoverTrigger asChild disabled={isDisabled}>
              <button
                {...triggerProps}
                className="flex shrink-0 cursor-default items-center self-stretch outline-none after:absolute after:inset-0"
              >
                {chevron}
              </button>
            </PopoverTrigger>
          </div>
        </PopoverAnchor>
      ) : (
        <PopoverTrigger asChild disabled={isDisabled}>
          <button {...triggerProps} className={cn(controlClass, ring, className)}>
            <span className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
              {empty}
              {selectedOptions[0] && (
                <span className="flex min-w-0 items-center gap-2 truncate">
                  {selectedOptions[0].leading}
                  {selectedOptions[0].label}
                </span>
              )}
            </span>
            {chevron}
          </button>
        </PopoverTrigger>
      )}
      <PopoverContent
        className="w-(--radix-popover-trigger-width) min-w-64 p-0"
        // Removing a chip while the list is open leaves it open.
        onInteractOutside={(e) => {
          if (control.current?.contains(e.target as Node)) e.preventDefault();
        }}
      >
        <Command loop className="flex max-h-80 flex-col">
          <div className="border-b border-border px-3">
            <Command.Input
              autoFocus
              onKeyDown={(e) => {
                if (e.key === 'Backspace' && e.currentTarget.value === '' && removeLast()) {
                  e.preventDefault();
                }
              }}
              placeholder={searchPlaceholder ?? t('search')}
              className="h-10 w-full bg-transparent text-body outline-none placeholder:text-text-2"
            />
          </div>
          <Command.List className="min-h-0 overflow-y-auto p-1">
            <Command.Empty className="px-3 py-6 text-center text-callout text-text-2">
              {emptyText ?? t('noResults')}
            </Command.Empty>
            {options.map((o) => (
              <Command.Item
                key={o.value}
                value={o.value}
                keywords={[o.label, ...(o.hint ? [o.hint] : []), ...(o.keywords ?? [])]}
                onSelect={() => toggle(o.value)}
                className="flex min-h-9 cursor-default select-none items-center gap-2 rounded-control px-2 py-1 text-body data-[selected=true]:bg-hover"
              >
                {o.leading}
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{o.label}</span>
                  {o.hint && (
                    <span className="block truncate text-callout text-text-2">{o.hint}</span>
                  )}
                </span>
                {selected.includes(o.value) && (
                  <Check aria-hidden="true" className="size-4 text-text" strokeWidth={2} />
                )}
              </Command.Item>
            ))}
          </Command.List>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
