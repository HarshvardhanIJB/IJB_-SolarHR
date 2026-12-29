'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  Field,
  FileUploader,
  MoneyInput,
  Skeleton,
  cn,
  formatDate,
  toast,
} from '@solarhr/ui';
import type { inferRouterOutputs } from '@trpc/server';
import { useCallback, useEffect, useState } from 'react';
import type { KitQuestion } from '@solarhr/module-onboarding/client';
import type { AppRouter } from '../../server/routers/_app';
import { useUserActive } from '../../lib/user-activity';
import { acceptFor, checkFile, putToSignedUrl } from '../documents/upload';
import { SignBox, type Signature } from '../joining/sign-box';
import { BOX, NoteField, SelectField, TextField, YesNoField } from './fields';
import { useOnboardingError, useT } from './hooks';

/*
 * What the joiner's, HR's and the other signers' screens of the company's forms share: the
 * company's questions as inputs, the state of a form and of each signature box, the page preview,
 * signing and the scan of a form signed on paper.
 */

export type KitOutputs = inferRouterOutputs<AppRouter>['joiningKit'];
export type KitView = Extract<KitOutputs['desk']['get'], { configured: true }>;
export type KitForm = KitView['forms'][number];
export type KitSlot = KitForm['slots'][number];
export type PartView = KitOutputs['parts']['get'];

export const KIT_PATHS = {
  candidate: '/candidate/onboarding/forms',
  desk: (caseId: string) => `/staff/hiring/onboarding/${caseId}/forms`,
  designer: '/staff/hiring/onboarding/forms',
  parts: '/staff/joining-forms',
} as const;

const SCAN_TYPES = {
  allowedMediaTypes: ['application/pdf', 'image/jpeg', 'image/png'],
  maxSizeBytes: 8 * 1024 * 1024,
};

const STATUS_TONE = {
  not_applicable: 'neutral',
  maybe: 'neutral',
  to_fill: 'warning',
  to_sign: 'accent',
  waiting: 'accent',
  complete: 'positive',
  verified: 'positive',
} as const;

/** `own`: read by the joiner, for whom a form that waits for someone else needs nothing. */
export function KitStatusBadge({
  status,
  own = false,
}: {
  status: KitForm['status'];
  own?: boolean;
}) {
  const t = useT('kit.status');
  const tone = own && status === 'waiting' ? 'neutral' : STATUS_TONE[status];
  return <Badge tone={tone}>{t(status)}</Badge>;
}

// ------------------------------------------------------------------------------------ questions

export type Answers = Record<string, string>;

/** The values the server holds, by question (and row), and what was typed over them. */
export function useAnswers(questions: readonly KitQuestion[]) {
  const [typed, setTyped] = useState<Answers>({});
  const saved: Answers = {};
  for (const question of questions) {
    if (question.rows) {
      for (const row of question.rows) saved[`${question.ref}#${row.key}`] = row.value ?? '';
    } else saved[question.ref] = question.value ?? '';
  }
  const value = (name: string) => typed[name] ?? saved[name] ?? '';
  const changes = Object.fromEntries(
    Object.entries(typed)
      .filter(([name, v]) => name in saved && v !== saved[name])
      .map(([name, v]) => [name, v === '' ? null : v]),
  ) as Record<string, string | null>;
  return {
    value,
    set: (name: string, next: string) => setTyped((all) => ({ ...all, [name]: next })),
    changes,
    dirty: Object.keys(changes).length > 0,
    clear: () => setTyped({}),
  };
}

function AnswerInput({
  question,
  label,
  value,
  onChange,
  testId,
}: {
  question: KitQuestion;
  label: string;
  value: string;
  onChange: (v: string) => void;
  testId: string;
}) {
  const hint = question.hint ?? undefined;
  switch (question.type) {
    case 'multiline':
      return <NoteField label={label} hint={hint} value={value} onChange={onChange} />;
    case 'yesno':
      return (
        <YesNoField
          label={label}
          hint={hint}
          value={value === '' ? null : value === 'yes'}
          onChange={(v) => onChange(v ? 'yes' : 'no')}
          testId={testId}
        />
      );
    case 'choice':
      return (
        <SelectField
          label={label}
          hint={hint}
          value={value}
          onChange={onChange}
          options={question.options}
        />
      );
    case 'money':
      return (
        <Field label={label} hint={hint}>
          <MoneyInput
            value={/^\d+$/.test(value) ? BigInt(value) : null}
            onValueChange={(paise) => onChange(paise === null ? '' : paise.toString())}
            boxClassName={BOX}
            data-testid={testId}
          />
        </Field>
      );
    default:
      return (
        <TextField
          label={label}
          hint={hint}
          value={value}
          onChange={onChange}
          type={question.type === 'date' ? 'date' : question.type === 'phone' ? 'tel' : 'text'}
          inputMode={question.type === 'number' ? 'numeric' : undefined}
          testId={testId}
        />
      );
  }
}

