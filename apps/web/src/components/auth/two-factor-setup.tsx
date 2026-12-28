'use client';

import { Button, Checkbox, ProgressBar, toast, useMediaQuery } from '@solarhr/ui';
import { Copy } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { authClient } from '../../lib/auth-client';
import { goTo } from '../../lib/navigation';
import { authErrorKey, type AuthErrorKey } from '../../lib/auth-errors';
import { AuthError } from './auth-error';
import { AuthFrame } from './auth-frame';
import { OtpInput } from './otp-input';
import { PasswordField } from './password-field';
import { QrCode } from './qr-code';

type Step = 'password' | 'scan' | 'backup';
const steps: Step[] = ['password', 'scan', 'backup'];

/** The setup key (base32 secret) inside an otpauth:// URI. */
function secretOf(uri: string): string {
  try {
    return new URL(uri).searchParams.get('secret') ?? '';
  } catch {
    return '';
  }
}

/**
 * Two-step verification set-up, a three-step wizard: confirm the password, scan the code and
 * enter a first code, then save the backup codes. Secrets and codes are held in component state
 * only until the person has what they need and are dropped when the wizard ends.
 */
export function TwoFactorSetup({ required, next }: { required: boolean; next: string }) {
  const t = useTranslations('auth.setup');
  const te = useTranslations('auth.errors');
  const [step, setStep] = useState<Step>('password');
  const [password, setPassword] = useState('');
  const [passwordError, setPasswordError] = useState<string | undefined>();
  const [uri, setUri] = useState('');
  const [backupCodes, setBackupCodes] = useState<string[]>([]);
  const [code, setCode] = useState('');
  const [boxes, setBoxes] = useState(0);
  const [saved, setSaved] = useState(false);
  const [serverError, setServerError] = useState<AuthErrorKey | null>(null);
  const [pending, setPending] = useState(false);
  const passwordRef = useRef<HTMLInputElement>(null);
  const backupHeading = useRef<HTMLHeadingElement>(null);
  const scanHeading = useRef<HTMLHeadingElement>(null);
  // On a phone the code box must not take focus yet: the keyboard would cover the QR code.
  const touch = useMediaQuery('(pointer: coarse)');
  const index = steps.indexOf(step);

  // The step's form unmounts when the next one appears: keep keyboard focus on the new content.
  useEffect(() => {
    if (step === 'backup') backupHeading.current?.focus();
    if (step === 'scan' && touch) scanHeading.current?.focus();
  }, [step, touch]);

  async function start(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    if (!password) {
      setPasswordError(t('step1Hint'));
      return passwordRef.current?.focus();
    }
    setPasswordError(undefined);
    setServerError(null);
    setPending(true);
    try {
      const { data, error } = await authClient.twoFactor.enable({ password });
      if (error || !data || !('totpURI' in data) || !data.totpURI) {
        const key = authErrorKey(error);
        if (key === 'wrongPassword' || key === 'invalidCredentials') {
          setPasswordError(te('wrongPassword'));
        } else setServerError(key);
        setPassword('');
        passwordRef.current?.focus();
        return;
      }
      setUri(data.totpURI);
      setBackupCodes(data.backupCodes ?? []);
      setPassword('');
      setStep('scan');
    } catch {
      setServerError('network');
    } finally {
      setPending(false);
    }
  }

  async function confirm(value: string) {
    if (pending) return;
    if (value.length !== 6) return;
    setServerError(null);
    setPending(true);
    try {
      const { error } = await authClient.twoFactor.verifyTotp({ code: value });
      if (error) {
        setServerError(authErrorKey(error));
        setCode('');
        setBoxes((n) => n + 1);
        return;
      }
      setUri(''); // the secret is no longer needed
      setStep('backup');
    } catch {
      setServerError('network');
    } finally {
      setPending(false);
    }
  }

  async function copyCodes() {
    try {
      await navigator.clipboard.writeText(backupCodes.join('\n'));
      toast({ title: t('codesCopied'), tone: 'positive' });
    } catch {
      // Clipboard blocked: the codes stay on screen to copy by hand.
      toast({ title: t('copyFailed'), tone: 'negative' });
    }
  }

  function finish() {
    setBackupCodes([]);
    goTo(next);
  }

  const secret = secretOf(uri);

  return (
    <AuthFrame
      title={t('title')}
      subtitle={required ? t('subtitleRequired') : t('subtitle')}
      stepKey={step}
    >
      <div className="flex flex-col gap-2">
        <p className="text-callout text-text-2">
          {t('stepOf', { n: index + 1, total: steps.length })}
        </p>
        <ProgressBar
          value={(index + 1) / steps.length}
          label={t('stepOf', { n: index + 1, total: steps.length })}
        />
      </div>

      {step === 'password' && (
        <form onSubmit={start} noValidate className="flex flex-col gap-5">
          <div>
            <h2 className="text-headline">{t('step1')}</h2>
            <p className="mt-1 text-callout text-text-2">{t('step1Hint')}</p>
          </div>
          <AuthError error={serverError} />
          <PasswordField
            label={t('password')}
            value={password}
            onChange={setPassword}
            error={passwordError}
            autoComplete="current-password"
            inputRef={passwordRef}
            autoFocus
          />
          <Button type="submit" variant="primary" size="lg" loading={pending}>
            {t('start')}
          </Button>
        </form>
      )}

      {step === 'scan' && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void confirm(code);
          }}
          noValidate
          className="flex flex-col gap-5"
        >
          <div>
            <h2 ref={scanHeading} tabIndex={-1} className="text-headline outline-none">
              {t('step2')}
            </h2>
            <p className="mt-1 text-callout text-text-2">{t('step2Hint')}</p>
          </div>
          <div className="flex justify-center">
            <QrCode value={uri} label={t('qrLabel')} />
          </div>
          <details className="rounded-control bg-surface-2 px-3 py-2 text-callout">
            <summary className="cursor-pointer font-medium">{t('cantScan')}</summary>
            <p className="mt-2 text-text-2">{t('secretLabel')}</p>
            <p
              className="num mt-1 break-all font-mono text-body select-all"
              data-testid="totp-secret"
            >
              {secret}
            </p>
          </details>
          <AuthError error={serverError} />
          <div>
            <h2 className="mb-1 text-headline">{t('step3')}</h2>
            <p className="mb-3 text-callout text-text-2">{t('step3Hint')}</p>
            <OtpInput
              key={boxes}
              label={t('codeLabel')}
              // After a refused code the boxes are new, and the person is already typing.
              autoFocus={!touch || serverError !== null}
              invalid={serverError === 'invalidTotp'}
              busy={pending}
              onChange={setCode}
              onComplete={(value) => void confirm(value)}
            />
          </div>
          <Button type="submit" variant="primary" size="lg" loading={pending}>
            {t('confirm')}
          </Button>
        </form>
      )}

      {step === 'backup' && (
        <div className="flex flex-col gap-5">
          <div>
            <h2 ref={backupHeading} tabIndex={-1} className="text-headline outline-none">
              {t('backupTitle')}
            </h2>
            <p className="mt-1 text-callout text-text-2">{t('backupHint')}</p>
          </div>
          <ul
            aria-label={t('backupCodes')}
            data-testid="backup-codes"
            className="num grid grid-cols-2 gap-2 rounded-control bg-surface-2 p-4 font-mono text-body"
          >
            {backupCodes.map((backupCode) => (
              <li key={backupCode} className="select-all">
                {backupCode}
              </li>
            ))}
          </ul>
          <Button variant="secondary" leading={<Copy aria-hidden="true" />} onClick={copyCodes}>
            {t('copyCodes')}
          </Button>
          <Checkbox
            checked={saved}
            onCheckedChange={(value) => setSaved(value === true)}
            label={t('savedCheck')}
          />
          <Button variant="primary" size="lg" disabled={!saved} onClick={finish}>
            {t('done')}
          </Button>
        </div>
      )}
    </AuthFrame>
  );
}
