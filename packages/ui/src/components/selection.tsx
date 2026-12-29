'use client';

import { Check, Minus } from 'lucide-react';
import { m } from 'motion/react';
import { Checkbox as C, RadioGroup as R, Slider as S, Switch as Sw } from 'radix-ui';
import { useId, type ComponentProps, type ReactNode } from 'react';
import { cn } from '../lib/cn';
import { usePreset } from '../motion/provider';
import { useField } from './field';

/* ------------------------------------------------------------------ Switch (toggle) */
export interface SwitchProps extends Omit<ComponentProps<typeof Sw.Root>, 'children'> {
  label?: ReactNode;
  description?: ReactNode;
}

export function Switch({ label, description, className, id, ...rest }: SwitchProps) {
  const field = useField();
  const auto = useId();
  const sid = id ?? field?.id ?? `sw${auto.replace(/:/g, '')}`;
  const spring = usePreset('snappy');
  const control = (
    <Sw.Root
      id={sid}
      aria-describedby={field?.describedBy}
      className={cn(
        'group relative inline-flex h-[26px] w-[44px] shrink-0 cursor-pointer items-center rounded-full bg-surface-3 p-0.5 ring-1 ring-inset ring-border-strong transition-colors duration-200',
        'data-[state=checked]:bg-primary-fill disabled:cursor-not-allowed disabled:opacity-40',
        className,
      )}
      {...rest}
    >
      <Sw.Thumb asChild>
        <m.span
          layout
          transition={spring}
          className="block size-[22px] rounded-full bg-knob shadow-knob group-data-[state=checked]:ml-auto group-data-[state=checked]:bg-on-primary group-active:scale-x-110"
        />
      </Sw.Thumb>
    </Sw.Root>
  );
  if (!label) return control;
  return (
    <div className="flex items-center justify-between gap-4">
      <label htmlFor={sid} className="min-w-0 flex-1 cursor-pointer">
        <span className="block text-body">{label}</span>
        {description && <span className="block text-callout text-text-2">{description}</span>}
      </label>
      {control}
    </div>
  );
}

/* ------------------------------------------------------------------ Checkbox */
export interface CheckboxProps extends Omit<ComponentProps<typeof C.Root>, 'children'> {
  label?: ReactNode;
  description?: ReactNode;
}

export function Checkbox({ label, description, className, id, checked, ...rest }: CheckboxProps) {
  const auto = useId();
  const cid = id ?? `cb${auto.replace(/:/g, '')}`;
  const box = (
    <C.Root
      id={cid}
      checked={checked}
      className={cn(
        'peer grid size-[18px] shrink-0 place-items-center rounded-[4px] border border-border-control bg-surface transition-[background-color,border-color,transform] duration-150 active:scale-90',
        'data-[state=checked]:border-primary-fill data-[state=checked]:bg-primary-fill data-[state=indeterminate]:border-primary-fill data-[state=indeterminate]:bg-primary-fill',
        'disabled:cursor-not-allowed disabled:opacity-40 aria-invalid:border-negative',
        className,
      )}
      {...rest}
    >
      <C.Indicator className="text-on-primary">
        {checked === 'indeterminate' ? (
          <Minus aria-hidden="true" className="size-3.5" strokeWidth={3} />
        ) : (
          <Check aria-hidden="true" className="size-3.5" strokeWidth={3} />
        )}
      </C.Indicator>
    </C.Root>
  );
  if (!label) return box;
  return (
    <div className="flex items-start">
      <div className="pt-0.5">{box}</div>
      <label htmlFor={cid} className="cursor-pointer select-none pl-2.5">
        <span className="block text-body">{label}</span>
        {description && <span className="block text-callout text-text-2">{description}</span>}
      </label>
    </div>
  );
}

/* ------------------------------------------------------------------ Radio */
export interface RadioOption {
  value: string;
  label: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
}

export interface RadioGroupProps extends Omit<ComponentProps<typeof R.Root>, 'children'> {
  options: RadioOption[];
  /** Cards: each option is a selectable tile. */
  variant?: 'list' | 'cards';
}

export function RadioGroup({ options, variant = 'list', className, ...rest }: RadioGroupProps) {
  const base = useId().replace(/:/g, '');
  const field = useField();
  return (
    <R.Root
      aria-describedby={field?.describedBy}
      className={cn(
        variant === 'cards' ? 'grid gap-2 sm:grid-cols-2' : 'flex flex-col gap-2.5',
        className,
      )}
      {...rest}
    >
      {options.map((o) => {
        const id = `${base}-${o.value}`;
        if (variant === 'cards') {
          return (
            <label
              key={o.value}
              htmlFor={id}
              className="group flex cursor-pointer items-start gap-3 rounded-card border border-border bg-surface p-3 transition-colors duration-150 hover:border-border-strong has-[[data-state=checked]]:border-primary-fill has-[[data-state=checked]]:bg-selected"
            >
              <RadioDot id={id} value={o.value} disabled={o.disabled} />
              <span className="min-w-0">
                <span className="block text-body font-medium">{o.label}</span>
                {o.description && (
                  <span className="block text-callout text-text-2 group-has-[[data-state=checked]]:text-text">
                    {o.description}
                  </span>
                )}
              </span>
            </label>
          );
        }
        return (
          <div key={o.value} className="flex items-start">
            <RadioDot id={id} value={o.value} disabled={o.disabled} />
            <label htmlFor={id} className="cursor-pointer select-none pl-2.5">
              <span className="block text-body">{o.label}</span>
              {o.description && (
                <span className="block text-callout text-text-2">{o.description}</span>
              )}
            </label>
          </div>
        );
      })}
    </R.Root>
  );
}

function RadioDot({
  id,
  value,
  disabled,
}: {
  id: string;
  value: string;
  disabled?: boolean | undefined;
}) {
  return (
    <R.Item
      id={id}
      value={value}
      disabled={disabled}
      className="mt-0.5 grid size-[18px] shrink-0 place-items-center rounded-full border border-border-control bg-surface transition-[border-color,background-color] duration-150 data-[state=checked]:border-primary-fill data-[state=checked]:bg-primary-fill disabled:opacity-40"
    >
      <R.Indicator className="size-1.5 rounded-full bg-on-primary" />
    </R.Item>
  );
}

/* ------------------------------------------------------------------ Slider */
export interface SliderProps extends ComponentProps<typeof S.Root> {
  /** Accessible label for each thumb. Without it the slider's own `aria-label` names them. */
  thumbLabels?: string[];
  formatValue?: (v: number) => string;
}

export function Slider({
  className,
  thumbLabels,
  formatValue,
  value,
  defaultValue,
  ...rest
}: SliderProps) {
  const values = value ?? defaultValue ?? [0];
  return (
    <S.Root
      value={value}
      defaultValue={defaultValue}
      className={cn(
        'relative flex h-6 w-full touch-none select-none items-center data-disabled:opacity-40',
        className,
      )}
      {...rest}
    >
      <S.Track className="relative h-1 grow overflow-hidden rounded-full bg-surface-3">
        <S.Range className="absolute h-full bg-primary-fill" />
      </S.Track>
      {values.map((v, i) => (
        <S.Thumb
          key={i}
          aria-label={thumbLabels?.[i] ?? rest['aria-label']}
          aria-valuetext={formatValue ? formatValue(v) : undefined}
          className="block size-5 cursor-grab rounded-full border border-border bg-knob shadow-knob transition-transform duration-150 hover:scale-110 active:scale-95 active:cursor-grabbing focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
        />
      ))}
    </S.Root>
  );
}