/** The question asked for one row of a list, under the name given (the row's, or the question's own). */
function RowAnswer({
  question,
  index,
  label,
  answers,
}: {
  question: KitQuestion;
  index: number;
  label: string;
  answers: ReturnType<typeof useAnswers>;
}) {
  const name = `${question.ref}#${question.rows![index]!.key}`;
  return (
    <AnswerInput
      question={question}
      label={label}
      value={answers.value(name)}
      onChange={(v) => answers.set(name, v)}
      testId={`answer-${question.ref}-${index}`}
    />
  );
}

/**
 * The questions as the joiner reads them: those asked about the same people or jobs stand together under
 * each one's name ("Ravi": town, phone), and a question whose list is still empty is left out.
 */
function QuestionsByRow({
  questions,
  answers,
}: {
  questions: readonly KitQuestion[];
  answers: ReturnType<typeof useAnswers>;
}) {
  const t = useT('kit.questions');
  const groups = new Map<string, KitQuestion[]>();
  for (const question of questions) {
    if (question.rows?.length === 0) continue;
    const list = question.rows
      ? JSON.stringify(question.rows.map((row) => [row.key, row.label]))
      : question.ref;
    groups.set(list, [...(groups.get(list) ?? []), question]);
  }
  const legend = 'mb-3 text-headline';
  return (
    <div className="flex flex-col gap-6">
      {[...groups].map(([list, asked]) => {
        const first = asked[0]!;
        if (!first.rows)
          return (
            <div key={list} data-testid={`question-${first.ref}`}>
              <AnswerInput
                question={first}
                label={first.label}
                value={answers.value(first.ref)}
                onChange={(v) => answers.set(first.ref, v)}
                testId={`answer-${first.ref}`}
              />
            </div>
          );
        const nameOf = (index: number) =>
          first.rows![index]!.label || t('row', { number: index + 1 });
        if (asked.length === 1)
          return (
            <fieldset key={list} className="m-0 flex min-w-0 flex-col gap-4 border-0 p-0">
              <legend className={legend}>{first.label}</legend>
              {first.rows.map((row, index) => (
                <RowAnswer
                  key={row.key}
                  question={first}
                  index={index}
                  label={nameOf(index)}
                  answers={answers}
                />
              ))}
            </fieldset>
          );
        return first.rows.map((row, index) => (
          <fieldset
            key={`${list}-${row.key}`}
            className="m-0 flex min-w-0 flex-col gap-4 border-0 p-0"
          >
            <legend className={legend}>{nameOf(index)}</legend>
            {asked.map((question) => (
              <RowAnswer
                key={question.ref}
                question={question}
                index={index}
                label={question.label}
                answers={answers}
              />
            ))}
          </fieldset>
        ));
      })}
    </div>
  );
}

export function QuestionFields({
  questions,
  answers,
  byRow = false,
}: {
  questions: readonly KitQuestion[];
  answers: ReturnType<typeof useAnswers>;
  /** The joiner's own page: grouped by who or what the questions are about. */
  byRow?: boolean;
}) {
  const t = useT('kit.questions');
  if (byRow) return <QuestionsByRow questions={questions} answers={answers} />;
  return (
    <div className="flex flex-col gap-5">
      {questions.map((question) => {
        if (!question.rows) {
          return (
            <div key={question.ref} data-testid={`question-${question.ref}`}>
              <AnswerInput
                question={question}
                label={question.label}
                value={answers.value(question.ref)}
                onChange={(v) => answers.set(question.ref, v)}
                testId={`answer-${question.ref}`}
              />
            </div>
          );
        }
        return (
          <fieldset key={question.ref} className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0">
            <legend className="mb-2 text-callout font-medium">{question.label}</legend>
            {question.rows.length === 0 && (
              <p className="text-callout text-text-2">{t('noRows')}</p>
            )}
            {question.rows.map((row, index) => {
              const name = `${question.ref}#${row.key}`;
              return (
                <AnswerInput
                  key={name}
                  question={question}
                  label={row.label || t('row', { number: index + 1 })}
                  value={answers.value(name)}
                  onChange={(v) => answers.set(name, v)}
                  testId={`answer-${question.ref}-${index}`}
                />
              );
            })}
          </fieldset>
        );
      })}
    </div>
  );
}

