'use client';

import {
  Badge,
  Banner,
  Button,
  Chip,
  FileUploader,
  Stepper,
  WizardPage,
  type PageHeaderProps,
} from '@solarhr/ui';
import { AlertTriangle, ArrowLeft, ArrowRight, Download, Info, XCircle } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState, type ReactNode } from 'react';

/*
 * Reusable import wizard pieces. Any module drives an import with its own import spec (or its own
 * server calls) by composing these:
 *
 *   <ImportWizard header steps current onCurrentChange … />   stepper, one step at a time, Back / Continue
 *   <ImportFileStep onFile …/>                                 upload (drop, browse) with a size check
 *   <ImportIssueList items …/>                                 dry-run results: filter by kind, per-item actions
 *   <DownloadButton …/>                                        annotated workbook download
 *
 * `KitImportWizard` (kit-import.tsx) is the ready-made driver for a WP-04 import spec: upload,
 * dry run, annotated download, commit.
 */

export interface ImportStepDef {
  id: string;
  label: string;
  content: ReactNode;
  /** Continue is disabled while false (default true). */
  canContinue?: boolean;
  /** Replaces the footer's Continue button (for steps with their own primary action). */
  footerAction?: ReactNode;
  /** The step has no Back button (first step, or after an irreversible action). */
  noBack?: boolean;
}

export function ImportWizard({
  header,
  label,
  steps,
  current,
  onCurrentChange,
  onContinue,
  summary,
}: {
  header: PageHeaderProps;
  /** Accessible name of the stepper. */
  label: string;
  steps: ImportStepDef[];
  current: number;
  onCurrentChange: (index: number) => void;
  /** Called when Continue is pressed on a step, before moving (save the step's work). Return false to stay. */
  onContinue?: (index: number) => Promise<boolean | void> | boolean | void;
  summary?: ReactNode;
}) {
  const t = useTranslations('org.imports');
  const [direction, setDirection] = useState<1 | -1>(1);
  const [busy, setBusy] = useState(false);
  const step = steps[current]!;
  const go = (index: number) => {
    setDirection(index > current ? 1 : -1);
    onCurrentChange(index);
  };
  const next = async () => {
    setBusy(true);
    try {
      const proceed = await onContinue?.(current);
      if (proceed !== false) go(current + 1);
    } finally {
      setBusy(false);
    }
  };
  return (
    <WizardPage
      header={header}
      stepper={
        <Stepper
          label={label}
          steps={steps.map((s) => ({ id: s.id, label: s.label }))}
          current={current}
          onStepClick={(index) => index < current && go(index)}
        />
      }
      stepKey={step.id}
      direction={direction}
      {...(summary ? { summary } : {})}
      footer={
        <>
          {current > 0 && !step.noBack ? (
            <Button variant="ghost" leading={<ArrowLeft />} onClick={() => go(current - 1)}>
              {t('back')}
            </Button>
          ) : (
            <span />
          )}
          {step.footerAction ??
            (current < steps.length - 1 ? (
              <Button
                variant="primary"
                trailing={<ArrowRight />}
                disabled={step.canContinue === false}
                loading={busy}
                onClick={() => void next()}
              >
                {t('continue')}
              </Button>
            ) : (
              <span />
            ))}
        </>
      }
    >
      {step.content}
    </WizardPage>
  );
}

