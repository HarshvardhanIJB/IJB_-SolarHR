'use client';

import { cn, controlClass } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import {
  useCallback,
  useId,
  useRef,
  useState,
  type ClipboardEvent,
  type ChangeEvent,
  type KeyboardEvent,
} from 'react';

export interface OtpInputProps {
  /** Visible group label, also the accessible name of the group. */
  label: string;
  length?: number;
  /** Called with the digits typed so far (shorter than `length` while incomplete). */
  onChange?: (code: string) => void;
  /** Called once when every box is filled (typing the last digit, or pasting a full code). */
  onComplete?: (code: string) => void;
  invalid?: boolean;
  /** Locked: no code can be entered (expired, too many tries). */
  disabled?: boolean;
  /** A request is running: read-only, so focus stays where it is. */
  busy?: boolean;
  autoFocus?: boolean;
  /** `lg` for the candidate portal's large type. */
  size?: 'md' | 'lg';
  /** id of an element that describes the group (an error message). */
  describedBy?: string | undefined;
  className?: string | undefined;
}

/**
 * Segmented one-time-code input: one box per digit, auto-advance, backspace goes back, arrow keys
 * move, paste (or an OS autofill suggestion) fills every box. Uncontrolled: re-mount it with a new
 * `key` to clear it. Candidate for the design system.
 */
export function OtpInput({
  label,
  length = 6,
  onChange,
  onComplete,
  invalid = false,
  disabled = false,
  busy = false,
  autoFocus = false,
  size = 'md',
  describedBy,
  className,
}: OtpInputProps) {
  const t = useTranslations('auth.twoFactor');
  const labelId = useId();
  const refs = useRef<(HTMLInputElement | null)[]>([]);
  const [digits, setDigits] = useState<string[]>(() => Array.from({ length }, () => ''));

  const commit = useCallback(
    (next: string[]) => {
      setDigits(next);
      const code = next.join('');
      onChange?.(code);
      if (code.length === length && next.every(Boolean)) onComplete?.(code);
    },
    [length, onChange, onComplete],
  );

  const focusBox = (index: number) => {
    const el = refs.current[Math.max(0, Math.min(length - 1, index))];
    el?.focus();
    el?.select();
  };

  /** Writes `value` (digits only) into the boxes starting at `from`. */
  const fill = (from: number, value: string) => {
    if (busy) return;
    const incoming = value.replace(/\D/g, '');
    if (!incoming) return;
    const next = [...digits];
    let i = from;
    for (const ch of incoming) {
      if (i >= length) break;
      next[i++] = ch;
    }
    commit(next);
    focusBox(i >= length ? length - 1 : i);
  };

  const onKeyDown = (index: number) => (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (busy && (/^\d$/.test(event.key) || ['Backspace', 'Delete'].includes(event.key))) {
      event.preventDefault();
      return;
    }
    if (/^\d$/.test(event.key)) {
      event.preventDefault();
      const next = [...digits];
      next[index] = event.key;
      commit(next);
      if (index < length - 1) focusBox(index + 1);
      return;
    }
    switch (event.key) {
      case 'Backspace': {
        event.preventDefault();
        const next = [...digits];
        if (next[index]) {
          next[index] = '';
          commit(next);
        } else if (index > 0) {
          next[index - 1] = '';
          commit(next);
          focusBox(index - 1);
        }
        break;
      }
      case 'Delete': {
        event.preventDefault();
        const next = [...digits];
        next[index] = '';
        commit(next);
        break;
      }
      case 'ArrowLeft':
        event.preventDefault();
        focusBox(index - 1);
        break;
      case 'ArrowRight':
        event.preventDefault();
        focusBox(index + 1);
        break;
      case 'Home':
        event.preventDefault();
        focusBox(0);
        break;
      case 'End':
        event.preventDefault();
        focusBox(length - 1);
        break;
    }
  };

  // Fallback for soft keyboards that do not report keys, and for OS one-time-code autofill.
  const onInput = (index: number) => (event: ChangeEvent<HTMLInputElement>) => {
    if (busy) return;
    // A soft keyboard that does not report keys deletes by emptying the box.
    if (event.target.value === '' && digits[index]) {
      const next = [...digits];
      next[index] = '';
      commit(next);
      if (index > 0) focusBox(index - 1);
      return;
    }
    const raw = event.target.value.replace(/\D/g, '');
    if (!raw) return;
    const current = digits[index] ?? '';
    if (raw.length === 2 && current) {
      fill(index, raw.startsWith(current) ? raw.slice(1) : raw.slice(0, 1));
    } else {
      fill(index, raw);
    }
  };

  const onPaste = (event: ClipboardEvent<HTMLInputElement>) => {
    event.preventDefault();
    const pasted = event.clipboardData.getData('text').replace(/\D/g, '');
    if (!pasted || busy) return;
    // A full code replaces everything; a short one fills from the first empty box.
    if (pasted.length >= length) {
      const next = Array.from({ length }, (_, i) => pasted[i] ?? '');
      commit(next);
      focusBox(length - 1);
    } else {
      fill(
        Math.max(
          0,
          digits.findIndex((d) => !d),
        ),
        pasted,
      );
    }
  };

  return (
    <div
      role="group"
      aria-labelledby={labelId}
      aria-describedby={describedBy}
      className={cn('flex flex-col gap-2', className)}
    >
      <span id={labelId} className="text-callout font-medium text-text">
        {label}
      </span>
      <div className="flex items-center gap-2 sm:gap-3">
        {digits.map((digit, index) => (
          <input
            key={index}
            ref={(el) => {
              refs.current[index] = el;
            }}
            type="text"
            inputMode="numeric"
            pattern="[0-9]*"
            autoComplete={index === 0 ? 'one-time-code' : 'off'}
            autoFocus={autoFocus && index === 0}
            aria-label={t('digit', { n: index + 1, total: length })}
            aria-invalid={invalid || undefined}
            disabled={disabled}
            readOnly={busy}
            aria-busy={busy || undefined}
            value={digit}
            onChange={onInput(index)}
            onKeyDown={onKeyDown(index)}
            onPaste={onPaste}
            onFocus={(event) => event.target.select()}
            className={cn(
              controlClass,
              'num min-w-0 flex-1 justify-center px-0 text-center font-semibold',
              size === 'lg' ? 'h-[60px] text-title-1' : 'h-12 text-title-2',
              // `controlClass` draws the focus: an inked border and a ring in the focus tone.
              'outline-none',
            )}
          />
        ))}
      </div>
    </div>
  );
}
