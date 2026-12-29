'use client';

import {
  Banner,
  Button,
  Card,
  Checkbox,
  Field,
  Input,
  SegmentedControl,
  Skeleton,
  cn,
  formatDate,
  toast,
} from '@solarhr/ui';
import { CheckCircle2, ExternalLink } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { SignaturePad, type SignaturePadHandle } from '../offers/signature-pad';
import { BOX } from './fields';
import { useFlow, type FormKind } from './flow';
import { KIT_PATHS } from './kit-shared';
import { errorCode, useOnboardingError, useT } from './hooks';
import { useUserActive } from '../../lib/user-activity';
import { useSignatureMethods } from '../signature-methods';

interface FormStatus {
  id: string | null;
  renderState: 'queued' | 'rendering' | 'ready' | 'failed' | null;
  signState: 'unsigned' | 'signed' | 'paper' | null;
  stale: boolean;
  signedCurrent: boolean;
  signedAt: string | null;
}

/**
 * The generated declaration of a section: read it as it will print, wait for the signature page to be
 * made, then sign with a typed name or a drawn signature. The candidate signs; where that is not possible
 * HR files the form signed on paper (the scan is uploaded against the form's item first, then recorded).
 */
export function FormSignPanel({
  kind,
  itemKey,
  saveFirst,
}: {
  kind: FormKind;
  itemKey: string;
  /** Writes the data on the screen before the form is made from it. */
  saveFirst: () => Promise<void>;
}) {
  const t = useT('form');
  const flow = useFlow();
  const errorText = useOnboardingError();
  const query = flow.useSection(itemKey);
  const { form, kitForm } = (query.data?.data ?? {}) as {
    form?: FormStatus;
    /** The company's own version of this declaration, where its kit has one. */
    kitForm?: string | null;
  };
  const [html, setHtml] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { method, setMethod, offered } = useSignatureMethods();
  const [name, setName] = useState('');
  const [agree, setAgree] = useState(false);
  const [ink, setInk] = useState(false);
  const pad = useRef<SignaturePadHandle>(null);
  const fail = (error: unknown) =>
    toast({
      title:
        errorCode(error) === 'errors.onboarding.incomplete' ? t('incomplete') : errorText(error),
      tone: 'negative',
    });

  // While the signature page is being made, look again every few seconds.
  const waiting = form?.renderState === 'queued' || form?.renderState === 'rendering';
  const active = useUserActive();
  useEffect(() => {
    if (!waiting || !active) return;
    const timer = setInterval(() => void query.refetch(), 2500);
    return () => clearInterval(timer);
  }, [waiting, active, query]);

  const review = async () => {
    setBusy(true);
    try {
      await saveFirst();
      await flow.prepareForm(kind);
      setHtml(await flow.previewForm(kind));
      await query.refetch();
    } catch (error) {
      fail(error);
    } finally {
      setBusy(false);
    }
  };
  const sign = async () => {
    setBusy(true);
    try {
      await flow.signForm?.(kind, {
        method,
        consentAccepted: true,
        ...(method === 'typed'
          ? { typedName: name.trim() }
          : { drawnPng: pad.current?.toPngBase64() ?? '' }),
      });
      toast({ title: t('signedToast'), tone: 'positive' });
      setHtml(null);
      await query.refetch();
    } catch (error) {
      fail(error);
    } finally {
      setBusy(false);
    }
  };
  const openSigned = async () => {
    try {
      window.open(await flow.formLink(kind), '_blank', 'noopener');
    } catch (error) {
      fail(error);
    }
  };
  const record = async () => {
    setBusy(true);
    try {
      await flow.recordPaper?.(kind);
      toast({ title: t('paperRecorded'), tone: 'positive' });
      await query.refetch();
    } catch (error) {
      fail(error);
    } finally {
      setBusy(false);
    }
  };

  const ready = form?.renderState === 'ready' && !form.stale && form.signState === 'unsigned';
  const signed = form?.signedCurrent === true;
  const ok = method === 'typed' ? name.trim().length >= 2 && agree : ink && agree;

  // The company's own form stands for this declaration: it is signed with the other company forms.
  // A declaration already signed on the product's own form stays as it is.
  if (kitForm && !form?.signedCurrent) {
    const own = flow.mode !== 'hr';
    return (
      <Card
        padding="md"
        className={cn('flex flex-col gap-3', !own && 'bg-surface-2')}
        data-testid={`form-${kind}`}
      >
        <h3 className="text-headline">{t('companyTitle')}</h3>
        <p className={cn('text-text-2', own ? 'text-body' : 'text-callout')}>
          {t('companyBody', { code: kitForm })}
        </p>
        {flow.mode !== 'hr' && (
          <Button asChild variant="secondary">
            <Link href={KIT_PATHS.candidate}>{t('companyOpen')}</Link>
          </Button>
        )}
      </Card>
    );
  }

  if (flow.mode === 'hr') {
    return (
      <Card padding="md" className="flex flex-col gap-3 bg-surface-2" data-testid={`form-${kind}`}>
        <h3 className="text-headline">{t('hrTitle')}</h3>
        <p className="text-callout text-text-2">{t('hrBody')}</p>
        {signed && (
          <Banner
            tone="positive"
            title={form?.signState === 'paper' ? t('signedPaper') : t('signedTitle')}
          >
            {form?.signedAt
              ? t('signedOn', { date: formatDate(form.signedAt.slice(0, 10)) })
              : null}
          </Banner>
        )}
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button variant="secondary" loading={busy} onClick={() => void review()}>
            {t('hrPreview')}
          </Button>
          <Button
            variant="primary"
            loading={busy}
            onClick={() => void record()}
            data-testid={`paper-${kind}`}
          >
            {t('hrRecord')}
          </Button>
        </div>
        {html && (
          <iframe
            title={t('previewTitle')}
            sandbox=""
            srcDoc={html}
            className="h-[60vh] w-full rounded-card border border-border bg-surface"
          />
        )}
      </Card>
    );
  }

  return (
    <Card
      padding="md"
      className="flex flex-col gap-4"
      data-testid={`form-${kind}`}
      data-state={signed ? 'signed' : (form?.renderState ?? 'none')}
    >
      <h3 className="text-headline">{t('title')}</h3>
      {signed ? (
        <p className="flex items-center gap-2 text-body text-positive-ink">
          <CheckCircle2 aria-hidden="true" className="size-[20px] shrink-0" />
          <span className="num" data-testid="form-signed">
            {form?.signedAt
              ? t('signedOn', { date: formatDate(form.signedAt.slice(0, 10)) })
              : t('signedTitle')}
          </span>
        </p>
      ) : (
        <p className="text-body text-text-2">{t('body')}</p>
      )}
      {form?.stale && !signed && (
        <Banner tone="warning" title={t('staleTitle')}>
          {t('staleBody')}
        </Banner>
      )}
      {signed ? (
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button
            variant="secondary"
            leading={<ExternalLink aria-hidden="true" />}
            onClick={() => void openSigned()}
          >
            {t('openSigned')}
          </Button>
        </div>
      ) : (
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button
            variant={html ? 'secondary' : 'primary'}
            loading={busy}
            onClick={() => void review()}
            data-testid={`review-${kind}`}
          >
            {html ? t('refresh') : t('review')}
          </Button>
        </div>
      )}
      {html && !signed && (
        <iframe
          title={t('previewTitle')}
          sandbox=""
          srcDoc={html}
          data-testid="form-preview"
          className="h-[60vh] w-full rounded-card border border-border bg-surface"
        />
      )}
      {html && !signed && waiting && (
        <div className="flex flex-col gap-2" data-testid="form-preparing" aria-live="polite">
          <p className="text-body text-text-2">{t('preparing')}</p>
          <Skeleton className="h-12 w-full" rounded="card" />
        </div>
      )}
      {html && ready && (
        <div className="flex flex-col gap-4" data-testid="sign-panel">
          {offered.length > 1 && (
            <SegmentedControl
              aria-label={t('method')}
              value={method}
              onValueChange={setMethod}
              options={offered.map((value) => ({ value, label: t(value) }))}
              fullWidth
            />
          )}
          {method === 'typed' ? (
            <Field label={t('typedLabel')} hint={t('typedHint')}>
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                boxClassName={BOX}
                data-testid="typed-name"
                autoComplete="off"
              />
            </Field>
          ) : (
            <SignaturePad
              label={t('padLabel')}
              clearLabel={t('padClear')}
              hint={t('padHint')}
              onChange={setInk}
              handle={pad}
            />
          )}
          <Checkbox
            checked={agree}
            onCheckedChange={(v) => setAgree(v === true)}
            label={t('agree')}
            data-testid="sign-agree"
          />
          <Button
            variant="primary"
            loading={busy}
            disabled={!ok}
            onClick={() => void sign()}
            data-testid={`sign-${kind}`}
          >
            {t('sign')}
          </Button>
        </div>
      )}
      {form?.renderState === 'failed' && (
        <Banner tone="negative" title={t('failedTitle')}>
          {t('failedBody')}
        </Banner>
      )}
    </Card>
  );
}
