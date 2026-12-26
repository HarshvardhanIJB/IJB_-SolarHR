'use client';

import { Button, Field, Input } from '@solarhr/ui';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { authClient } from '../../lib/auth-client';
import { goTo } from '../../lib/navigation';
import { authErrorKey, type AuthErrorKey } from '../../lib/auth-errors';
import { AuthError } from './auth-error';
import { AuthFrame } from './auth-frame';
import { OtpInput } from './otp-input';

/** Second step of staff sign-in: the authenticator code, or one of the saved backup codes. */
export function TwoFactorChallenge({ next }: { next: string | null }) {
  const t = useTranslations('auth.twoFactor');
  const [mode, setMode] = useState<'app' | 'backup'>('app');
  const [code, setCode] = useState('');
  const [backup, setBackup] = useState('');
  const [backupError, setBackupError] = useState<string | undefined>();
  const [boxes, setBoxes] = useState(0); // re-keys the code boxes to clear them
  const [serverError, setServerError] = useState<AuthErrorKey | null>(null);
  const [pending, setPending] = useState(false);
  const backupRef = useRef<HTMLInputElement>(null);
  const signInRef = useRef<HTMLAnchorElement>(null);
  // A sign-in that timed out locks the form: move on to the way back.
  useEffect(() => {
    if (serverError === 'twoFactorExpired') signInRef.current?.focus();
  }, [serverError]);

  async function finish(run: () => Promise<{ error: Parameters<typeof authErrorKey>[0] }>) {
    if (pending) return;
    setPending(true);
    setServerError(null);
    try {
      const { error } = await run();
      if (error) {
        setServerError(authErrorKey(error));
        setCode('');
        setBoxes((n) => n + 1);
        backupRef.current?.focus();
        return;
      }
      goTo(next ?? '/staff');
    } catch {
      setServerError('network');
    } finally {
      setPending(false);
    }
  }

  const verifyApp = (value: string) =>
    finish(() => authClient.twoFactor.verifyTotp({ code: value }));

  function onSubmitApp(event: FormEvent) {
    event.preventDefault();
    if (code.length === 6) void verifyApp(code);
  }

  function onSubmitBackup(event: FormEvent) {
    event.preventDefault();
    const value = backup.trim();
    if (!value) {
      setBackupError(t('backupRequired'));
      return backupRef.current?.focus();
    }
    setBackupError(undefined);
    void finish(() => authClient.twoFactor.verifyBackupCode({ code: value }));
  }

  const expired = serverError === 'twoFactorExpired';

  return (
    <AuthFrame
      title={mode === 'app' ? t('title') : t('backupTitle')}
      subtitle={mode === 'app' ? t('subtitle') : t('backupSubtitle')}
      stepKey={mode}
      footer={
        <>
          <Button
            variant="link"
            size="sm"
            className="self-start"
            onClick={() => {
              setMode(mode === 'app' ? 'backup' : 'app');
              setServerError(null);
              setBackupError(undefined);
            }}
          >
            {mode === 'app' ? t('useBackup') : t('useApp')}
          </Button>
          <Button asChild variant="link" size="sm" className="self-start">
            <Link ref={signInRef} href="/staff/sign-in">
              {t('backToSignIn')}
            </Link>
          </Button>
        </>
      }
    >
      {mode === 'app' ? (
        <form onSubmit={onSubmitApp} noValidate className="flex flex-col gap-5">
          <AuthError error={serverError} />
          <OtpInput
            key={boxes}
            label={t('codeLabel')}
            autoFocus
            invalid={serverError === 'invalidTotp'}
            disabled={expired}
            busy={pending}
            onChange={setCode}
            onComplete={(value) => void verifyApp(value)}
          />
          <Button type="submit" variant="primary" size="lg" loading={pending} disabled={expired}>
            {t('verify')}
          </Button>
        </form>
      ) : (
        <form onSubmit={onSubmitBackup} noValidate className="flex flex-col gap-5">
          <AuthError error={serverError} />
          <Field label={t('backupLabel')} error={backupError} required>
            <Input
              ref={backupRef}
              name="backup-code"
              autoComplete="one-time-code"
              autoFocus
              spellCheck={false}
              autoCapitalize="none"
              value={backup}
              onChange={(event) => setBackup(event.target.value)}
            />
          </Field>
          <Button type="submit" variant="primary" size="lg" loading={pending} disabled={expired}>
            {t('backupSubmit')}
          </Button>
        </form>
      )}
    </AuthFrame>
  );
}
