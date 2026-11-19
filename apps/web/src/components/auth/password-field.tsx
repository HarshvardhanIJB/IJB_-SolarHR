'use client';

import { Field, IconButton, Input } from '@solarhr/ui';
import { Eye, EyeOff } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState, type ReactNode, type Ref } from 'react';

export interface PasswordFieldProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  error?: ReactNode;
  hint?: ReactNode;
  autoComplete: 'current-password' | 'new-password';
  name?: string;
  inputRef?: Ref<HTMLInputElement>;
  autoFocus?: boolean;
}

/** Password input with a show / hide control. The value lives only in the caller's form state. */
export function PasswordField({
  label,
  value,
  onChange,
  error,
  hint,
  autoComplete,
  name = 'password',
  inputRef,
  autoFocus,
}: PasswordFieldProps) {
  const t = useTranslations('auth.common');
  const [visible, setVisible] = useState(false);
  return (
    <Field label={label} error={error} hint={hint} required>
      <Input
        ref={inputRef}
        name={name}
        type={visible ? 'text' : 'password'}
        autoComplete={autoComplete}
        autoFocus={autoFocus}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        spellCheck={false}
        autoCapitalize="none"
        trailing={
          <IconButton
            label={visible ? t('hide') : t('show')}
            aria-pressed={visible}
            tooltip={false}
            size="sm"
            icon={visible ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
            onClick={() => setVisible((v) => !v)}
          />
        }
      />
    </Field>
  );
}
