'use client';

import { useCallback, useMemo, useState } from 'react';

/**
 * Small form state with inline validation. Each rule returns a translation key (or undefined);
 * an error shows once the field was touched or a submit was attempted, so nobody is scolded before
 * they typed. Validation runs on every change (nominee shares update as you type).
 */
export type FormRules<T> = { [K in keyof T]?: (value: T[K], all: T) => string | undefined };

export function useFormState<T extends Record<string, unknown>>(initial: T, rules: FormRules<T>) {
  const [values, setValues] = useState<T>(initial);
  const [touched, setTouched] = useState<Partial<Record<keyof T, boolean>>>({});
  const [attempted, setAttempted] = useState(false);

  const errors = useMemo(() => {
    const out: Partial<Record<keyof T, string>> = {};
    for (const key of Object.keys(rules) as (keyof T)[]) {
      const message = rules[key]?.(values[key], values);
      if (message) out[key] = message;
    }
    return out;
  }, [rules, values]);

  const set = useCallback(<K extends keyof T>(key: K, value: T[K]) => {
    setValues((current) => ({ ...current, [key]: value }));
    setTouched((current) => ({ ...current, [key]: true }));
  }, []);
  const reset = useCallback((next: T) => {
    setValues(next);
    setTouched({});
    setAttempted(false);
  }, []);
  const error = (key: keyof T) => (touched[key] || attempted ? errors[key] : undefined);
  const valid = Object.keys(errors).length === 0;
  /** Call on submit: marks every field and returns whether the form may be sent. */
  const attempt = () => {
    setAttempted(true);
    return valid;
  };
  return { values, set, reset, error, errors, valid, attempt };
}

export const required =
  (message = 'required') =>
  (value: unknown) =>
    value === undefined || value === null || String(value).trim() === '' ? message : undefined;

export const PINCODE = /^[1-9]\d{5}$/;
export const IFSC = /^[A-Z]{4}0[A-Z0-9]{6}$/;
export const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** An Indian mobile number in any usual notation. */
export function isMobile(value: string): boolean {
  let digits = value.replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  return /^[6-9]\d{9}$/.test(digits);
}