// ------------------------------------------------------------------------------------ pages

/** The page as it would print: the company's HTML in a frame that runs nothing. */
export function PagePreview({ html, title }: { html: string; title: string }) {
  return (
    <iframe
      title={title}
      sandbox=""
      srcDoc={html}
      data-testid="kit-preview"
      className="h-[70vh] w-full rounded-card border border-border bg-surface"
    />
  );
}

/**
 * Asks the server for a PDF until the worker has made it, then opens it. `ask` returns the state of
 * the render; polling stops while the person is away.
 */
export function PendingFile({
  ask,
  label,
  onDone,
}: {
  ask: () => Promise<{ state: 'ready'; url: string } | { state: 'making' | 'failed' }>;
  label: string;
  onDone?: (() => void) | undefined;
}) {
  const t = useT('kit.file');
  const errorText = useOnboardingError();
  const [state, setState] = useState<'making' | 'failed' | 'ready'>('making');
  const [url, setUrl] = useState<string | null>(null);
  const active = useUserActive();
  const look = useCallback(async () => {
    try {
      const result = await ask();
      setState(result.state);
      if (result.state === 'ready') {
        setUrl(result.url);
        onDone?.();
      }
    } catch (error) {
      toast({ title: errorText(error), tone: 'negative' });
      setState('failed');
    }
  }, [ask, errorText, onDone]);
  useEffect(() => {
    if (state !== 'making' || !active) return;
    const timer = setInterval(() => void look(), 2500);
    return () => clearInterval(timer);
  }, [state, active, look]);
  if (state === 'failed') return <Banner tone="negative" title={t('failed')} />;
  return (
    <div
      className="flex flex-col gap-2"
      aria-live="polite"
      data-testid="kit-file"
      data-state={state}
    >
      {url ? (
        <Button asChild variant="secondary">
          <a href={url} target="_blank" rel="noopener noreferrer">
            {label}
          </a>
        </Button>
      ) : (
        <>
          <p className="text-callout text-text-2">{t('making')}</p>
          <Skeleton className="h-10 w-full" rounded="card" />
        </>
      )}
    </div>
  );
}

// ------------------------------------------------------------------------------------ signing

/**
 * One signature box. For its signer: make the page, read it and sign it (the box asks nothing until
 * the page is made). For everyone else: where it stands.
 */