/** Reads a browser File as base64 (what the import procedures take). */
export async function readFileBase64(file: File): Promise<string> {
  const buffer = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < buffer.length; i += chunk) {
    binary += String.fromCharCode(...buffer.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** Saves base64 content as a download. */
export function downloadBase64(
  fileName: string,
  base64: string,
  mediaType = 'application/octet-stream',
) {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: mediaType }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.append(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

const XLSX = '.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export function ImportFileStep({
  title,
  description,
  onFile,
  busy,
  error,
  children,
}: {
  title: string;
  description?: string;
  onFile: (file: File) => void;
  busy?: boolean;
  error?: string | null;
  children?: ReactNode;
}) {
  const t = useTranslations('org.imports');
  const [tooBig, setTooBig] = useState(false);
  return (
    <div className="flex flex-col gap-5">
      <div>
        <h2 className="text-title-2">{title}</h2>
        {description && <p className="mt-1 text-body text-text-2">{description}</p>}
      </div>
      <FileUploader
        accept={XLSX}
        title={t('dropTitle')}
        hint={t('dropHint')}
        disabled={busy ?? false}
        onFiles={(files) => {
          const file = files[0];
          if (!file) return;
          if (file.size > 5 * 1024 * 1024) {
            setTooBig(true);
            return;
          }
          setTooBig(false);
          onFile(file);
        }}
      />
      {tooBig && <Banner tone="negative" title={t('tooBig')} />}
      {error && <Banner tone="negative" title={error} />}
      {children}
    </div>
  );
}

export interface IssueItem {
  key: string;
  /** Category id (used for the filter chips). */
  category: string;
  categoryLabel: string;
  severity: 'error' | 'warning' | 'info';
  /** One line: what is wrong. */
  title: ReactNode;
  /** Where: seat and worksheet row, etc. */
  where?: ReactNode;
  status: 'open' | 'accepted' | 'fixed' | 'info';
  requiresDecision: boolean;
  /** Controls to fix or accept the item. */
  actions?: ReactNode;
}

const sevIcon = {
  error: <XCircle aria-hidden="true" className="size-4 text-negative" />,
  warning: <AlertTriangle aria-hidden="true" className="size-4 text-warning" />,
  info: <Info aria-hidden="true" className="size-4 text-accent" />,
} as const;

/** The dry-run result list: filter chips by category, each item with its status and actions. */
export function ImportIssueList({
  items,
  onAcceptOpen,
  emptyText,
  defaultFilter = 'open',
}: {
  items: IssueItem[];
  /** Which chip is selected first: `open` (needs a decision, the default), `all`, or a category. */
  defaultFilter?: string;
  /** Accept every open item in view that may be accepted (bulk). */
  onAcceptOpen?: (keys: string[]) => void;
  emptyText: string;
}) {
  const t = useTranslations('org.imports');
  const [filter, setFilter] = useState<string>(defaultFilter);
  const categories = [...new Map(items.map((i) => [i.category, i.categoryLabel])).entries()];
  const open = items.filter((i) => i.requiresDecision && i.status === 'open');
  const shown =
    filter === 'all'
      ? items
      : filter === 'open'
        ? open
        : items.filter((i) => i.category === filter);
  const count = (category: string) => items.filter((i) => i.category === category).length;
  return (
    <div className="flex flex-col gap-4">
      <div role="group" aria-label={t('filters')} className="flex flex-wrap gap-2">
        <Chip selected={filter === 'open'} onSelectedChange={() => setFilter('open')}>
          {t('needsDecision')} <span className="num">{open.length}</span>
        </Chip>
        <Chip selected={filter === 'all'} onSelectedChange={() => setFilter('all')}>
          {t('all')} <span className="num">{items.length}</span>
        </Chip>
        {categories.map(([id, label]) => (
          <Chip key={id} selected={filter === id} onSelectedChange={() => setFilter(id)}>
            {label} <span className="num">{count(id)}</span>
          </Chip>
        ))}
      </div>
      {onAcceptOpen && shown.some((i) => i.requiresDecision && i.status === 'open') && (
        <div>
          <Button
            size="sm"
            onClick={() =>
              onAcceptOpen(
                shown.filter((i) => i.requiresDecision && i.status === 'open').map((i) => i.key),
              )
            }
          >
            {t('acceptShown', {
              count: shown.filter((i) => i.requiresDecision && i.status === 'open').length,
            })}
          </Button>
        </div>
      )}
      {shown.length === 0 ? (
        <p className="rounded-card bg-surface-2 px-4 py-6 text-center text-body text-text-2">
          {emptyText}
        </p>
      ) : (
        <ul
          aria-label={t('results')}
          className="flex flex-col divide-y divide-border rounded-card border border-border"
        >
          {shown.map((item) => (
            <li
              key={item.key}
              className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-start sm:justify-between"
            >
              <div className="flex min-w-0 gap-3">
                <span className="mt-0.5 shrink-0">{sevIcon[item.severity]}</span>
                <div className="min-w-0">
                  <p className="text-body">
                    <span className="sr-only">{item.categoryLabel}: </span>
                    {item.title}
                  </p>
                  {item.where && <p className="text-callout text-text-2">{item.where}</p>}
                </div>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-2 sm:justify-end">
                <StatusBadge status={item.status} requiresDecision={item.requiresDecision} />
                {item.actions}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function StatusBadge({
  status,
  requiresDecision,
}: {
  status: IssueItem['status'];
  requiresDecision: boolean;
}) {
  const t = useTranslations('org.imports.status');
  if (status === 'accepted') return <Badge tone="positive">{t('accepted')}</Badge>;
  if (status === 'fixed') return <Badge tone="positive">{t('fixed')}</Badge>;
  if (status === 'open')
    return <Badge tone={requiresDecision ? 'warning' : 'neutral'}>{t('open')}</Badge>;
  return <Badge tone="neutral">{t('info')}</Badge>;
}

export function DownloadButton({
  onDownload,
  loading,
  children,
}: {
  onDownload: () => void;
  loading?: boolean;
  children: ReactNode;
}) {
  return (
    <Button leading={<Download />} loading={loading ?? false} onClick={onDownload}>
      {children}
    </Button>
  );
}
