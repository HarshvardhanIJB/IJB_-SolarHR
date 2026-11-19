'use client';

import { forwardRef, useEffect, useState } from 'react';
import { formatMoney, parseMoney, type Paise } from '../lib/format';
import { Input, type InputProps } from './input';

export interface MoneyInputProps extends Omit<
  InputProps,
  'value' | 'defaultValue' | 'onChange' | 'type' | 'leading'
> {
  /** Value in integer paise. */
  value: Paise | null;
  onValueChange: (paise: Paise | null) => void;
  /** Suffix like "/ month" (translated by the caller). */
  suffix?: string;
  allowNegative?: boolean;
}

/**
 * Money input. Holds integer paise (bigint); shows Indian grouping (12,34,567) when not focused and
 * plain digits while editing. Never converts through floats.
 */
export const MoneyInput = forwardRef<HTMLInputElement, MoneyInputProps>(function MoneyInput(
  { value, onValueChange, suffix, allowNegative = false, onBlur, onFocus, ...rest },
  ref,
) {
  const [focused, setFocused] = useState(false);
  const [draft, setDraft] = useState(() => toDraft(value));

  useEffect(() => {
    if (!focused) setDraft(toDraft(value));
  }, [value, focused]);

  return (
    <Input
      ref={ref}
      inputMode="decimal"
      autoComplete="off"
      leading={<span className="text-body text-text-2">₹</span>}
      trailing={suffix ? <span className="text-callout text-text-2">{suffix}</span> : undefined}
      className="num text-right"
      value={focused ? draft : value === null ? '' : formatMoney(value, { symbol: false })}
      onFocus={(e) => {
        setFocused(true);
        setDraft(toDraft(value));
        onFocus?.(e);
        requestAnimationFrame(() => e.target.select());
      }}
      onBlur={(e) => {
        setFocused(false);
        onBlur?.(e);
      }}
      onChange={(e) => {
        const raw = e.target.value;
        if (!/^[-−]?[\d,]*(\.\d{0,2})?$/.test(raw)) return;
        if (!allowNegative && /^[-−]/.test(raw)) return;
        setDraft(raw);
        onValueChange(parseMoney(raw));
      }}
      onKeyDown={(e) => {
        if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
        e.preventDefault();
        const step = e.shiftKey ? 100_000n : 10_000n; // ₹1,000 with Shift, else ₹100 per press
        const next = (value ?? 0n) + (e.key === 'ArrowUp' ? step : -step);
        const clamped = !allowNegative && next < 0n ? 0n : next;
        onValueChange(clamped);
        setDraft(toDraft(clamped));
      }}
      {...rest}
    />
  );
});

function toDraft(v: Paise | null): string {
  if (v === null) return '';
  const neg = v < 0n;
  const abs = neg ? -v : v;
  const r = abs / 100n;
  const p = abs % 100n;
  return (neg ? '-' : '') + r.toString() + (p === 0n ? '' : '.' + p.toString().padStart(2, '0'));
}
