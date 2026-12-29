'use client';

import { Badge, Banner, Button, DocumentViewer, FileUploader, toast } from '@solarhr/ui';
import { ExternalLink } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { offered } from '@solarhr/module-expenses/client';
import { useEffect, useState } from 'react';
import { trpc } from '../../trpc/client';
import type { RouterOutputs } from './hooks';
import { openLink, useErrorText } from './hooks';
import { putToSignedUrl } from '../documents/upload';
import { askPosition } from './position';

/*
 * Bills that start from their photo (when reading is switched on): take the photo, wait while it is
 * read, then check the values beside it. A photo becomes a line only when the person saves it.
 */

export type PendingPhoto = RouterOutputs['expenses']['photos']['pending'][number];

export const isReading = (photo: PendingPhoto) =>
  photo.reading?.state === 'queued' || photo.reading?.state === 'running';

export function usePendingPhotos(claimId: string | undefined, enabled: boolean) {
  return trpc.expenses.photos.pending.useQuery(
    { claimId: claimId! },
    {
      enabled: Boolean(claimId) && enabled,
      retry: false,
      // While something is being read, look again shortly; otherwise stay still.
      refetchInterval: (query) => (query.state.data?.some(isReading) ? 2_000 : false),
    },
  );
}

export function PhotoAdder({ claimId, onAdded }: { claimId: string; onAdded: () => void }) {
  const t = useTranslations('expenses.photo');
  const tb = useTranslations('expenses.bill');
  const errorText = useErrorText();
  const [busy, setBusy] = useState(false);
  const request = trpc.expenses.photos.request.useMutation();
  const complete = trpc.expenses.photos.complete.useMutation();
  const add = async (file: File) => {
    // Asked at the moment the bill is chosen, not after the upload.
    const position = askPosition();
    setBusy(true);
    try {
      const { billId, ticket } = await request.mutateAsync({
        claimId,
        fileName: file.name,
        mediaType: file.type,
        sizeBytes: file.size,
      });
      await putToSignedUrl(ticket.url, ticket.headers, file, () => undefined);
      await complete.mutateAsync({
        claimId,
        billId,
        intentId: ticket.intentId,
        position: await position,
      });
      onAdded();
    } catch (error) {
      toast({ title: errorText(error), tone: 'negative' });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-2" data-testid="photo-adder">
      <FileUploader
        camera
        compact
        disabled={busy}
        accept="image/jpeg,image/png,image/webp,application/pdf"
        title={busy ? t('uploading') : t('take')}
        hint={tb('fileHint')}
        onFiles={(files) => {
          if (files[0]) void add(files[0]);
        }}
      />
      <p className="text-caption text-text-2" data-testid="photo-notice">
        {t('sentNotice')} {tb('locationNotice')}
      </p>
    </div>
  );
}

export function PendingPhotoCard({
  photo,
  onCheck,
  onDiscarded,
}: {
  photo: PendingPhoto;
  /** With the photo as it stands now, which may be newer than the card's. */
  onCheck: (photo: PendingPhoto) => void;
  onDiscarded: () => void;
}) {
  const t = useTranslations('expenses.photo');
  const errorText = useErrorText();
  const discard = trpc.expenses.photos.discard.useMutation({
    onSuccess: onDiscarded,
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const state = photo.reading?.state;
  const reading = isReading(photo);
  // Read, and nothing sure enough to fill in: to the person that is not read.
  const nothing = state === 'done' && Object.keys(offered(photo.reading!.proposed)).length === 0;
  const stop = trpc.expenses.photos.stopReading.useMutation({
    // The reading may have finished before the press: then it opens with what was read.
    onSuccess: (now) => onCheck(now),
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  return (
    <div
      className="border-t border-border pt-4"
      data-testid="pending-photo"
      data-state={state ?? 'none'}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-headline">{t('waiting')}</p>
        <Badge
          tone={state === 'done' && !nothing ? 'positive' : reading ? 'neutral' : 'warning'}
          icon={false}
        >
          <span role="status">
            {reading
              ? t('reading')
              : nothing
                ? t('failed')
                : state === 'done'
                  ? t('ready')
                  : state
                    ? t(
                        state === 'skipped'
                          ? skippedWords(photo.reading?.errorCode ?? null)
                          : (state as 'failed'),
                      )
                    : t('notRead')}
          </span>
        </Badge>
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button
          size="sm"
          variant={reading ? 'ghost' : 'primary'}
          loading={stop.isPending}
          // Typing while it is still being read stops the reading.
          onClick={() => (reading ? stop.mutate({ captureId: photo.captureId }) : onCheck(photo))}
          data-testid="check-photo"
        >
          {reading ? t('typeNow') : t('check')}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          loading={discard.isPending}
          onClick={() => discard.mutate({ captureId: photo.captureId })}
        >
          {t('discard')}
        </Button>
      </div>
    </div>
  );
}

/** Why nothing was read, in the words of the reason there was. */
export function skippedWords(errorCode: string | null): 'skipped' | 'skippedNoKey' | 'notRead' {
  if (errorCode === 'not_configured') return 'skippedNoKey';
  return errorCode === 'too_large' || errorCode === 'unsupported_type' ? 'skipped' : 'notRead';
}

/** The photo beside the fields, fetched by a short-lived link. A PDF opens in its own tab. */
export function PhotoPreview({ photo }: { photo: PendingPhoto }) {
  const t = useTranslations('expenses.photo');
  const errorText = useErrorText();
  const [url, setUrl] = useState<string | null>(null);
  const { mutate, error } = trpc.expenses.photos.download.useMutation({
    onSuccess: (link) => setUrl(link.url),
  });
  useEffect(() => {
    mutate({ captureId: photo.captureId });
  }, [mutate, photo.captureId]);
  if (error) return <Banner tone="negative" title={errorText(error)} />;
  if (!url) return <p className="rounded-control bg-surface-2 p-4">{t('uploading')}</p>;
  return (
    <div data-testid="photo-preview">
      {photo.mediaType === 'application/pdf' ? (
        <Button leading={<ExternalLink />} onClick={() => openLink(url)}>
          {t('openFile')}
        </Button>
      ) : (
        <DocumentViewer src={url} alt={t('alt')} className="h-[420px]" />
      )}
    </div>
  );
}
