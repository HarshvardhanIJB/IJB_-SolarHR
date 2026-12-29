'use client';

import {
  Banner,
  Button,
  Card,
  CardHeader,
  CheckDraw,
  Checkbox,
  DescriptionList,
  FadeRise,
  Field,
  FileUploader,
  Input,
  RadioGroup,
  Stepper,
  Textarea,
  UploadList,
  WizardPage,
  toast,
  type UploadItem,
} from '@solarhr/ui';
import { RESUME_MAX_BYTES, RESUME_MEDIA_TYPES } from '@solarhr/module-recruitment/client';
import type { PublicOpening } from '@solarhr/module-recruitment';
import { ArrowLeft, ArrowRight, CheckCircle2, Send } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { TRPCClientError } from '@trpc/client';
import { formatPhone } from '../../lib/phone';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { ScreeningStep, screeningProblem } from '../hiring/screening-step';

const BASE_STEPS = ['contact', 'experience', 'resume', 'consent', 'review'] as const;
/** `questions` is added after `experience` when the opening asks screening questions (WP-15). */
type Step = (typeof BASE_STEPS)[number] | 'questions';

interface Answers {
  fullName: string;
  email: string;
  years: string;
  location: string;
  notice: string;
  solar: 'yes' | 'no' | '';
  solarYears: string;
  summary: string;
  resume: { documentId: string; fileName: string; sizeBytes: number } | null;
  consent: boolean;
  /** Answers to the opening's screening questions, by question key. */
  screening: Record<string, string>;
}

const blank = (name: string): Answers => ({
  fullName: name,
  email: '',
  years: '',
  location: '',
  notice: '',
  solar: '',
  solarYears: '',
  summary: '',
  resume: null,
  consent: false,
  screening: {},
});

const storeKey = (slug: string) => `careers-apply:${slug}`;
const MB = 1024 * 1024;

/** Upload with progress (fetch cannot report it). Resolves with the stored document. */
function uploadResume(
  file: File,
  slug: string,
  onProgress: (fraction: number) => void,
): Promise<{ documentId: string; fileName: string; sizeBytes: number }> {
  return new Promise((resolve, reject) => {
    const body = new FormData();
    body.set('file', file);
    body.set('slug', slug);
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/careers/resume');
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => {
      try {
        const json = JSON.parse(xhr.responseText) as Record<string, unknown>;
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve(json as { documentId: string; fileName: string; sizeBytes: number });
        } else reject(new Error(String(json.error ?? 'errors.documents.empty')));
      } catch {
        reject(new Error('errors.internal'));
      }
    };
    xhr.onerror = () => reject(new Error('network'));
    xhr.send(body);
  });
}

/**
 * The application, one step per screen: details, experience, resume, consent, review, and a calm
 * confirmation. The phone was verified before arriving here (candidate sign-in), so everything
 * sent belongs to that verified account. What has been typed survives a reload (this tab only).
 */
