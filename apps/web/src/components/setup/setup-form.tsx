'use client';

import { Banner, Button, Field, Input } from '@solarhr/ui';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AuthFrame } from '../auth/auth-frame';
import { PasswordField } from '../auth/password-field';

type FieldName =
  | 'code'
  | 'organisationName'
  | 'entity.code'
  | 'entity.legalName'
  | 'entity.pan'
  | 'entity.addressLine1'
  | 'entity.city'
  | 'entity.stateCode'
  | 'entity.pincode'
  | 'administrator.name'
  | 'administrator.email'
  | 'administrator.phoneNumber'
  | 'administrator.password'
  | 'confirm';

type Values = Record<FieldName, string>;

const EMPTY: Values = {
  code: '',
  organisationName: '',
  'entity.code': '',
  'entity.legalName': '',
  'entity.pan': '',
  'entity.addressLine1': '',
  'entity.city': '',
  'entity.stateCode': '',
  'entity.pincode': '',
  'administrator.name': '',
  'administrator.email': '',
  'administrator.phoneNumber': '',
  'administrator.password': '',
  confirm: '',
};

/** Every field must be filled except these; `confirm` is checked against the password. */
const OPTIONAL: FieldName[] = ['administrator.phoneNumber', 'confirm'];

/** The input's `name` where it differs from the field's. */
const INPUT_NAME: Partial<Record<FieldName, string>> = { 'administrator.password': 'password' };

/** Field errors arrive as translation keys under `errors.*`; this screen words the ones it can. */
type FieldError =
  | 'required'
  | 'entityCode'
  | 'pan'
  | 'stateCode'
  | 'pincode'
  | 'passwordLength'
  | 'email'
  | 'phone';

const FIELD_ERROR: Record<string, FieldError> = {
  'errors.setup.required': 'required',
  'errors.setup.entityCode': 'entityCode',
  'errors.setup.pan': 'pan',
  'errors.setup.stateCode': 'stateCode',
  'errors.setup.pincode': 'pincode',
  'errors.setup.passwordLength': 'passwordLength',
  'errors.core.user.email': 'email',
  'errors.core.user.phone': 'phone',
};

type Problem = 'wrongCode' | 'rateLimited' | 'gone' | 'generic' | 'network';

/**
 * The first run of a real site: the one-time setup code, the organisation, its first legal entity
 * and the first administrator, whose password is typed twice here and never leaves this form
 * except to the server. After it, the administrator signs in and is asked to set up the
 * authenticator app before anything else.
 */
