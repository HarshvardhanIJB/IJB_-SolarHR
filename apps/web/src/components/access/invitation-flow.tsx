'use client';

import { Banner, Button, CheckDraw, Skeleton } from '@solarhr/ui';
import { CheckCircle2, Circle } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { trpc } from '../../trpc/client';
import { AuthFrame } from '../auth/auth-frame';
import { PasswordField } from '../auth/password-field';
import { useAccessError } from './hooks';

/**
 * The one-time invitation: the token arrives after `#` (never sent to a server log), is taken off the
 * address bar at once, and is used to choose the first password. Then the person signs in, and the
 * organisation's rule holds them at setting up their second factor before anything else.
 */
export function InvitationFlow({ minLength }: { minLength: number }) {
  const t = useTranslations('access.invitation');
  const errorText = useAccessError();
  const [token, setToken] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [confirmError, setConfirmError] = useState<string | undefined>();
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const value = window.location.hash.replace(/^#/, '');
    // The first read wins: the hash is gone after it, and an effect that runs again (React's
    // development double run, a remount) must not replace the token with nothing.
    setToken((current) => current ?? value);
    // The link is single use: keep it out of the history and of anything copied from the bar.
    if (value) window.history.replaceState(null, '', window.location.pathname);
  }, []);

  // Checked with a POST: a query would carry the token in the request's address, into server logs.
  const status = trpc.access.invitation.check.useMutation();
  const check = status.mutate;
  useEffect(() => {
    if (token && token.length >= 20) check({ token });
  }, [token, check]);
  const accept = trpc.access.invitation.accept.useMutation({
    onSuccess: (result) => {
      setPassword('');
      setConfirm('');
      setDone(result.email);
    },
    onError: (e) => setError(errorText(e)),
  });

  const lengthOk = password.length >= minLength;
  const matchOk = password.length > 0 && password === confirm;

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (accept.isPending || !token) return;
    setError(null);
    setConfirmError(undefined);
    if (!lengthOk) {
      setError(t('ruleLength', { min: minLength }));
      return passwordRef.current?.focus();
    }
    if (!matchOk) {
      setConfirmError(t('ruleMatch'));
      return confirmRef.current?.focus();
    }
    accept.mutate({ token, password });
  }

  if (done) {
    return (
      <AuthFrame title={t('doneTitle')} subtitle={t('doneBody', { email: done })} stepKey="done">
        <CheckDraw label={t('doneTitle')} />
        <Button asChild variant="primary" size="lg">
          <Link href="/staff/sign-in">{t('toSignIn')}</Link>
        </Button>
      </AuthFrame>
    );
  }

  if (token === null || (token.length >= 20 && !status.data && !status.isError)) {
    return (
      <AuthFrame title={t('title')} stepKey="loading">
        <Skeleton className="h-24 w-full" />
      </AuthFrame>
    );
  }

  const state = !token || token.length < 20 ? 'invalid' : (status.data?.state ?? 'invalid');
  if (state !== 'valid') {
    return (
      <AuthFrame title={t('title')} stepKey="refused">
        <Banner tone="negative" title={t(`state.${state}.title` as never)}>
          <span data-testid="invitation-state">{t(`state.${state}.body` as never)}</span>
        </Banner>
        <Button asChild variant="secondary" size="lg">
          <Link href="/staff/sign-in">{t('toSignIn')}</Link>
        </Button>
      </AuthFrame>
    );
  }

  const rules = [
    { id: 'length', ok: lengthOk, label: t('ruleLength', { min: minLength }) },
    { id: 'match', ok: matchOk, label: t('ruleMatch') },
  ];

  return (
    <AuthFrame
      title={t('title')}
      subtitle={t('subtitle', { name: status.data?.name ?? '', email: status.data?.email ?? '' })}
      stepKey="password"
    >
      <form
        onSubmit={onSubmit}
        noValidate
        className="flex flex-col gap-5"
        data-testid="invitation-form"
      >
        {error && (
          <Banner tone="negative" title={t('failed')}>
            {error}
          </Banner>
        )}
        <PasswordField
          label={t('newPassword')}
          value={password}
          onChange={setPassword}
          autoComplete="new-password"
          name="new-password"
          inputRef={passwordRef}
          autoFocus
        />
        <PasswordField
          label={t('confirmPassword')}
          value={confirm}
          onChange={setConfirm}
          error={confirmError}
          autoComplete="new-password"
          name="confirm-password"
          inputRef={confirmRef}
        />
        <div className="rounded-control bg-surface-2 px-4 py-3">
          <p className="text-callout font-medium">{t('rulesTitle')}</p>
          <ul className="mt-2 flex flex-col gap-1.5">
            {rules.map((rule) => (
              <li
                key={rule.id}
                className={`flex items-center gap-2 text-callout ${rule.ok ? 'text-positive-ink' : 'text-text-2'}`}
              >
                {rule.ok ? (
                  <CheckCircle2 aria-hidden="true" className="size-4 shrink-0" />
                ) : (
                  <Circle aria-hidden="true" className="size-4 shrink-0" />
                )}
                <span>{rule.label}</span>
                <span className="sr-only">{rule.ok ? t('ruleMet') : t('ruleOpen')}</span>
              </li>
            ))}
          </ul>
        </div>
        <p className="text-callout text-text-2">{t('nextStep')}</p>
        <Button type="submit" variant="primary" size="lg" loading={accept.isPending}>
          {t('submit')}
        </Button>
      </form>
    </AuthFrame>
  );
}
