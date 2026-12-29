'use client';

import { Check, CheckCircle2, Clock, Download, RotateCcw, X } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import { cn } from '../lib/cn';
import { useUiT } from '../i18n/use-ui-t';
import { Button } from './button';

export type SignedDocumentState = 'todo' | 'downloaded' | 'uploaded' | 'accepted' | 'sentBack';

export interface SignedDocumentLabels {
  download: ReactNode;
  downloadHint: ReactNode;
  sign: ReactNode;
  signHint: ReactNode;
  upload: ReactNode;
  uploadHint: ReactNode;
  downloadAction: string;
  downloadAgain: string;
}

export interface SignedDocumentCardProps {
  title: string;
  /** The document's own number, e.g. "SUN-F01". */
  reference?: string;
  state: SignedDocumentState;
  /** Why it came back, in the reviewer's words. Shown with `sentBack`. */
  sentBackReason?: string | undefined;
  onDownload: () => void;
  /** The download is being prepared. */
  downloading?: boolean;
  /** Where the signed copy goes in: a FileUploader, with the camera on phones. */
  upload?: ReactNode;
  /**
   * Offers `upload` in every state but `accepted`, for a person who may hold a paper copy they did not
   * download here. By default it opens after the download.
   */
  uploadAlways?: boolean;
  /** What was uploaded: a file name and size, or an UploadList. */
  uploadedFile?: ReactNode;
  /** Details under the title: who it is for, by when. */
  children?: ReactNode;
  /** Replaces the standard words of a step. */
  labels?: Partial<SignedDocumentLabels>;
  /** Heading level of the title; default "h3". */
  as?: 'h2' | 'h3' | 'h4';
  className?: string | undefined;
}

type StepState = 'todo' | 'next' | 'done' | 'checking' | 'accepted' | 'sentBack';

/** What each of the three steps shows, for each state of the document. */
const STEPS: Record<SignedDocumentState, [StepState, StepState, StepState]> = {
  todo: ['next', 'todo', 'todo'],
  downloaded: ['done', 'next', 'todo'],
  uploaded: ['done', 'done', 'checking'],
  accepted: ['done', 'done', 'accepted'],
  sentBack: ['done', 'next', 'sentBack'],
};

/**
 * One document that is signed on paper: download it, sign it by hand, upload a photo or scan. Each step
 * says where it stands in words and with an icon, and only the next thing to do has a button.
 */
