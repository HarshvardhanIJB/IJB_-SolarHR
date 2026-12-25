'use client';

import { Banner, FileUploader } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { putToSignedUrl } from '../documents/upload';
import { useBenefitError } from './hooks';

/** One proof (a photo or PDF) for a dependant or a life event, uploaded as soon as it is chosen. */
export function ProofUpload({
  value,
  onUploaded,
  label,
}: {
  value: string | null;
  onUploaded: (documentId: string | null) => void;
  label: string;
}) {
  const t = useTranslations('benefits.proof');
  const errorText = useBenefitError();
  const request = trpc.benefits.mine.proofRequest.useMutation();
  const complete = trpc.benefits.mine.proofComplete.useMutation();
  const [name, setName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const send = async (file: File) => {
    setError(null);
    setBusy(true);
    onUploaded(null);
    try {
      const ticket = await request.mutateAsync({
        fileName: file.name,
        mediaType: file.type,
        sizeBytes: file.size,
      });
      await putToSignedUrl(ticket.url, ticket.headers, file, () => {});
      const done = await complete.mutateAsync({ intentId: ticket.intentId });
      setName(file.name);
      onUploaded(done.documentId);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-2" data-testid="proof-upload">
      <FileUploader
        compact
        accept="application/pdf,image/jpeg,image/png"
        title={label}
        hint={t('hint')}
        disabled={busy}
        onFiles={(files) => files[0] && void send(files[0])}
      />
      <p className="text-caption text-text-2" role="status">
        {busy ? t('uploading') : value && name ? t('added', { name }) : ''}
      </p>
      {error && <Banner tone="negative" title={error} />}
    </div>
  );
}
