'use client';

import { Banner, Button, Card, EmptyState, Skeleton, toast } from '@solarhr/ui';
import { ArrowLeft } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useState } from 'react';
import { trpc } from '../../trpc/client';
import { failedToLoad } from '../../lib/load-error-kind';
import { LoadError } from '../load-error';
import { useOnboardingError, useT } from './hooks';
import {
  KitStatusBadge,
  MissingList,
  PagePreview,
  PendingFile,
  QuestionFields,
  ScanUpload,
  SlotRow,
  useAnswers,
  useWhilePreparing,
  type KitForm,
  type KitView,
} from './kit-shared';

/*
 * The joiner's side of the company's forms, on a phone or at a desk: the company's questions once
 * (everything else comes from the steps they already filled), then each form to read, sign online or
 * print, sign on paper and upload.
 */

export function CandidateKitPage() {
  const t = useT('kit.candidate');
  const query = trpc.joiningKit.candidate.get.useQuery(undefined, { retry: false });
  if (query.isLoading) return <Skeleton className="h-96 w-full" rounded="card" />;
  if (failedToLoad(query)) return <LoadError query={query} />;
  const view = query.data;
  if (!view || !view.configured) {
    return (
      <Card>
        <EmptyState illustration="inbox" title={t('noneTitle')} description={t('noneBody')} />
      </Card>
    );
  }
  return (
    <div className="flex flex-col gap-5" data-testid="kit-candidate">
      <Button asChild variant="ghost" size="sm" className="self-start">
        <Link href="/candidate/onboarding">
          <ArrowLeft aria-hidden="true" className="size-4" />
          {t('back')}
        </Link>
      </Button>
      <header>
        <h1 className="text-title-2">{t('title')}</h1>
        <p className="mt-1 text-callout text-text-2" data-testid="kit-progress">
          {t('progress', view.progress)}
        </p>
      </header>
      {query.isError && <LoadError query={query} />}
      <Questions view={view} />
      <Forms view={view} />
      <WholeKit />
    </div>
  );
}

function Questions({ view }: { view: KitView }) {
  const t = useT('kit.candidate');
  const answers = useAnswers(view.questions);
  const errorText = useOnboardingError();
  const utils = trpc.useUtils();
  const save = trpc.joiningKit.candidate.save.useMutation();
  if (view.questions.length === 0) return null;
  const submit = async () => {
    try {
      await save.mutateAsync({ values: answers.changes });
      await utils.joiningKit.candidate.get.invalidate();
      answers.clear();
      toast({ title: t('saved'), tone: 'positive' });
    } catch (error) {
      toast({ title: errorText(error), tone: 'negative' });
    }
  };
  return (
    <Card className="flex flex-col gap-5" data-testid="kit-questions">
      <div>
        <h2 className="text-title-3">{t('questionsTitle')}</h2>
        <p className="mt-1 text-callout text-text-2">{t('questionsBody')}</p>
      </div>
      <QuestionFields questions={view.questions} answers={answers} />
      <Button
        variant="primary"
        className="sm:self-end"
        loading={save.isPending}
        disabled={!answers.dirty}
        onClick={() => void submit()}
        data-testid="kit-save"
      >
        {t('save')}
      </Button>
    </Card>
  );
}

function Forms({ view }: { view: KitView }) {
  const t = useT('kit.candidate');
  const utils = trpc.useUtils();
  const refetch = useCallback(() => void utils.joiningKit.candidate.get.invalidate(), [utils]);
  useWhilePreparing(
    view.forms.flatMap((f) => f.slots.filter((s) => s.party === 'joiner')),
    refetch,
  );
  const shown = view.forms.filter((f) => f.applies !== 'not');
  return (
    <section className="flex flex-col gap-4" aria-label={t('formsTitle')}>
      <h2 className="text-title-3">{t('formsTitle')}</h2>
      {shown.map((form) => (
        <FormCard key={form.code} form={form} onChanged={refetch} />
      ))}
    </section>
  );
}