export function SignedDocumentCard({
  title,
  reference,
  state,
  sentBackReason,
  onDownload,
  downloading = false,
  upload,
  uploadAlways = false,
  uploadedFile,
  children,
  labels,
  as: Heading = 'h3',
  className,
}: SignedDocumentCardProps) {
  const t = useUiT();
  const id = useId();
  const [download, sign, send] = STEPS[state];
  const signing = state === 'downloaded' || state === 'sentBack';
  const canUpload = signing || (uploadAlways && state !== 'accepted');
  const words: Record<StepState, string> = {
    todo: t('signedDocument.todo'),
    next: t('signedDocument.todo'),
    done: t('signedDocument.done'),
    checking: t('signedDocument.checking'),
    accepted: t('signedDocument.accepted'),
    sentBack: t('signedDocument.sentBack'),
  };

  return (
    <section
      aria-labelledby={id}
      data-state={state}
      className={cn(
        'min-w-0 rounded-card border border-border bg-surface p-4 text-text',
        className,
      )}
    >
      <header className="flex flex-wrap items-baseline justify-between gap-x-3">
        <Heading id={id} className="min-w-0 break-words text-headline">
          {title}
        </Heading>
        {reference && <span className="code text-callout text-text-2">{reference}</span>}
      </header>
      {children && <div className="mt-1 text-callout text-text-2">{children}</div>}

      <ol aria-label={t('signedDocument.steps', { title })} className="mt-4 flex flex-col">
        <Step
          number={1}
          state={download}
          status={words[download]}
          title={labels?.download ?? t('signedDocument.download')}
          hint={download === 'next' && (labels?.downloadHint ?? t('signedDocument.downloadHint'))}
        >
          {download === 'next' ? (
            <Button
              variant="primary"
              leading={<Download />}
              loading={downloading}
              onClick={onDownload}
              className="min-h-[44px] w-full sm:w-auto"
            >
              {labels?.downloadAction ?? t('signedDocument.downloadAction')}
            </Button>
          ) : signing ? (
            <Button
              variant="ghost"
              leading={<Download />}
              loading={downloading}
              onClick={onDownload}
              className="-ml-[14px] min-h-[44px]"
            >
              {labels?.downloadAgain ?? t('signedDocument.downloadAgain')}
            </Button>
          ) : null}
        </Step>
        <Step
          number={2}
          state={sign}
          status={words[sign]}
          title={labels?.sign ?? t('signedDocument.sign')}
          hint={sign === 'next' && (labels?.signHint ?? t('signedDocument.signHint'))}
        />
        <Step
          number={3}
          state={send}
          status={words[send]}
          title={labels?.upload ?? t('signedDocument.upload')}
          hint={canUpload && (labels?.uploadHint ?? t('signedDocument.uploadHint'))}
          last
        >
          {state === 'sentBack' && (
            <p className="rounded-control bg-negative-wash px-3 py-2 text-callout text-negative-ink">
              {sentBackReason
                ? t('signedDocument.sentBackReason', { reason: sentBackReason })
                : t('signedDocument.sentBackNoReason')}
            </p>
          )}
          {uploadedFile && <div className="min-w-0 break-words text-callout">{uploadedFile}</div>}
          {canUpload && upload}
        </Step>
      </ol>
    </section>
  );
}

const markClass: Record<StepState, string> = {
  todo: 'border border-border-strong text-text-2',
  next: 'bg-signal text-on-signal',
  done: 'bg-primary-fill text-on-primary',
  checking: 'bg-signal-wash text-signal-ink',
  accepted: 'bg-positive text-surface',
  sentBack: 'bg-negative-fill text-on-negative',
};

const statusClass: Record<StepState, string> = {
  todo: 'text-text-2',
  next: 'text-text-2',
  done: 'text-text-2',
  checking: 'text-signal-ink',
  accepted: 'text-positive-ink',
  sentBack: 'text-negative-ink',
};

const markIcon: Record<StepState, ReactNode> = {
  todo: null,
  next: null,
  done: <Check aria-hidden="true" strokeWidth={2.5} />,
  checking: <Clock aria-hidden="true" />,
  accepted: <CheckCircle2 aria-hidden="true" />,
  sentBack: <X aria-hidden="true" strokeWidth={2.5} />,
};

function Step({
  number,
  state,
  status,
  title,
  hint,
  last = false,
  children,
}: {
  number: number;
  state: StepState;
  status: string;
  title: ReactNode;
  hint?: ReactNode;
  last?: boolean;
  children?: ReactNode;
}) {
  return (
    <li
      aria-current={state === 'next' ? 'step' : undefined}
      className={cn('relative flex gap-3', !last && 'pb-4')}
    >
      {!last && (
        <span
          aria-hidden="true"
          className="absolute bottom-0 left-[11.5px] top-[24px] w-px bg-border-strong"
        />
      )}
      <span
        aria-hidden="true"
        className={cn(
          'num relative grid size-[24px] shrink-0 place-items-center rounded-full text-caption [&_svg]:size-[14px]',
          markClass[state],
        )}
      >
        {markIcon[state] ?? number}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div>
          <div className="flex flex-wrap items-baseline justify-between gap-x-3">
            <p className="text-body font-medium">{title}</p>
            <p
              className={cn(
                'inline-flex items-center gap-1 text-callout [&_svg]:size-3.5',
                statusClass[state],
              )}
            >
              {state === 'sentBack' && <RotateCcw aria-hidden="true" />}
              {status}
            </p>
          </div>
          {hint && <p className="text-callout text-text-2">{hint}</p>}
        </div>
        {children}
      </div>
    </li>
  );
}
