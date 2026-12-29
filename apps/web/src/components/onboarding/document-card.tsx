'use client';

import {
  Banner,
  Button,
  Card,
  FileUploader,
  UploadList,
  cn,
  formatDate,
  toast,
  type UploadItem,
} from '@solarhr/ui';
import { ExternalLink, FileText } from 'lucide-react';
import { useState } from 'react';
import { acceptFor, checkFile, formatBytes } from '../documents';
import { LoadError } from '../load-error';
import { StatusBadge } from './fields';
import { useFlow } from './flow';
import { useOnboardingError, useT, type CandidateCase } from './hooks';

type Item = CandidateCase['steps'][number]['items'][number];

/**
 * One document of the checklist: what it is and why it is asked, the file given (taken with the camera
 * or chosen from the phone), and the choices the checklist allows: send it, or promise it for later. The
 * server decides who may upload and which kinds of file the item takes; the screen checks first so a
 * wrong file is refused before anything is sent.
 */
export function DocumentCard({ item }: { item: Item }) {
  const t = useT('s.documents');
  const c = useT('common');
  const flow = useFlow();
  const errorText = useOnboardingError();
  const doc = flow.useDocument(item.key);
  const [uploading, setUploading] = useState<UploadItem | null>(null);
  const [busy, setBusy] = useState(false);
  const info = doc.data;
  const files = info?.files ?? [];
  const status = item.status;
  const locked = status === 'accepted';
  const own = flow.mode === 'candidate';
  const fail = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });

  const onFiles = async (picked: File[]) => {
    const file = picked[0];
    if (!file || !info) return;
    const wrong = checkFile(info.type, file);
    if (wrong) {
      toast({ title: t(`wrong.${wrong}`), tone: 'negative' });
      return;
    }
    const id = `${item.key}-${Date.now()}`;
    setUploading({
      id,
      name: file.name,
      size: formatBytes(file.size),
      status: 'uploading',
      progress: 0,
    });
    try {
      await flow.upload({
        key: item.key,
        file,
        onProgress: (fraction) => setUploading((u) => (u ? { ...u, progress: fraction } : u)),
      });
      setUploading(null);
      await doc.refetch();
      toast({ title: t('uploaded'), tone: 'positive' });
    } catch (error) {
      setUploading({
        id,
        name: file.name,
        size: formatBytes(file.size),
        status: 'error',
        message: errorText(error),
      });
    }
  };

  const send = async () => {
    setBusy(true);
    try {
      await flow.submit(item.key);
      toast({ title: c('sent'), tone: 'positive' });
    } catch (error) {
      fail(error);
    } finally {
      setBusy(false);
    }
  };
  const later = async () => {
    setBusy(true);
    try {
      const result = await flow.toFollow(item.key);
      toast({ title: t('promised', { date: formatDate(result.dueDate) }) });
    } catch (error) {
      fail(error);
    } finally {
      setBusy(false);
    }
  };
  const open = async (documentId: string) => {
    try {
      window.open(await flow.openDocument(item.key, documentId), '_blank', 'noopener');
    } catch (error) {
      fail(error);
    }
  };

  const current = files.find((f) => f.current);
  const canSend = !!current && (status === 'in_progress' || status === 'to_follow');
  return (
    <Card className="flex flex-col gap-4" data-testid={`doc-${item.key}`} data-status={status}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="break-words text-headline">
            {item.label}
            {!item.mandatory && (
              <span className="ml-2 text-callout font-normal text-text-2">{c('optional')}</span>
            )}
          </h3>
          {item.hint && <p className="mt-1 text-callout text-text-2">{item.hint}</p>}
        </div>
        <StatusBadge status={status} own={own} />
      </div>
      {status === 'rejected' && item.returnReason && (
        <Banner tone="warning" title={c('returnedTitle')}>
          <span data-testid="return-reason">{item.returnReason}</span>
        </Banner>
      )}
      {status === 'to_follow' && (
        <Banner tone="info" title={t('promisedTitle')}>
          {item.toFollowDue ? t('promisedBody', { date: formatDate(item.toFollowDue) }) : null}
        </Banner>
      )}
      {doc.isError && !info && <LoadError query={doc} />}
      {info?.originalRequired && <p className="text-callout text-text-2">{t('originalNote')}</p>}
      {current && (
        <ul className="flex flex-col gap-2" data-testid="doc-files">
          <li
            className={cn(
              'flex items-center gap-3',
              own
                ? 'border-t border-border pt-4'
                : 'rounded-card border border-border bg-surface p-3',
            )}
          >
            <span className="grid size-[40px] shrink-0 place-items-center rounded-control bg-surface-2 text-text-2">
              <FileText aria-hidden="true" className="size-5" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-callout font-medium">
                {current.fileName ?? current.title}
              </span>
              <span className="block text-caption text-text-2">
                {t('fileCount', { count: files.length })}
              </span>
            </span>
            <Button
              variant="ghost"
              size="sm"
              leading={<ExternalLink aria-hidden="true" />}
              onClick={() => void open(current.documentId)}
            >
              {t('view')}
            </Button>
          </li>
        </ul>
      )}
      {uploading && <UploadList items={[uploading]} onRemove={() => setUploading(null)} />}
      {!locked && info && (
        <FileUploader
          compact
          camera
          accept={acceptFor(info.type)}
          title={current ? t('replace') : t('add', { name: item.label })}
          hint={t('hint', { size: formatBytes(info.type.maxSizeBytes) })}
          onFiles={(f) => void onFiles(f)}
          disabled={uploading?.status === 'uploading'}
        />
      )}
      {!locked && (
        <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
          {item.toFollowAllowed &&
            (status === 'not_started' || status === 'in_progress' || status === 'rejected') && (
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => void later()}
                data-testid={`later-${item.key}`}
              >
                {t('later')}
              </Button>
            )}
          {canSend && (
            <Button
              variant="primary"
              loading={busy}
              onClick={() => void send()}
              data-testid={`send-${item.key}`}
            >
              {c('send')}
            </Button>
          )}
        </div>
      )}
    </Card>
  );
}
