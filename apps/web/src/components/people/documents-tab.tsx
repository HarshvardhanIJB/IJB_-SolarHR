'use client';

import { Button, Sheet, SheetContent } from '@solarhr/ui';
import { Upload } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import {
  DocumentList,
  DocumentUpload,
  DocumentViewerPanel,
  type DocumentReadAdapter,
  type DocumentSummary,
  type DocumentUploadAdapter,
} from '../documents';
import { useErrorText } from './hooks';
import { LoadError } from '../load-error';

/**
 * Documents of one person, on the reusable pieces in `components/documents`: this screen only
 * supplies the adapters that call the people procedures (which set owner, entity and department
 * on the server) and decides who sees the upload button.
 */
export function DocumentsTab({ personId, canUpload }: { personId: string; canUpload: boolean }) {
  const t = useTranslations('people.documents');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const list = trpc.people.documents.list.useQuery({ personId }, { retry: false });
  const types = trpc.people.documents.types.useQuery(
    { personId },
    { retry: false, enabled: canUpload },
  );
  const request = trpc.people.documents.requestUpload.useMutation();
  const complete = trpc.people.documents.completeUpload.useMutation();
  const consent = trpc.people.documents.recordConsent.useMutation();
  const detail = trpc.people.documents.detail.useMutation();
  const download = trpc.people.documents.download.useMutation();
  const [uploading, setUploading] = useState(false);
  const [viewing, setViewing] = useState<DocumentSummary | null>(null);

  const uploadAdapter: DocumentUploadAdapter = useMemo(
    () => ({
      request: async (input) => {
        const ticket = await request.mutateAsync({
          personId,
          ...input,
          expiresOn: input.expiresOn ?? null,
        });
        return { intentId: ticket.intentId, url: ticket.url, headers: ticket.headers };
      },
      complete: (intentId) => complete.mutateAsync({ personId, intentId }),
      recordConsent: (typeKey, text) => consent.mutateAsync({ personId, typeKey, text }),
    }),
    [personId, request, complete, consent],
  );
  const readAdapter: DocumentReadAdapter = useMemo(
    () => ({
      versions: async (documentId) => (await detail.mutateAsync({ personId, documentId })).versions,
      download: async (documentId, versionId) => {
        const result = await download.mutateAsync({
          personId,
          documentId,
          ...(versionId ? { versionId } : {}),
        });
        return { url: result.url, fileName: result.fileName, mediaType: result.version.mediaType };
      },
    }),
    [personId, detail, download],
  );

  const refresh = () => {
    void utils.people.documents.invalidate();
    void utils.people.profile.completeness.invalidate({ personId });
    void utils.people.directory.invalidate();
    void utils.people.profile.activity.invalidate({ personId });
  };

  return (
    <div className="flex flex-col gap-4">
      {list.isError && (
        <LoadError query={list} title={t('loadFailed')}>
          {errorText(list.error)}
        </LoadError>
      )}
      <div className="flex justify-end">
        {canUpload && (
          <Button variant="primary" leading={<Upload />} onClick={() => setUploading(true)}>
            {t('upload')}
          </Button>
        )}
      </div>
      {!list.isLoadingError && (
        <DocumentList
          documents={(list.data ?? []) as DocumentSummary[]}
          loading={list.isLoading}
          onOpen={setViewing}
          emptyAction={
            canUpload ? (
              <Button variant="primary" leading={<Upload />} onClick={() => setUploading(true)}>
                {t('upload')}
              </Button>
            ) : undefined
          }
        />
      )}
      <DocumentViewerPanel
        document={viewing}
        adapter={readAdapter}
        onClose={() => setViewing(null)}
        errorText={errorText}
      />
      <Sheet open={uploading} onOpenChange={setUploading}>
        <SheetContent title={t('uploadTitle')} description={t('uploadBody')}>
          {types.isLoading ? (
            <p className="text-text-2">{t('loading')}</p>
          ) : (
            <DocumentUpload
              types={types.data ?? []}
              adapter={uploadAdapter}
              errorText={errorText}
              onUploaded={refresh}
            />
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}
