'use client';

import { Badge, Button, Card, EmptyState, formatDate } from '@solarhr/ui';
import { Eye, FileText } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { DocumentSummary, ExpiryState } from './types';

const tone = {
  none: 'neutral',
  valid: 'positive',
  expiring: 'warning',
  expired: 'negative',
} as const satisfies Record<ExpiryState, string>;

export interface DocumentListProps {
  documents: DocumentSummary[];
  onOpen?: (document: DocumentSummary) => void;
  /** An action for the empty state (usually "Upload"). */
  emptyAction?: React.ReactNode;
  loading?: boolean;
}

/**
 * The documents of a record: type, title, upload date and an expiry state that is never colour
 * alone (a word and an icon-less badge: "Expired", "Expires in 12 days"). Each row opens the viewer.
 */
export function DocumentList({ documents, onOpen, emptyAction, loading }: DocumentListProps) {
  const t = useTranslations('documents');
  if (loading) {
    return (
      <Card>
        <p className="text-text-2">{t('loading')}</p>
      </Card>
    );
  }
  if (documents.length === 0) {
    return (
      <Card>
        <EmptyState
          compact
          illustration="documents"
          title={t('emptyTitle')}
          description={t('emptyBody')}
          action={emptyAction}
        />
      </Card>
    );
  }
  return (
    <Card padding="none">
      <ul className="divide-y divide-border">
        {documents.map((document) => (
          <li key={document.id} className="flex items-center gap-3 p-4">
            <span className="grid size-10 shrink-0 place-items-center rounded-control bg-surface-2 text-text-2">
              <FileText aria-hidden="true" className="size-5" />
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-body font-medium">{document.title}</p>
              <p className="truncate text-callout text-text-2">
                {document.typeName} · {t('uploaded', { date: formatDate(document.uploadedAt) })}
              </p>
            </div>
            <Badge tone={tone[document.expiry]}>
              {document.expiry === 'none'
                ? t('noExpiry')
                : document.expiry === 'expired'
                  ? t('expired', { date: formatDate(document.expiresOn!) })
                  : document.expiry === 'expiring'
                    ? t('expiringIn', { count: document.daysLeft ?? 0 })
                    : t('validUntil', { date: formatDate(document.expiresOn!) })}
            </Badge>
            {document.correctionRequested && <Badge tone="accent">{t('correction')}</Badge>}
            {onOpen && (
              <Button size="sm" leading={<Eye />} onClick={() => onOpen(document)}>
                {t('view')}
                <span className="sr-only">: {document.title}</span>
              </Button>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}