export function ApplyWizard({
  opening,
  consent,
  initialName,
  trackingRef,
}: {
  opening: PublicOpening;
  consent: { version: string; purpose: string; text: string };
  initialName: string;
  trackingRef?: string;
}) {
  const t = useTranslations('hiring.careers.apply');
  const te = useTranslations('hiring.careers.errors');
  const me = trpc.careers.me.useQuery(undefined, { retry: false, staleTime: 60_000 });
  const asked = trpc.interviews.screening.forApplicant.useQuery(
    { slug: opening.slug },
    { retry: false, staleTime: 60_000 },
  );
  const questions = asked.data ?? [];
  const STEPS: readonly Step[] = questions.length
    ? ['contact', 'experience', 'questions', 'resume', 'consent', 'review']
    : BASE_STEPS;
  const [index, setIndex] = useState(0);
  const [direction, setDirection] = useState<1 | -1>(1);
  const [a, setA] = useState<Answers>(() => blank(initialName));
  const [touched, setTouched] = useState(false);
  const [upload, setUpload] = useState<UploadItem | null>(null);
  const [done, setDone] = useState<{ number: string } | null>(null);
  const hydrated = useRef(false);
  const headingRef = useRef<HTMLDivElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const [refusals, setRefusals] = useState(0);

  // Restore what was typed before a reload; save as it changes.
  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(storeKey(opening.slug));
      if (saved)
        setA({ ...blank(initialName), ...(JSON.parse(saved) as Partial<Answers>), consent: false });
    } catch {
      // Storage can be blocked; the form still works.
    }
    hydrated.current = true;
  }, [opening.slug, initialName]);
  useEffect(() => {
    if (!hydrated.current || done) return;
    try {
      sessionStorage.setItem(storeKey(opening.slug), JSON.stringify(a));
    } catch {
      // ignore
    }
  }, [a, opening.slug, done]);

  const set = <K extends keyof Answers>(key: K, value: Answers[K]) =>
    setA((s) => ({ ...s, [key]: value }));
  const step: Step = STEPS[index]!;

  // A new screen starts at its heading, for keyboard and screen-reader users. Done when the step
  // has mounted (not on a timer after the click), and never pulling focus away from a control of
  // the new step that the person has already reached.
  const firstStep = useRef(true);
  useEffect(() => {
    if (firstStep.current) {
      firstStep.current = false;
      return;
    }
    const heading = headingRef.current;
    const active = document.activeElement;
    if (heading && !heading.closest('form')?.contains(active)) heading.focus();
  }, [step]);

  // A refused "Continue" takes the focus to the first field that needs attention.
  useEffect(() => {
    if (refusals > 0) formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [refusals]);

  const apply = trpc.careers.submit.useMutation();

  const errorText = (error: unknown): string => {
    const message =
      error instanceof TRPCClientError
        ? String(error.message)
        : error instanceof Error
          ? error.message
          : '';
    const key = message.replace(/^errors\./, '');
    return key && te.has(key as never) ? te(key as never) : te('generic');
  };

  const problem = (s: Step): string | null => {
    if (s === 'contact') {
      if (a.fullName.trim().length < 2) return 'name';
      if (a.email.trim() && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(a.email.trim())) return 'email';
    }
    if (s === 'experience') {
      const years = Number(a.years);
      if (a.years.trim() === '' || Number.isNaN(years) || years < 0 || years > 60) return 'years';
      if (a.location.trim().length < 2) return 'location';
      const notice = Number(a.notice);
      if (a.notice.trim() === '' || Number.isNaN(notice) || notice < 0 || notice > 365)
        return 'notice';
      if (!a.solar) return 'solar';
      if (a.solar === 'yes') {
        const sy = Number(a.solarYears);
        if (a.solarYears.trim() === '' || Number.isNaN(sy) || sy < 0) return 'solarYears';
        if (sy > years) return 'solarExceeds';
      }
    }
    if (s === 'questions' && screeningProblem(questions, a.screening)) return 'questions';
    if (s === 'resume' && !a.resume) return 'resume';
    if (s === 'consent' && !a.consent) return 'consent';
    return null;
  };

  const go = (delta: 1 | -1) => {
    if (delta === 1) {
      setTouched(true);
      if (problem(step)) {
        setRefusals((n) => n + 1);
        return;
      }
    }
    setTouched(false);
    setDirection(delta);
    setIndex((i) => Math.min(STEPS.length - 1, Math.max(0, i + delta)));
  };

  const pickFile = async (files: File[]) => {
    const file = files[0];
    if (!file) return;
    const item = (patch: Partial<UploadItem>): UploadItem => ({
      id: 'resume',
      name: file.name,
      size: `${(file.size / MB).toFixed(1)} MB`,
      status: 'uploading',
      progress: 0,
      ...patch,
    });
    if (!(RESUME_MEDIA_TYPES as readonly string[]).includes(file.type)) {
      setUpload(item({ status: 'error', message: te('mediaTypeNotAllowed') }));
      return;
    }
    if (file.size > RESUME_MAX_BYTES) {
      setUpload(item({ status: 'error', message: te('tooLarge') }));
      return;
    }
    setUpload(item({}));
    try {
      const stored = await uploadResume(file, opening.slug, (progress) =>
        setUpload(item({ progress })),
      );
      set('resume', stored);
      setUpload(item({ status: 'done', progress: 1, message: t('resume.stored') }));
    } catch (error) {
      set('resume', null);
      setUpload(item({ status: 'error', message: errorText(error) }));
    }
  };

  const submit = async () => {
    for (const s of STEPS) {
      if (problem(s)) {
        setTouched(true);
        setIndex(STEPS.indexOf(s));
        return;
      }
    }
    try {
      const years = Number(a.years);
      const result = await apply.mutateAsync({
        slug: opening.slug,
        fullName: a.fullName.trim(),
        ...(a.email.trim() ? { email: a.email.trim() } : {}),
        totalExperienceYears: years,
        currentLocation: a.location.trim(),
        noticePeriodDays: Number(a.notice),
        solarExperience: a.solar === 'yes',
        ...(a.solar === 'yes' ? { solarExperienceYears: Number(a.solarYears) } : {}),
        ...(a.summary.trim() ? { experienceSummary: a.summary.trim() } : {}),
        ...(questions.length
          ? {
              screeningAnswers: Object.fromEntries(
                Object.entries(a.screening).filter(([, v]) => v.trim() !== ''),
              ),
            }
          : {}),
        resumeDocumentId: a.resume!.documentId,
        consentAccepted: true,
        consentVersion: consent.version,
        ...(trackingRef ? { trackingRef } : {}),
      });
      try {
        sessionStorage.removeItem(storeKey(opening.slug));
      } catch {
        // ignore
      }
      setDone({ number: result.number });
    } catch (error) {
      toast({ title: errorText(error), tone: 'negative' });
    }
  };

  if (done) return <Confirmation opening={opening} number={done.number} />;

  const phone = me.data?.phone ? formatPhone(me.data.phone) : null;
  const message = (field: string) =>
    touched && problem(step) === field ? te(`field.${field as 'name'}`) : undefined;
  const stepLabels = [
    { id: 'verify', label: t('steps.verify') },
    ...STEPS.map((id) => ({ id, label: t(`steps.${id}`) })),
  ];

  return (
    <WizardPage
      header={{
        title: t('heading', { title: opening.title }),
        subtitle: `${opening.department} · ${opening.location}`,
        back: { href: `/careers/${opening.slug}`, label: t('toJob') },
      }}
      stepper={<Stepper label={t('steps.label')} current={index + 1} steps={stepLabels} />}
      stepKey={step}
      direction={direction}
      summary={
        <Card className="hidden lg:block">
          <CardHeader title={t('summary.title')} subtitle={t('summary.hint')} />
          <DescriptionList
            items={[
              { label: t('summary.role'), value: opening.title },
              { label: t('summary.department'), value: opening.department },
              { label: t('summary.location'), value: opening.location },
              {
                label: t('summary.phone'),
                value: phone ? <span className="num">{phone}</span> : '—',
              },
            ]}
          />
        </Card>
      }
      footer={
        <>
          <Button
            variant="ghost"
            leading={<ArrowLeft />}
            disabled={index === 0}
            onClick={() => go(-1)}
          >
            {t('back')}
          </Button>
          {step === 'review' ? (
            <Button
              variant="primary"
              size="lg"
              leading={<Send />}
              loading={apply.isPending}
              onClick={() => void submit()}
              data-testid="submit-application"
            >
              {t('submit')}
            </Button>
          ) : (
            <Button variant="primary" size="lg" trailing={<ArrowRight />} onClick={() => go(1)}>
              {t('continue')}
            </Button>
          )}
        </>
      }
    >
      <form
        ref={formRef}
        className="flex flex-col gap-6"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (step === 'review') void submit();
          else go(1);
        }}
      >
        <div ref={headingRef} tabIndex={-1} className="outline-none">
          <h2 className="text-title-2">{t(`${step}.title`)}</h2>
          <p className="mt-1 text-body text-text-2">{t(`${step}.body`)}</p>
        </div>
        {/* The screening questions failed to load: say so, so the step is not silently left out. */}
        {asked.isError && <LoadError query={asked} />}

        {step === 'contact' && (
          <div className="flex flex-col gap-4">
            <div className="flex items-start gap-2 border-b border-border pb-4">
              <CheckCircle2
                aria-hidden="true"
                className="mt-[2px] size-[20px] shrink-0 text-positive"
              />
              <div className="min-w-0">
                <p className="text-body font-medium">{t('contact.verifiedTitle')}</p>
                <p className="num text-callout text-text-2">
                  {phone ? t('contact.verifiedBody', { phone }) : t('contact.verifiedNoPhone')}
                </p>
              </div>
            </div>
            <Field
              label={t('contact.name')}
              required
              {...(message('name') ? { error: message('name')! } : {})}
            >
              <Input
                value={a.fullName}
                onChange={(e) => set('fullName', e.target.value)}
                autoComplete="name"
                maxLength={120}
                boxClassName="h-12"
              />
            </Field>
            <Field
              label={t('contact.email')}
              optionalLabel={t('optional')}
              hint={t('contact.emailHint')}
              {...(message('email') ? { error: message('email')! } : {})}
            >
              <Input
                type="email"
                inputMode="email"
                value={a.email}
                onChange={(e) => set('email', e.target.value)}
                autoComplete="email"
                maxLength={200}
                boxClassName="h-12"
              />
            </Field>
          </div>
        )}

        {step === 'experience' && (
          <div className="flex flex-col gap-4">
            <Field
              label={t('experience.years')}
              required
              {...(message('years') ? { error: message('years')! } : {})}
            >
              <Input
                type="number"
                inputMode="decimal"
                min={0}
                max={60}
                step={0.5}
                value={a.years}
                onChange={(e) => set('years', e.target.value)}
                boxClassName="h-12"
              />
            </Field>
            <Field
              label={t('experience.location')}
              required
              {...(message('location') ? { error: message('location')! } : {})}
            >
              <Input
                value={a.location}
                onChange={(e) => set('location', e.target.value)}
                autoComplete="address-level2"
                maxLength={120}
                boxClassName="h-12"
              />
            </Field>
            <Field
              label={t('experience.notice')}
              hint={t('experience.noticeHint')}
              required
              {...(message('notice') ? { error: message('notice')! } : {})}
            >
              <Input
                type="number"
                inputMode="numeric"
                min={0}
                max={365}
                value={a.notice}
                onChange={(e) => set('notice', e.target.value)}
                boxClassName="h-12"
              />
            </Field>
            <Field
              label={t('experience.solar')}
              required
              {...(message('solar') ? { error: message('solar')! } : {})}
            >
              <RadioGroup
                value={a.solar}
                onValueChange={(v) => set('solar', v as 'yes' | 'no')}
                aria-label={t('experience.solar')}
                options={[
                  { value: 'yes', label: t('experience.yes') },
                  { value: 'no', label: t('experience.no') },
                ]}
              />
            </Field>
            {a.solar === 'yes' && (
              <Field
                label={t('experience.solarYears')}
                required
                {...(message('solarYears') || message('solarExceeds')
                  ? { error: (message('solarYears') ?? message('solarExceeds'))! }
                  : {})}
              >
                <Input
                  type="number"
                  inputMode="decimal"
                  min={0}
                  max={60}
                  step={0.5}
                  value={a.solarYears}
                  onChange={(e) => set('solarYears', e.target.value)}
                  boxClassName="h-12"
                />
              </Field>
            )}
            <Field
              label={t('experience.summary')}
              optionalLabel={t('optional')}
              hint={t('experience.summaryHint')}
            >
              <Textarea
                value={a.summary}
                onChange={(e) => set('summary', e.target.value)}
                rows={4}
                maxLength={1500}
              />
            </Field>
          </div>
        )}

        {step === 'questions' && (
          <ScreeningStep
            questions={questions}
            values={a.screening}
            onChange={(key, value) =>
              setA((s) => ({ ...s, screening: { ...s.screening, [key]: value } }))
            }
            showProblems={touched}
          />
        )}

        {step === 'resume' && (
          <div className="flex flex-col gap-4">
            <FileUploader
              onFiles={(files) => void pickFile(files)}
              accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
              title={t('resume.zone')}
              hint={t('resume.hint')}
              disabled={upload?.status === 'uploading'}
            />
            {upload && (
              <UploadList
                items={[upload]}
                onRemove={() => {
                  setUpload(null);
                  set('resume', null);
                }}
              />
            )}
            {!upload && a.resume && (
              <UploadList
                items={[
                  {
                    id: 'resume',
                    name: a.resume.fileName,
                    size: `${(a.resume.sizeBytes / MB).toFixed(1)} MB`,
                    status: 'done',
                    message: t('resume.stored'),
                  },
                ]}
                onRemove={() => set('resume', null)}
              />
            )}
            {message('resume') && (
              <p role="alert" className="text-callout text-negative-ink">
                {message('resume')}
              </p>
            )}
          </div>
        )}

        {step === 'consent' && (
          <div className="flex flex-col gap-4">
            <Banner tone="info" title={t('consent.purposeTitle')}>
              <span data-testid="consent-text">{consent.text}</span>
            </Banner>
            <Checkbox
              checked={a.consent}
              onCheckedChange={(v) => set('consent', v === true)}
              label={t('consent.agree')}
            />
            {message('consent') && (
              <p role="alert" className="text-callout text-negative-ink">
                {message('consent')}
              </p>
            )}
          </div>
        )}

        {step === 'review' && (
          <div className="flex flex-col gap-4">
            <DescriptionList
              columns={2}
              items={[
                { label: t('contact.name'), value: a.fullName },
                {
                  label: t('summary.phone'),
                  value: phone ? <span className="num">{phone}</span> : '—',
                },
                { label: t('contact.email'), value: a.email || '—' },
                { label: t('experience.years'), value: <span className="num">{a.years}</span> },
                { label: t('experience.location'), value: a.location },
                { label: t('experience.notice'), value: <span className="num">{a.notice}</span> },
                {
                  label: t('experience.solar'),
                  value:
                    a.solar === 'yes'
                      ? t('review.solarYes', { years: a.solarYears })
                      : t('experience.no'),
                },
                { label: t('steps.resume'), value: a.resume?.fileName ?? '—' },
              ]}
            />
            {a.summary && <p className="whitespace-pre-wrap text-body text-text-2">{a.summary}</p>}
            <Banner tone="info" title={t('review.consentTitle')}>
              {t('review.consentBody')}
            </Banner>
          </div>
        )}
        {/* Enter submits the step; the visible buttons are in the footer. */}
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </WizardPage>
  );
}

/** The confirmation: a drawn check, the reference to quote, and what happens next. */
function Confirmation({ opening, number }: { opening: PublicOpening; number: string }) {
  const t = useTranslations('hiring.careers.apply.done');
  return (
    <FadeRise className="mx-auto flex max-w-(--container-reading) flex-col items-start gap-5 px-4 py-6">
      <CheckDraw size={56} label={t('checkLabel')} />
      <h1 className="text-title-1 md:text-display" data-testid="application-confirmed">
        {t('title')}
      </h1>
      <p className="text-body text-text-2">{t('body', { title: opening.title })}</p>
      <div className="w-full border-y border-border py-4">
        <p className="text-callout text-text-2">{t('reference')}</p>
        <p className="code break-all text-title-2" data-testid="application-number">
          {number}
        </p>
      </div>
      <p className="text-body text-text-2">{t('next')}</p>
      <div className="mt-2 flex w-full flex-col gap-2 sm:flex-row">
        <Button asChild variant="primary" size="lg">
          <Link href="/candidate/applications">{t('mine')}</Link>
        </Button>
        <Button asChild size="lg">
          <Link href="/careers">{t('more')}</Link>
        </Button>
      </div>
    </FadeRise>
  );
}