export function SetupForm({ minLength }: { minLength: number }) {
  const t = useTranslations('auth.firstRun');
  const [values, setValues] = useState<Values>(EMPTY);
  const [errors, setErrors] = useState<Partial<Record<FieldName, string>>>({});
  const [problem, setProblem] = useState<Problem | null>(null);
  const [pending, setPending] = useState(false);
  const [done, setDone] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const bannerRef = useRef<HTMLDivElement>(null);
  // The form is long: a problem shown at its top must be brought into view.
  useEffect(() => {
    if (problem) bannerRef.current?.scrollIntoView({ block: 'nearest' });
  }, [problem]);

  /** Focuses the first field, in screen order, that has an error. */
  function focusFirst(found: Partial<Record<FieldName, string>>) {
    const names = new Set(Object.keys(found).map((n) => INPUT_NAME[n as FieldName] ?? n));
    const inputs = [...(formRef.current?.querySelectorAll('input') ?? [])];
    inputs.find((input) => names.has(input.name))?.focus();
  }

  const set = (name: FieldName) => (value: string) => setValues((v) => ({ ...v, [name]: value }));
  const text = (
    name: FieldName,
    props: {
      type?: 'email' | 'tel';
      autoComplete?: string;
      inputMode?: 'email' | 'tel' | 'numeric';
      autoCapitalize?: 'characters';
      spellCheck?: false;
    } = {},
  ) => (
    <Field
      label={t(`fields.${name}`)}
      error={errors[name]}
      required={name !== 'administrator.phoneNumber'}
    >
      <Input
        name={name}
        value={values[name]}
        {...props}
        autoComplete={props.autoComplete ?? 'off'}
        onChange={(event) => set(name)(event.target.value)}
      />
    </Field>
  );

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setProblem(null);
    const local: Partial<Record<FieldName, string>> = {};
    for (const name of Object.keys(EMPTY) as FieldName[]) {
      if (!OPTIONAL.includes(name) && !values[name].trim()) local[name] = t('errors.required');
    }
    if (values['administrator.password'] && values['administrator.password'].length < minLength)
      local['administrator.password'] = t('errors.passwordLength', { min: minLength });
    if (values.confirm !== values['administrator.password']) local.confirm = t('errors.confirm');
    setErrors(local);
    if (Object.keys(local).length > 0) return focusFirst(local);
    setPending(true);
    try {
      const response = await fetch('/api/setup', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          code: values.code.trim(),
          organisationName: values.organisationName,
          entity: {
            code: values['entity.code'],
            legalName: values['entity.legalName'],
            pan: values['entity.pan'],
            addressLine1: values['entity.addressLine1'],
            city: values['entity.city'],
            stateCode: values['entity.stateCode'],
            pincode: values['entity.pincode'],
          },
          administrator: {
            name: values['administrator.name'],
            email: values['administrator.email'],
            phoneNumber: values['administrator.phoneNumber'] || undefined,
            password: values['administrator.password'],
          },
        }),
      });
      if (response.ok) {
        setValues(EMPTY);
        setDone(true);
        return;
      }
      if (response.status === 404) setProblem('gone');
      else if (response.status === 403) setProblem('wrongCode');
      else if (response.status === 429) setProblem('rateLimited');
      else if (response.status === 422) {
        const { fields } = (await response.json()) as { fields?: Record<string, string> };
        const next: Partial<Record<FieldName, string>> = {};
        for (const [name, key] of Object.entries(fields ?? {})) {
          const reason = FIELD_ERROR[key] ?? 'required';
          next[name as FieldName] =
            reason === 'passwordLength'
              ? t('errors.passwordLength', { min: minLength })
              : t(`errors.${reason}`);
        }
        setErrors(next);
        focusFirst(next);
      } else setProblem('generic');
    } catch {
      setProblem('network');
    } finally {
      setPending(false);
    }
  }

  if (done) {
    return (
      <AuthFrame title={t('doneTitle')} subtitle={t('doneSubtitle')} stepKey="done">
        <Button asChild variant="primary" size="lg">
          <Link href="/staff/sign-in">{t('signIn')}</Link>
        </Button>
      </AuthFrame>
    );
  }

  return (
    <AuthFrame title={t('title')} subtitle={t('subtitle')} stepKey="form">
      <form ref={formRef} onSubmit={onSubmit} noValidate className="flex flex-col gap-5">
        {problem && (
          <div ref={bannerRef}>
            <Banner tone="negative" title={t(`problems.${problem}`)} />
          </div>
        )}
        <Field label={t('fields.code')} hint={t('codeHint')} error={errors.code} required>
          <Input
            name="code"
            type="password"
            autoComplete="off"
            autoFocus
            spellCheck={false}
            value={values.code}
            onChange={(event) => set('code')(event.target.value)}
          />
        </Field>
        <h2 className="text-headline">{t('sections.organisation')}</h2>
        {text('organisationName', { autoComplete: 'organization' })}
        <h2 className="text-headline">{t('sections.entity')}</h2>
        {text('entity.legalName')}
        {text('entity.code', { autoCapitalize: 'characters', spellCheck: false })}
        {text('entity.pan', { autoCapitalize: 'characters', spellCheck: false })}
        {text('entity.addressLine1', { autoComplete: 'street-address' })}
        {text('entity.city')}
        {text('entity.stateCode', { autoCapitalize: 'characters', spellCheck: false })}
        {text('entity.pincode', { inputMode: 'numeric' })}
        <h2 className="text-headline">{t('sections.administrator')}</h2>
        {text('administrator.name', { autoComplete: 'name' })}
        {text('administrator.email', {
          type: 'email',
          autoComplete: 'email',
          inputMode: 'email',
          spellCheck: false,
        })}
        {text('administrator.phoneNumber', { type: 'tel', autoComplete: 'tel', inputMode: 'tel' })}
        <PasswordField
          label={t('fields.administrator.password')}
          hint={t('passwordHint', { min: minLength })}
          value={values['administrator.password']}
          onChange={set('administrator.password')}
          error={errors['administrator.password']}
          autoComplete="new-password"
          name="password"
        />
        <PasswordField
          label={t('fields.confirm')}
          value={values.confirm}
          onChange={set('confirm')}
          error={errors.confirm}
          autoComplete="new-password"
          name="confirm"
        />
        <Button type="submit" variant="primary" size="lg" loading={pending}>
          {t('submit')}
        </Button>
      </form>
    </AuthFrame>
  );
}
