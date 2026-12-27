'use client';

import { Button, CheckDraw, Field, Input, toast } from '@solarhr/ui';
import { CheckCircle2, Circle } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useRef, useState, type FormEvent } from 'react';
import { authClient } from '../../lib/auth-client';
import { authErrorKey, type AuthErrorKey } from '../../lib/auth-errors';
import { demoCodeOf } from '../../lib/demo-code';
import { formatPhone, toE164 } from '../../lib/phone';
import { DemoCodeNotice } from '../demo/demo-code-notice';
import { AuthError } from './auth-error';
import { AuthFrame } from './auth-frame';
import { OtpInput } from './otp-input';
import { PasswordField } from './password-field';
import { useCountdown } from './use-countdown';
import { useFinePointerFocus } from './use-fine-pointer-focus';

const RESEND_SECONDS = 30;
type Step = 'phone' | 'code' | 'done';

/**
 * Staff password reset through the phone one-time-code flow: request a code, enter it with a new
 * password (the server's length rule is shown as you type), then back to sign in.
 */
export function ResetPasswordFlow({ minLength }: { minLength: number }) {
  const t = useTranslations('auth.reset');
  const te = useTranslations('auth.errors');
  const [step, setStep] = useState<Step>('phone');
  const [phoneInput, setPhoneInput] = useState('');
  const [phone, setPhone] = useState('');
  const [phoneError, setPhoneError] = useState<string | undefined>();
  const [code, setCode] = useState('');
  const [boxes, setBoxes] = useState(0);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [confirmError, setConfirmError] = useState<string | undefined>();
  const [lengthError, setLengthError] = useState<string | undefined>();
  const codeRef = useRef<HTMLDivElement>(null);
  const [serverError, setServerError] = useState<AuthErrorKey | null>(null);
  const [pending, setPending] = useState(false);
  const phoneRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLInputElement>(null);
  const [demoCode, setDemoCode] = useState<string | null>(null);
  const { remaining, restart } = useCountdown(RESEND_SECONDS, false);

  const lengthOk = password.length >= minLength;
  const matchOk = password.length > 0 && password === confirm;
  useFinePointerFocus(phoneRef, step);

  async function requestCode(target: string, resend = false) {
    setPending(true);
    setServerError(null);
    try {
      const { data, error } = await authClient.phoneNumber.requestPasswordReset({
        phoneNumber: target,
      });
      if (error) {
        setServerError(authErrorKey(error));
        return false;
      }
      setDemoCode(demoCodeOf(data));
      restart();
      if (resend) {
        setCode('');
        setBoxes((n) => n + 1);
        toast({ title: t('codeSentGeneric'), tone: 'positive' });
      }
      return true;
    } catch {
      setServerError('network');
      return false;
    } finally {
      setPending(false);
    }
  }

  async function onSubmitPhone(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    const e164 = toE164(phoneInput);
    if (!e164) {
      setPhoneError(te('invalidPhone'));
      return phoneRef.current?.focus();
    }
    setPhoneError(undefined);
    if (await requestCode(e164)) {
      setPhone(e164);
      setStep('code');
    }
  }

  async function onSubmitReset(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    setServerError(null);
    setConfirmError(undefined);
    setLengthError(undefined);
    if (code.length !== 6) {
      setServerError('invalidCode');
      return codeRef.current?.querySelector('input')?.focus();
    }
    if (!lengthOk) {
      setLengthError(t('lengthError', { min: minLength }));
      return passwordRef.current?.focus();
    }
    if (!matchOk) {
      setConfirmError(t('ruleMatch'));
      return confirmRef.current?.focus();
    }
    setPending(true);
    try {
      const { error } = await authClient.phoneNumber.resetPassword({
        phoneNumber: phone,
        otp: code,
        newPassword: password,
      });
      if (error) {
        const key = authErrorKey(error);
        setServerError(key);
        if (key === 'invalidCode') {
          setCode('');
          setBoxes((n) => n + 1);
        }
        return;
      }
      setPassword('');
      setConfirm('');
      setCode('');
      setStep('done');
    } catch {
      setServerError('network');
    } finally {
      setPending(false);
    }
  }

  if (step === 'done') {
    return (
      <AuthFrame title={t('doneTitle')} subtitle={t('doneBody')} stepKey="done">
        <CheckDraw label={t('doneTitle')} />
        <Button asChild variant="primary" size="lg">
          <Link href="/staff/sign-in">{t('toSignIn')}</Link>
        </Button>
      </AuthFrame>
    );
  }

  if (step === 'phone') {
    return (
      <AuthFrame
        title={t('title')}
        subtitle={t('phoneSubtitle')}
        stepKey="phone"
        footer={
          <Button asChild variant="link" size="sm" className="self-start">
            <Link href="/staff/sign-in">{t('backToSignIn')}</Link>
          </Button>
        }
      >
        <form onSubmit={onSubmitPhone} noValidate className="flex flex-col gap-5">
          <AuthError error={serverError} />
          <Field label={t('phone')} hint={t('phoneHint')} error={phoneError} required>
            <Input
              ref={phoneRef}
              name="phone"
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              placeholder={t('phonePlaceholder')}
              value={phoneInput}
              onChange={(event) => setPhoneInput(event.target.value)}
            />
          </Field>
          <Button type="submit" variant="primary" size="lg" loading={pending}>
            {t('sendCode')}
          </Button>
        </form>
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
      subtitle={t.rich('codeSubtitle', {
        phone: formatPhone(phone),
        nowrap: (chunks) => <span className="whitespace-nowrap">{chunks}</span>,
      })}
      stepKey="code"
      footer={
        <>
          {remaining > 0 ? (
            <p className="text-text-2" aria-live="off">
              {t('resendIn', { seconds: remaining })}
            </p>
          ) : (
            <Button
              variant="link"
              size="sm"
              className="self-start"
              disabled={pending}
              onClick={() => void requestCode(phone, true)}
            >
              {t('resend')}
            </Button>
          )}
          <Button
            variant="link"
            size="sm"
            className="self-start"
            onClick={() => {
              setStep('phone');
              setServerError(null);
            }}
          >
            {t('changeNumber')}
          </Button>
        </>
      }
    >
      <form onSubmit={onSubmitReset} noValidate className="flex flex-col gap-5">
        <AuthError error={serverError} />
        <DemoCodeNotice code={demoCode} />
        <div ref={codeRef}>
          <OtpInput
            key={boxes}
            label={t('code')}
            autoFocus
            invalid={serverError === 'invalidCode' || serverError === 'expiredCode'}
            busy={pending}
            onChange={setCode}
          />
        </div>
        <PasswordField
          label={t('newPassword')}
          value={password}
          onChange={(value) => {
            setPassword(value);
            setLengthError(undefined);
          }}
          error={lengthError}
          autoComplete="new-password"
          name="new-password"
          inputRef={passwordRef}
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
          <ul aria-live="polite" className="mt-2 flex flex-col gap-1.5">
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
        <Button type="submit" variant="primary" size="lg" loading={pending}>
          {t('submit')}
        </Button>
      </form>
    </AuthFrame>
  );
}
