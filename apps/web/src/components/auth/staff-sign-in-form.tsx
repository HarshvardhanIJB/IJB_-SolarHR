'use client';

import { Button, Field, Input } from '@solarhr/ui';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useRef, useState, type FormEvent } from 'react';
import { authClient } from '../../lib/auth-client';
import { goTo } from '../../lib/navigation';
import { authErrorKey, type AuthErrorKey } from '../../lib/auth-errors';
import { AuthError } from './auth-error';
import { AuthFrame } from './auth-frame';
import { PasswordField } from './password-field';
import { useFinePointerFocus } from './use-fine-pointer-focus';

/** Staff sign-in: work email + password. A second step follows when two-step verification is on. */
export function StaffSignInForm({ next }: { next: string | null }) {
  const t = useTranslations('auth.staffSignIn');
  const router = useRouter();
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<{ email?: string; password?: string }>({});
  const [serverError, setServerError] = useState<AuthErrorKey | null>(null);
  const [pending, setPending] = useState(false);

  useFinePointerFocus(emailRef);

  const nextQuery = next ? `?next=${encodeURIComponent(next)}` : '';

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    const found: typeof errors = {};
    const trimmed = email.trim();
    if (!trimmed) found.email = t('emailRequired');
    else if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(trimmed)) found.email = t('emailInvalid');
    if (!password) found.password = t('passwordRequired');
    setErrors(found);
    setServerError(null);
    if (found.email) return emailRef.current?.focus();
    if (found.password) return passwordRef.current?.focus();

    setPending(true);
    try {
      const { data, error } = await authClient.signIn.email({ email: trimmed, password });
      if (error) {
        setServerError(authErrorKey(error));
        setPassword('');
        passwordRef.current?.focus();
        return;
      }
      if (data && 'twoFactorRedirect' in data && data.twoFactorRedirect) {
        router.push(`/staff/two-factor${nextQuery}`);
        return;
      }
      goTo(next ?? '/staff');
    } catch {
      setServerError('network');
    } finally {
      setPending(false);
    }
  }

  return (
    <AuthFrame
      title={t('title')}
      subtitle={t('subtitle')}
      footer={
        <>
          <Button asChild variant="link" size="sm" className="self-start">
            <Link href="/staff/reset-password">{t('forgot')}</Link>
          </Button>
          <Button asChild variant="link" size="sm" className="self-start">
            <Link href="/candidate/sign-in">{t('candidateLink')}</Link>
          </Button>
        </>
      }
    >
      <form onSubmit={onSubmit} noValidate className="flex flex-col gap-5">
        <AuthError error={serverError} />
        <Field label={t('email')} error={errors.email} required>
          <Input
            ref={emailRef}
            name="email"
            type="email"
            inputMode="email"
            autoComplete="username"
            placeholder={t('emailPlaceholder')}
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            spellCheck={false}
            autoCapitalize="none"
          />
        </Field>
        <PasswordField
          label={t('password')}
          value={password}
          onChange={setPassword}
          error={errors.password}
          autoComplete="current-password"
          inputRef={passwordRef}
        />
        <Button type="submit" variant="primary" size="lg" loading={pending}>
          {t('submit')}
        </Button>
      </form>
    </AuthFrame>
  );
}