function FormCard({ form, onChanged }: { form: KitForm; onChanged: () => void }) {
  const t = useT('kit.candidate');
  const errorText = useOnboardingError();
  const [open, setOpen] = useState(false);
  const [html, setHtml] = useState<string | null>(null);
  const preview = trpc.joiningKit.candidate.preview.useMutation();
  const prepare = trpc.joiningKit.candidate.prepare.useMutation();
  const sign = trpc.joiningKit.candidate.sign.useMutation();
  const file = trpc.joiningKit.candidate.file.useMutation();
  const signed = trpc.joiningKit.candidate.signedForm.useMutation();
  const requestScan = trpc.joiningKit.candidate.requestScan.useMutation();
  const completeScan = trpc.joiningKit.candidate.completeScan.useMutation();
  const fail = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });
  const mine = form.slots.filter((s) => s.party === 'joiner');
  const others = form.slots.filter((s) => s.party !== 'joiner');
  const hasSigned = mine.some((s) => s.state === 'signed' || s.state === 'paper');
  const read = async () => {
    try {
      const result = await preview.mutateAsync({ code: form.code });
      setHtml(result.html);
    } catch (error) {
      fail(error);
    }
  };
  return (
    <Card
      className="flex flex-col gap-4"
      data-testid={`kit-form-${form.code}`}
      data-status={form.status}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-caption text-text-2">{form.code}</p>
          <h3 className="text-headline">{form.title}</h3>
        </div>
        <KitStatusBadge status={form.status} />
      </div>
      <MissingList missing={form.missing.filter((m) => m.by === 'joiner')} />
      <Button
        variant="secondary"
        onClick={() => {
          setOpen(!open);
          if (!open) void read();
        }}
        aria-expanded={open}
        data-testid={`open-${form.code}`}
      >
        {open ? t('close') : t('open')}
      </Button>
      {open && (
        <div className="flex flex-col gap-4">
          {html && <PagePreview html={html} title={form.title} />}
          {mine.map((slot) => (
            <SlotRow
              key={slot.id}
              slot={slot}
              canSign
              prepare={async () => {
                await prepare.mutateAsync({ code: form.code, slot: slot.id });
                onChanged();
              }}
              sign={async (renderId, signature) => {
                await sign.mutateAsync({ renderId, signature });
                toast({ title: t('signedToast'), tone: 'positive' });
                onChanged();
              }}
              openPage={async (renderId) => {
                const result = await file.mutateAsync({ renderId });
                return result.state === 'ready' ? result.url : null;
              }}
            />
          ))}
          {others.length > 0 && (
            <Banner tone="info" title={t('othersTitle')}>
              {others.map((s) => s.title).join(', ')}
            </Banner>
          )}
          {hasSigned && (
            <Button
              variant="secondary"
              onClick={() =>
                void signed
                  .mutateAsync({ code: form.code })
                  .then((result) => {
                    if (result.state === 'ready') window.open(result.url, '_blank', 'noopener');
                  })
                  .catch(fail)
              }
            >
              {t('openSigned')}
            </Button>
          )}
          <PrintButton code={form.code} label={t('printForm')} />
          {!hasSigned && mine.length > 0 && (
            <ScanUpload
              request={(f) => requestScan.mutateAsync({ code: form.code, file: f })}
              complete={async (intentId) => {
                await completeScan.mutateAsync({ code: form.code, intentId });
                onChanged();
              }}
            />
          )}
        </div>
      )}
    </Card>
  );
}

/** Makes a PDF of one form, or of the whole kit, and offers it when it is ready. */
function PrintButton({ code, label }: { code: string | null; label: string }) {
  const t = useT('kit.candidate');
  const errorText = useOnboardingError();
  const [renderId, setRenderId] = useState<string | null>(null);
  const print = trpc.joiningKit.candidate.print.useMutation();
  const file = trpc.joiningKit.candidate.file.useMutation();
  const { mutateAsync } = file;
  const ask = useCallback(() => mutateAsync({ renderId: renderId! }), [mutateAsync, renderId]);
  if (renderId) return <PendingFile ask={ask} label={t('download')} />;
  return (
    <Button
      variant="secondary"
      loading={print.isPending}
      data-testid={`print-${code ?? 'all'}`}
      onClick={() =>
        void print
          .mutateAsync({ code })
          .then((r) => setRenderId(r.renderId))
          .catch((error: unknown) => toast({ title: errorText(error), tone: 'negative' }))
      }
    >
      {label}
    </Button>
  );
}

function WholeKit() {
  const t = useT('kit.candidate');
  return (
    <Card className="flex flex-col gap-3">
      <h2 className="text-title-3">{t('wholeTitle')}</h2>
      <p className="text-callout text-text-2">{t('wholeBody')}</p>
      <PrintButton code={null} label={t('printAll')} />
    </Card>
  );
}