export function SlotRow({
  slot,
  canSign,
  prepare,
  sign,
  openPage,
  own = false,
}: {
  slot: KitSlot;
  canSign: boolean;
  prepare: () => Promise<void>;
  sign: (renderId: string, signature: Signature) => Promise<void>;
  openPage: (renderId: string) => Promise<string | null>;
  /** On the joiner's own page: a plain part of the form's card, in its larger type. */
  own?: boolean;
}) {
  const t = useT('kit.slot');
  const errorText = useOnboardingError();
  const [busy, setBusy] = useState(false);
  const signed = slot.state === 'signed' || slot.state === 'paper';
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
    } catch (error) {
      toast({ title: errorText(error), tone: 'negative' });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card
      padding={own ? 'none' : 'md'}
      className={cn(
        'flex flex-col gap-3',
        own ? 'rounded-none border-0 border-t bg-transparent pt-4' : 'bg-surface-2',
      )}
      data-testid={`slot-${slot.id}`}
      data-state={slot.state}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className={own ? 'text-body font-medium' : 'text-callout font-medium'}>{slot.title}</p>
        <Badge tone={signed ? 'positive' : slot.state === 'stale' ? 'warning' : 'neutral'}>
          {t(`state.${slot.state}`)}
        </Badge>
      </div>
      {slot.signedOn !== null && (
        <p className={cn('text-text-2', own ? 'text-callout' : 'text-caption')}>
          {slot.signedBy
            ? t('signedBy', { name: slot.signedBy, date: formatDate(slot.signedOn) })
            : t('signedInk', { date: formatDate(slot.signedOn) })}
        </p>
      )}
      {slot.state === 'stale' && (
        <p className="text-callout text-warning-ink" data-testid={`reason-${slot.id}`}>
          {t(slot.signedOn === null ? 'changedSinceMade' : 'changedSinceSigned', {
            answers: slot.changed.join(', '),
          })}
        </p>
      )}
      {!signed && slot.how === 'paper' && (
        <p className={cn('text-text-2', own ? 'text-callout' : 'text-caption')}>{t('paperOnly')}</p>
      )}
      {!signed && canSign && slot.how !== 'paper' && (
        <>
          {slot.renderId ? (
            <>
              <Button
                variant="secondary"
                loading={busy}
                onClick={() =>
                  void run(async () => {
                    const url = await openPage(slot.renderId!);
                    if (url) window.open(url, '_blank', 'noopener');
                  })
                }
                data-testid={`read-${slot.id}`}
              >
                {t('read')}
              </Button>
              <SignBox
                busy={busy}
                testId={`sign-${slot.id}`}
                onSign={(signature) => void run(() => sign(slot.renderId!, signature))}
              />
            </>
          ) : (
            <Button
              variant="primary"
              loading={busy || slot.state === 'preparing'}
              onClick={() => void run(prepare)}
              data-testid={`prepare-${slot.id}`}
            >
              {slot.state === 'preparing' ? t('making') : t('prepare')}
            </Button>
          )}
        </>
      )}
    </Card>
  );
}

/** Keeps a view fresh while a signature page is being made. */
export function useWhilePreparing(slots: readonly KitSlot[], refetch: () => void) {
  const active = useUserActive();
  const preparing = slots.some((s) => s.state === 'preparing');
  useEffect(() => {
    if (!preparing || !active) return;
    const timer = setInterval(refetch, 2500);
    return () => clearInterval(timer);
  }, [preparing, active, refetch]);
}

/** Upload of the scan of a form signed on paper. */
export function ScanUpload({
  request,
  complete,
  line,
}: {
  request: (file: {
    fileName: string;
    mediaType: string;
    sizeBytes: number;
  }) => Promise<{ intentId: string; url: string; headers: Record<string, string> }>;
  complete: (intentId: string) => Promise<void>;
  /** The one box this scan is of, when it is not of the whole form. */
  line?: string;
}) {
  const t = useT('kit.scan');
  const errorText = useOnboardingError();
  const [busy, setBusy] = useState(false);
  const upload = async (picked: File[]) => {
    const file = picked[0];
    if (!file) return;
    const wrong = checkFile(SCAN_TYPES, file);
    if (wrong) {
      toast({ title: t(`wrong.${wrong}`), tone: 'negative' });
      return;
    }
    setBusy(true);
    try {
      const ticket = await request({
        fileName: file.name,
        mediaType: file.type,
        sizeBytes: file.size,
      });
      await putToSignedUrl(ticket.url, ticket.headers, file, () => undefined);
      await complete(ticket.intentId);
      toast({ title: t('done'), tone: 'positive' });
    } catch (error) {
      toast({ title: errorText(error), tone: 'negative' });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div data-testid="kit-scan">
      <FileUploader
        compact
        camera
        accept={acceptFor(SCAN_TYPES)}
        title={line ? t('lineTitle', { box: line }) : t('title')}
        hint={t('hint')}
        onFiles={(files) => void upload(files)}
        disabled={busy}
      />
    </div>
  );
}

/** What is still missing on a form, in words. */
export function MissingList({ missing }: { missing: KitForm['missing'] }) {
  const t = useT('kit.missing');
  if (missing.length === 0) return null;
  return (
    <div className="flex flex-col gap-1" data-testid="kit-missing">
      <p className="text-callout font-medium">{t('title')}</p>
      <ul className="list-disc pl-5 text-callout text-text-2">
        {missing.map((m) => (
          <li key={`${m.kind}-${m.key}`}>
            {m.label} ({t(`by.${m.by}`)})
          </li>
        ))}
      </ul>
    </div>
  );
}
