'use client';

import {
  Banner,
  Button,
  DocumentViewer,
  Sheet,
  SheetContent,
  formatDate,
  Skeleton,
} from '@solarhr/ui';
import { Download } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import type { DocumentReadAdapter, DocumentSummary, DocumentVersionInfo } from './types';
import { formatBytes } from './upload';

export interface DocumentViewerPanelProps {
  document: DocumentSummary | null;
  adapter: DocumentReadAdapter;
  onClose: () => void;
  /** Turns an API error into text. */
  errorText?: (error: unknown) => string;
  /** Slot under the viewer, e.g. "Upload a new version". */
  footer?: React.ReactNode;
}

interface Shown {
  versions: DocumentVersionInfo[];
  versionId: string | null;
  url: string | null;
  mediaType: string | null;
  fileName: string | null;
}

/**
 * Side panel for one document: its versions (newest first) and the file itself, from a short-lived
 * signed link that the server issues (and audits) when a version is opened. Images show in the
 * zoomable viewer, PDFs in the browser's own viewer.
 */
export function DocumentViewerPanel({
  document,
  adapter,
  onClose,
  errorText,
  footer,
}: DocumentViewerPanelProps) {
  const t = useTranslations('documents');
  const [shown, setShown] = useState<Shown | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const open = async (documentId: string, versions: DocumentVersionInfo[], versionId: string) => {
    setLoading(true);
    setError(null);
    try {
      const link = await adapter.download(documentId, versionId);
      const version = versions.find((row) => row.id === versionId);
      setShown({
        versions,
        versionId,
        url: link.url,
        mediaType: link.mediaType ?? version?.mediaType ?? null,
        fileName: link.fileName,
      });
    } catch (failure) {
      setError(errorText?.(failure) ?? t('errors.generic'));
      setShown({ versions, versionId, url: null, mediaType: null, fileName: null });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setShown(null);
    setError(null);
    if (!document) return;
    let cancelled = false;
    void (async () => {
      try {
        const versions = await adapter.versions(document.id);
        if (cancelled) return;
        const first = versions.find((row) => !row.purged) ?? versions[0];
        if (!first) {
          setShown({ versions, versionId: null, url: null, mediaType: null, fileName: null });
          return;
        }
        await open(document.id, versions, first.id);
      } catch (failure) {
        if (!cancelled) setError(errorText?.(failure) ?? t('errors.generic'));
      }
    })();
    return () => {
      cancelled = true;
    };
    // The adapter object changes identity on every render of its owner; the document is the key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [document?.id]);

  const isImage = shown?.mediaType?.startsWith('image/') ?? false;
  const isPdf = shown?.mediaType === 'application/pdf';

  return (
    <Sheet open={document !== null} onOpenChange={(next) => !next && onClose()}>
      <SheetContent title={document?.title ?? ''} description={document?.typeName} footer={footer}>
        {error && <Banner tone="negative" title={error} />}
        {document && shown && (
          <div className="flex flex-col gap-5">
            <div className="min-h-64">
              {loading ? (
                <div role="status">
                  <span className="sr-only">{t('loading')}</span>
                  <Skeleton className="h-96 w-full" />
                </div>
              ) : shown.url && isImage ? (
                <DocumentViewer src={shown.url} alt={document.title} className="h-96" />
              ) : shown.url && isPdf ? (
                <iframe
                  title={document.title}
                  src={shown.url}
                  className="h-96 w-full rounded-card border border-border bg-surface-2"
                />
              ) : shown.url ? (
                <p className="text-text-2">{t('noPreview')}</p>
              ) : null}
            </div>
            {shown.url && (
              <Button asChild leading={<Download />}>
                <a
                  href={shown.url}
                  download={shown.fileName ?? undefined}
                  rel="noopener noreferrer"
                >
                  {t('download')}
                </a>
              </Button>
            )}
            <section aria-label={t('versions')}>
              <h3 className="mb-2 text-callout font-medium text-text-2">{t('versions')}</h3>
              <ul className="flex flex-col gap-1">
                {shown.versions.map((version) => (
                  <li key={version.id}>
                    <button
                      type="button"
                      disabled={version.purged}
                      aria-current={version.id === shown.versionId ? 'true' : undefined}
                      onClick={() => void open(document.id, shown.versions, version.id)}
                      className="flex w-full items-center justify-between gap-3 rounded-control px-3 py-2 text-left text-callout outline-none hover:bg-hover focus-visible:ring-3 focus-visible:ring-accent-soft aria-[current=true]:bg-accent-soft disabled:opacity-50"
                    >
                      <span className="min-w-0 break-all">
                        {t('version', { number: version.versionNo })} · {version.fileName}
                      </span>
                      <span className="num text-text-2">
                        {formatBytes(version.sizeBytes)} · {formatDate(String(version.createdAt))}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
