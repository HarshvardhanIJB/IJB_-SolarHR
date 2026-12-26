'use client';

import { Button, Field, Input, toast } from '@solarhr/ui';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { authClient } from '../../lib/auth-client';
import { goTo } from '../../lib/navigation';
import { authErrorKey, type AuthErrorKey } from '../../lib/auth-errors';
import { demoCodeOf } from '../../lib/demo-code';
import { formatPhone, toE164 } from '../../lib/phone';
import { DemoCodeNotice } from '../demo/demo-code-notice';
import { AuthError } from './auth-error';
import { AuthFrame } from './auth-frame';
import { OtpInput } from './otp-input';
import { useCountdown } from './use-countdown';
import { useFinePointerFocus } from './use-fine-pointer-focus';

const RESEND_SECONDS = 30;
type Status = 'idle' | 'verifying' | 'expired' | 'exhausted';

/**
 * Candidate sign-in by phone: one step per screen, large type. Step 1 takes the mobile number
 * (sent to the API as E.164), step 2 the 6-digit code with a resend countdown, and clear states
 * for a wrong, expired or exhausted code.
 */
export function CandidateSignInFlow({ next }: { next: string | null }) {
  const t = useTranslations('auth.candidate');
  const te = useTranslations('auth.errors');
  const [phoneInput, setPhoneInput] = useState('');
  const [phone, setPhone] = useState<string | null>(null);
  const [phoneError, setPhoneError] = useState<string | undefined>();
  const [boxes, setBoxes] = useState(0);
  const [status, setStatus] = useState<Status>('idle');
  const [serverError, setServerError] = useState<AuthErrorKey | null>(null);
  const [pending, setPending] = useState(false);
  const phoneRef = useRef<HTMLInputElement>(null);
  const [code, setCode] = useState('');
  const [demoCode, setDemoCode] = useState<string | null>(null);
  const { remaining, restart } = useCountdown(RESEND_SECONDS, false);
  const newCodeRef = useRef<HTMLButtonElement>(null);
  useFinePointerFocus(phoneRef, phone ? 'code' : 'phone');
  // The boxes lock when the code expires or runs out of tries: move on to the one thing left to do.
  useEffect(() => {
    if (status === 'expired' || status === 'exhausted') newCodeRef.current?.focus();
  }, [status]);

  async function sendCode(target: string, resend: boolean) {
    setPending(true);
    setServerError(null);
    try {
      const { data, error } = await authClient.phoneNumber.sendOtp({ phoneNumber: target });
      if (error) {
        setServerError(authErrorKey(error));
        return false;
      }
      setDemoCode(demoCodeOf(data));
      restart();
      setStatus('idle');
      setCode('');
      setBoxes((n) => n + 1);
      if (resend) toast({ title: t('resent'), tone: 'positive' });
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
    if (await sendCode(e164, false)) setPhone(e164);
  }

  async function verify(value: string) {
    if (!phone || pending || value.length !== 6) return;
    setPending(true);
    setStatus('verifying');
    setServerError(null);
    try {
      const { error } = await authClient.phoneNumber.verify({ phoneNumber: phone, code: value });
      if (error) {
        const key = authErrorKey(error);
        setServerError(key);
        if (key === 'expiredCode') setStatus('expired');
        else if (key === 'attemptsExhausted') setStatus('exhausted');
        else setStatus('idle');
        if (key === 'invalidCode') {
          setCode('');
          setBoxes((n) => n + 1);
        }
        return;
      }
      goTo(next ?? '/candidate');
    } catch {
      setServerError('network');
      setStatus('idle');
    } finally {
      setPending(false);
    }
  }

  const footerLink = (
    <Button asChild variant="link" size="sm" className="self-start">
      <Link href="/staff/sign-in">{t('staffLink')}</Link>
    </Button>
  );

  if (!phone) {
    return (
      <AuthFrame
        variant="portal"
        title={t('title')}
        subtitle={t('subtitle')}
        stepKey="phone"
        footer={footerLink}
      >
        <form onSubmit={onSubmitPhone} noValidate className="flex flex-col gap-6">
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
              leading={
                phoneInput.trim().startsWith('+') ? undefined : (
                  <span className="num text-headline font-normal text-text">
                    {t('countryCode')}
                  </span>
                )
              }
              boxClassName="h-14 text-headline"
              className="text-headline"
            />
          </Field>
          <Button type="submit" variant="primary" size="lg" loading={pending}>
            {t('sendCode')}
          </Button>
        </form>
      </AuthFrame>
    );
  }

  const locked = status === 'expired' || status === 'exhausted';
  return (
    <AuthFrame
      variant="portal"
      title={
        status === 'exhausted'
          ? t('exhaustedTitle')
          : status === 'expired'
            ? t('expiredTitle')
            : t('codeTitle')
      }
      subtitle={t.rich('codeSubtitle', {
        phone: formatPhone(phone),
        nowrap: (chunks) => <span className="whitespace-nowrap">{chunks}</span>,
      })}
      stepKey={`code`}
      footer={
        <Button
          variant="link"
          size="sm"
          className="self-start"
          onClick={() => {
            setPhone(null);
            setStatus('idle');
            setServerError(null);
          }}
        >
          {t('changeNumber')}
        </Button>
      }
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (locked) return void sendCode(phone, true);
          if (code.length === 6) void verify(code);
        }}
        noValidate
        className="flex flex-col gap-6"
      >
        <AuthError error={serverError} />
        <DemoCodeNotice code={demoCode} />
        <OtpInput
          key={boxes}
          size="lg"
          label={t('codeLabel')}
          autoFocus
          invalid={serverError === 'invalidCode'}
          disabled={locked}
          busy={pending}
          onChange={setCode}
          onComplete={(value) => void verify(value)}
        />
        {locked ? (
          <Button ref={newCodeRef} type="submit" variant="primary" size="lg" loading={pending}>
            {t('resend')}
          </Button>
        ) : (
          <>
            <Button type="submit" variant="primary" size="lg" loading={pending}>
              {t('verify')}
            </Button>
            {remaining > 0 ? (
              <p className="text-center text-callout text-text-2">
                {t('resendIn', { seconds: remaining })}
              </p>
            ) : (
              <Button
                variant="secondary"
                size="lg"
                disabled={pending}
                onClick={() => void sendCode(phone, true)}
              >
                {t('resend')}
              </Button>
            )}
          </>
        )}
      </form>
    </AuthFrame>
  );
}
