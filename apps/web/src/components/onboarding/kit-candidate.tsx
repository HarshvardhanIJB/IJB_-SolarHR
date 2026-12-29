'use client';

import {
  Button,
  Card,
  EmptyState,
  SignedDocumentCard,
  Skeleton,
  formatDate,
  toast,
  type SignedDocumentState,
} from '@solarhr/ui';
import { CheckCircle2, ChevronRight } from 'lucide-react';
import { useFormatter } from 'next-intl';
import Link from 'next/link';
import { useCallback, useState } from 'react';
import { trpc } from '../../trpc/client';
import { failedToLoad } from '../../lib/load-error-kind';
import { BackLink } from '../careers/back-link';
import { LoadError } from '../load-error';
import { ONBOARDING_PATHS, useOnboardingError, useT, type CandidateCase } from './hooks';
import {
  KitStatusBadge,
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
 * The joiner's side of the company's forms, on a phone or at a desk: what to finish first, the
 * company's questions once (everything else comes from the steps they already filled), then each form
 * to read, sign online or print, sign on paper and upload.
 */

export function CandidateKitPage() {
  const t = useT('kit.candidate');
  const query = trpc.joiningKit.candidate.get.useQuery(undefined, { retry: false });
  // The steps, only to say where a missing detail is filled in. The page works without them.
  const formalities = trpc.onboarding.candidate.case.useQuery(undefined, { retry: false });
  if (query.isLoading)
    return (
      <div className="flex flex-col gap-8">
        <Skeleton className="h-[38px] w-2/3" />
        <Skeleton className="h-[280px] w-full" rounded="card" />
        <Skeleton className="h-[140px] w-full" rounded="card" />
        <Skeleton className="h-[140px] w-full" rounded="card" />
      </div>
    );
  if (failedToLoad(query)) return <LoadError query={query} />;
  const view = query.data;
  if (!view || !view.configured) {
    return (
      <EmptyState
        as="h2"
        illustration={false}
        title={t('noneTitle')}
        description={t('noneBody')}
        action={
          <Button asChild>
            <Link href={ONBOARDING_PATHS.candidate}>{t('back')}</Link>
          </Button>
        }
      />
    );
  }
  const steps = formalities.data?.steps ?? [];
  return (
    <div className="flex flex-col gap-8 pb-8" data-testid="kit-candidate">
      <div className="flex flex-col gap-2">
        <BackLink href={ONBOARDING_PATHS.candidate}>{t('back')}</BackLink>
        <header className="flex flex-col gap-2">
          <h1 className="text-title-1 md:text-display">{t('title')}</h1>
          <p className="num text-body text-text-2" data-testid="kit-progress">
            {t('progress', view.progress)}
          </p>
        </header>
      </div>
      {query.isError && <LoadError query={query} />}
      <FirstThings view={view} steps={steps} />
      <Questions view={view} />
      <Forms view={view} steps={steps} />
      <WholeKit />
    </div>
  );
}

// ------------------------------------------------------------------------------- what comes first

type Steps = CandidateCase['steps'];

interface Need {
  id: string;
  kind: KitForm['missing'][number]['kind'];
  /** Asked on this page, not in the steps. */
  here: boolean;
  label: string;
  step: Steps[number]['key'] | null;
}

/** What the joiner still has to give for these forms, each once, with the step it belongs to. */
function needsOf(forms: readonly KitForm[], steps: Steps): Need[] {
  const needs = new Map<string, Need>();
  for (const missing of forms.flatMap((f) => f.missing)) {
    if (missing.by !== 'joiner') continue;
    const id = `${missing.kind}-${missing.key}`;
    const key = missing.kind === 'document' ? `doc:${missing.key}` : missing.key;
    const step = steps.find((s) => s.items.some((i) => i.key === key));
    // A form's own row can come without words: the checklist's name for the same paper is used then.
    const label = missing.label.trim() || step?.items.find((i) => i.key === key)?.label.trim();
    if (!label) continue;
    needs.set(id, {
      id,
      kind: missing.kind,
      here: missing.kind === 'answer' && missing.key.startsWith('own.'),
      label,
      step: step?.key ?? null,
    });
  }
  return [...needs.values()];
}

/** Everything the forms wait for from the steps, as one list of links instead of a list on each form. */
function FirstThings({ view, steps }: { view: KitView; steps: Steps }) {
  const t = useT('kit.candidate');
  const needs = needsOf(
    view.forms.filter((f) => f.status === 'to_fill'),
    steps,
  ).filter((need) => !need.here);
  if (needs.length === 0) return null;
  return (
    <section className="flex flex-col gap-3" aria-labelledby="kit-first" data-testid="kit-first">
      <div>
        <h2 id="kit-first" className="text-title-2">
          {t('firstTitle')}
        </h2>
        <p className="mt-1 text-body text-text-2">{t('firstBody')}</p>
      </div>
      <ul className="divide-y divide-border overflow-hidden rounded-card border border-border bg-surface">
        {needs.map((need) => (
          <li key={need.id}>
            <Link
              href={need.step ? ONBOARDING_PATHS.step(need.step) : ONBOARDING_PATHS.candidate}
              className="flex min-h-[52px] items-center justify-between gap-3 px-4 py-3 text-body hover:bg-row-hover focus-visible:outline-offset-[-2px]"
            >
              <span className="min-w-0 break-words">
                {t(`first.${need.kind}`, { label: need.label })}
              </span>
              <ChevronRight aria-hidden="true" className="size-[20px] shrink-0 text-text-2" />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

// ------------------------------------------------------------------------------------- questions

function Questions({ view }: { view: KitView }) {
  const t = useT('kit.candidate');
  const answers = useAnswers(view.questions);
  const errorText = useOnboardingError();
  const utils = trpc.useUtils();
  const save = trpc.joiningKit.candidate.save.useMutation();
  // A question about each person of a list cannot be answered while the list is empty.
  const askable = view.questions.filter((q) => q.rows?.length !== 0);
  const later = askable.length < view.questions.length;
  const answered = askable.every((q) => (q.rows ? q.rows.every((row) => row.value) : q.value));
  const [open, setOpen] = useState(!answered);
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
    <section
      className="flex flex-col gap-6 border-t border-border pt-8"
      aria-labelledby="kit-questions-title"
      data-testid="kit-questions"
    >
      <div>
        <h2 id="kit-questions-title" className="text-title-2">
          {t('questionsTitle')}
        </h2>
        {askable.length > 0 && <p className="mt-1 text-body text-text-2">{t('questionsBody')}</p>}
      </div>
      {askable.length > 0 &&
        (open || !answered ? (
          <>
            <QuestionFields questions={askable} answers={answers} byRow />
            <Button
              variant="primary"
              className="w-full sm:w-auto sm:self-end"
              loading={save.isPending}
              disabled={!answers.dirty}
              onClick={() => void submit()}
              data-testid="kit-save"
            >
              {t('save')}
            </Button>
          </>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
            <p className="flex items-center gap-2 text-body">
              <CheckCircle2 aria-hidden="true" className="size-[20px] shrink-0 text-positive" />
              {t('questionsDone')}
            </p>
            <Button variant="secondary" onClick={() => setOpen(true)}>
              {t('questionsChange')}
            </Button>
          </div>
        ))}
      {later && <p className="text-body text-text-2">{t('questionsLater')}</p>}
    </section>
  );
}

// ----------------------------------------------------------------------------------------- forms

/** Nothing left for the joiner on it: shown as one line until it is opened. */
const SETTLED: ReadonlySet<KitForm['status']> = new Set([
  'maybe',
  'waiting',
  'complete',
  'verified',
]);

function Forms({ view, steps }: { view: KitView; steps: Steps }) {
  const t = useT('kit.candidate');
  const utils = trpc.useUtils();
  const refetch = useCallback(() => void utils.joiningKit.candidate.get.invalidate(), [utils]);
  useWhilePreparing(
    view.forms.flatMap((f) => f.slots.filter((s) => s.party === 'joiner')),
    refetch,
  );
  const shown = view.forms.filter((f) => f.applies !== 'not');
  const next = shown.find((f) => f.status === 'to_sign')?.code;
  return (
    <section
      className="flex flex-col gap-4 border-t border-border pt-8"
      aria-labelledby="kit-forms-title"
    >
      <h2 id="kit-forms-title" className="text-title-2">
        {t('formsTitle')}
      </h2>
      <div className="flex flex-col gap-3">
        {shown.map((form) => (
          <FormCard
            key={form.code}
            form={form}
            prints={view.prints}
            steps={steps}
            isNext={form.code === next}
            onChanged={refetch}
          />
        ))}
      </div>
    </section>
  );
}

const isSigned = (slot: KitForm['slots'][number]) =>
  slot.state === 'signed' || slot.state === 'paper';

function FormCard({
  form,
  prints,
  steps,
  isNext,
  onChanged,
}: {
  form: KitForm;
  prints: KitView['prints'];
  steps: Steps;
  /** The first form ready to sign: its button is the page's primary action. */
  isNext: boolean;
  onChanged: () => void;
}) {
  const t = useT('kit.candidate');
  const format = useFormatter();
  const errorText = useOnboardingError();
  const [open, setOpen] = useState(false);
  const [html, setHtml] = useState<string | null>(null);
  const preview = trpc.joiningKit.candidate.preview.useMutation();
  const prepare = trpc.joiningKit.candidate.prepare.useMutation();
  const sign = trpc.joiningKit.candidate.sign.useMutation();
  const file = trpc.joiningKit.candidate.file.useMutation();
  const signed = trpc.joiningKit.candidate.signedForm.useMutation();
  const fail = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });
  const mine = form.slots.filter((s) => s.party === 'joiner');
  const others = form.slots.filter((s) => s.party !== 'joiner');
  const hasSigned = mine.some(isSigned);
  const inkOnly = mine.length > 0 && mine.every((s) => s.how === 'paper');
  const mayUseInk = mine.some((s) => s.how !== 'online');
  const [onPaper, setOnPaper] = useState(() => mine.some((s) => s.how === 'paper'));
  const paperSteps = inkOnly || (onPaper && mayUseInk && !hasSigned);
  const settled = SETTLED.has(form.status);
  const line = settled && !open;
  const owes = form.missing.some((m) => m.by === 'joiner');
  const read = async () => {
    try {
      const result = await preview.mutateAsync({ code: form.code });
      setHtml(result.html);
    } catch (error) {
      fail(error);
    }
  };
  const nextLine = () => {
    switch (form.status) {
      case 'to_fill': {
        const labels = needsOf([form], steps).map((need) => need.label);
        return labels.length > 0
          ? t('next.fill', { items: format.list(labels) })
          : t('next.fillUnknown');
      }
      case 'to_sign':
        if (mine.some((s) => s.state === 'stale')) return t('next.again');
        return inkOnly ? t('next.paper') : t('next.sign');
      case 'waiting':
        return t('next.waiting');
      case 'maybe': {
        // What is missing can be the very thing that decides it.
        if (!owes) return t('next.maybe');
        const labels = needsOf([form], steps).map((need) => need.label);
        return labels.length > 0
          ? t('next.maybeFill', { items: format.list(labels) })
          : `${t('next.maybe')} ${t('next.fillUnknown')}`;
      }
      default:
        return null;
    }
  };
  const words = nextLine();
  const openLabel = open ? t('close') : form.status === 'to_sign' ? t('open') : t('look');
  const toggle = (
    <Button
      variant={isNext && !open ? 'primary' : line ? 'ghost' : 'secondary'}
      className={line ? 'shrink-0' : 'w-full sm:w-auto sm:self-start'}
      onClick={() => {
        setOpen(!open);
        if (!open) void read();
      }}
      aria-expanded={open}
      aria-label={`${openLabel}: ${form.title}`}
      data-testid={`open-${form.code}`}
    >
      {openLabel}
    </Button>
  );
  return (
    <Card
      padding="none"
      className={line ? 'flex items-center gap-3 px-4 py-2' : 'flex flex-col gap-4 p-4 sm:p-5'}
      data-testid={`kit-form-${form.code}`}
      data-status={form.status}
    >
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center justify-between gap-x-3">
          <h3
            className={line ? 'min-w-0 break-words text-body' : 'min-w-0 break-words text-headline'}
          >
            {form.title}
          </h3>
          <KitStatusBadge status={form.status} own />
        </div>
        {!line && <p className="code text-callout text-text-2">{form.code}</p>}
        {words && (!line || (form.status === 'maybe' && owes)) && (
          <p className="mt-2 text-body text-text-2" data-testid="kit-next">
            {words}
          </p>
        )}
      </div>
      {toggle}
      {open && (
        <div className="flex flex-col gap-4">
          {html ? (
            <PagePreview html={html} title={form.title} />
          ) : (
            preview.isPending && <Skeleton className="h-[70vh] w-full" rounded="card" />
          )}
          {!inkOnly &&
            mine.map((slot) => (
              <SlotRow
                key={slot.id}
                own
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
          {paperSteps ? (
            <PaperSigning
              form={form}
              slots={mine.filter((s) => s.how !== 'online')}
              prints={prints}
              onChanged={onChanged}
            />
          ) : (
            mayUseInk &&
            !hasSigned && (
              <Button variant="ghost" className="self-start" onClick={() => setOnPaper(true)}>
                {t('paperInstead')}
              </Button>
            )
          )}
          {others.length > 0 && (
            <p className="border-t border-border pt-4 text-callout text-text-2">
              {t('othersTitle')}: {format.list(others.map((s) => s.title))}
            </p>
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
          {(!inkOnly || hasSigned) && <PrintButton code={form.code} label={t('printForm')} />}
          {/* A signed paper copy can be sent for any form, also one whose boxes are signed online. */}
          {!paperSteps && !hasSigned && mine.length > 0 && (
            <FormScan code={form.code} onChanged={onChanged} />
          )}
        </div>
      )}
    </Card>
  );
}

/** Takes the photo or scan of a form signed on paper. */
function FormScan({ code, onChanged }: { code: string; onChanged: () => void }) {
  const requestScan = trpc.joiningKit.candidate.requestScan.useMutation();
  const completeScan = trpc.joiningKit.candidate.completeScan.useMutation();
  return (
    <ScanUpload
      request={(file) => requestScan.mutateAsync({ code, file })}
      complete={async (intentId) => {
        await completeScan.mutateAsync({ code, intentId });
        onChanged();
      }}
    />
  );
}

/**
 * A form signed by hand: download the PDF, sign it, upload a photo or scan. A download always makes the
 * PDF afresh, so it carries the details as they are now.
 */
function PaperSigning({
  form,
  slots,
  prints,
  onChanged,
}: {
  form: KitForm;
  slots: KitForm['slots'];
  prints: KitView['prints'];
  onChanged: () => void;
}) {
  const t = useT('kit.candidate');
  const ts = useT('kit.slot');
  const errorText = useOnboardingError();
  const [renderId, setRenderId] = useState<string | null>(null);
  const [making, setMaking] = useState(false);
  const [hasCopy, setHasCopy] = useState(false);
  const print = trpc.joiningKit.candidate.print.useMutation();
  const { mutateAsync } = trpc.joiningKit.candidate.file.useMutation();
  const ask = useCallback(async () => {
    try {
      const result = await mutateAsync({ renderId: renderId! });
      setMaking(result.state === 'making');
      if (result.state === 'ready') setHasCopy(true);
      return result;
    } catch (error) {
      setMaking(false);
      throw error;
    }
  }, [mutateAsync, renderId]);
  const download = async () => {
    try {
      const result = await print.mutateAsync({ code: form.code });
      setMaking(true);
      setRenderId(result.renderId);
    } catch (error) {
      toast({ title: errorText(error), tone: 'negative' });
    }
  };
  const filed = slots.length > 0 && slots.every(isSigned);
  const stale = slots.find((s) => s.state === 'stale');
  // A copy made before (this form's, or the whole kit) can be signed and sent; not once details changed.
  const printed =
    !stale &&
    prints.some((p) => p.state === 'ready' && (p.formCode === form.code || p.formCode === null));
  const state: SignedDocumentState = filed
    ? form.verified
      ? 'accepted'
      : 'uploaded'
    : hasCopy || printed
      ? 'downloaded'
      : 'todo';
  const signedOn = slots.find((s) => s.signedOn !== null)?.signedOn;
  return (
    <SignedDocumentCard
      as="h4"
      className="rounded-none border-0 border-t bg-transparent px-0 pb-0"
      title={t('paperTitle')}
      state={state}
      onDownload={() => void download()}
      downloading={print.isPending || making}
      labels={{ downloadAction: t('paperDownload') }}
      // A joiner may hold a paper copy whatever became of the PDF.
      uploadAlways={!filed}
      upload={<FormScan code={form.code} onChanged={onChanged} />}
      uploadedFile={filed && signedOn ? ts('signedInk', { date: formatDate(signedOn) }) : undefined}
    >
      {!filed && (stale || renderId) && (
        <div className="flex flex-col items-start gap-2">
          {stale && (
            <p className="text-warning-ink" data-testid={`reason-${stale.id}`}>
              {ts(stale.signedOn === null ? 'changedSinceMade' : 'changedSinceSigned', {
                answers: stale.changed.join(', '),
              })}
            </p>
          )}
          {renderId && <PendingFile key={renderId} ask={ask} label={t('download')} />}
        </div>
      )}
    </SignedDocumentCard>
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
    <section
      className="flex flex-col gap-3 border-t border-border pt-8 sm:items-start"
      aria-labelledby="kit-whole"
    >
      <h2 id="kit-whole" className="text-title-2">
        {t('wholeTitle')}
      </h2>
      <p className="text-body text-text-2">{t('wholeBody')}</p>
      <PrintButton code={null} label={t('printAll')} />
    </section>
  );
}
