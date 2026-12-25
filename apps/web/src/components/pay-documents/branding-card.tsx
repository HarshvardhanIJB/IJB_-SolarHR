'use client';

import { Button, Card, CardHeader, Field, FileUploader, Input, Skeleton, toast } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';

const PARTS = ['logo', 'letterhead'] as const;
type Part = (typeof PARTS)[number];
const MAX_BYTES = 2 * 1024 * 1024;

interface Chosen {
  fileName: string;
  mediaType: 'image/png' | 'image/jpeg';
  contentBase64: string;
}

/** `null`: take the present picture off; a part left out stays as it is. */
type Draft = Partial<Record<Part, Chosen | null>>;

const read = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error('read'));
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.readAsDataURL(file);
  });

/** A stored picture as it will print: on white, as paper is. */
function Picture({ src, alt }: { src: string; alt: string }) {
  return (
    <span className="inline-block max-w-full rounded-control border border-border bg-[Canvas] p-2 scheme-light">
      {/* eslint-disable-next-line @next/next/no-img-element -- a data URI: nothing to optimise or fetch. */}
      <img src={src} alt={alt} className="max-h-24 max-w-full object-contain" />
    </span>
  );
}

/** The pictures of an entity waiting for approval, beside the change that proposes them. */
export function WaitingPictures({ entityId }: { entityId: string }) {
  const t = useTranslations('payDocuments.branding');
  const branding = trpc.payDocuments.branding.get.useQuery({ entityId }, { retry: false });
  const waiting = branding.data?.waiting;
  if (!waiting) return null;
  return (
    <div className="mb-4 flex flex-col gap-3">
      {PARTS.filter((part) => part in waiting).map((part) => {
        const src = waiting[part];
        return src ? (
          <div key={part} className="flex flex-col gap-1">
            <p className="text-callout text-text-2">{t('waiting', { name: t(part) })}</p>
            <Picture src={src} alt={t('waiting', { name: t(part) })} />
          </div>
        ) : (
          <p key={part} className="text-body">
            {t('waitingRemoval', { name: t(part) })}
          </p>
        );
      })}
    </div>
  );
}

/** The logo and letterhead of a legal entity: a change is approved by a second person. */
export function BrandingCard({
  entityId,
  blocked,
  onSent,
}: {
  entityId: string;
  /** A change to this entity is already waiting. */
  blocked: boolean;
  onSent: () => void;
}) {
  const t = useTranslations('payDocuments.branding');
  const utils = trpc.useUtils();
  const branding = trpc.payDocuments.branding.get.useQuery({ entityId }, { retry: false });
  const [draft, setDraft] = useState<Draft>({});
  const [reason, setReason] = useState('');
  const propose = trpc.payDocuments.branding.propose.useMutation({
    onSuccess: () => {
      setDraft({});
      setReason('');
      toast({ title: t('sent'), tone: 'positive' });
      void utils.payDocuments.branding.invalidate();
      onSent();
    },
    onError: () => toast({ title: t('failed'), tone: 'negative' }),
  });

  const choose = async (part: Part, file: File) => {
    const mediaType = file.type;
    if ((mediaType !== 'image/png' && mediaType !== 'image/jpeg') || file.size > MAX_BYTES) {
      toast({ title: t('tooBig'), tone: 'negative' });
      return;
    }
    const contentBase64 = await read(file);
    setDraft((d) => ({ ...d, [part]: { fileName: file.name, mediaType, contentBase64 } }));
  };
  const clear = (part: Part) =>
    setDraft((d) => {
      const next = { ...d };
      delete next[part];
      return next;
    });

  return (
    <Card data-testid="branding">
      <CardHeader title={t('title')} subtitle={t('hint')} />
      {branding.isLoading && <Skeleton className="h-32" />}
      {branding.isError && <LoadError query={branding} title={t('failed')} />}
      {branding.data && (
        <div className="flex flex-col gap-6">
          <WaitingPictures entityId={entityId} />
          {PARTS.map((part) => {
            const now = branding.data[part];
            const chosen = draft[part];
            const name = t(part);
            return (
              <section key={part} className="flex flex-col gap-2" data-testid={`branding-${part}`}>
                <h3 className="text-headline">{name}</h3>
                <p className="text-callout text-text-2">{t(`${part}Hint`)}</p>
                {now ? (
                  <Picture src={now} alt={t('now', { name })} />
                ) : (
                  <p className="text-body text-text-2">{t('none')}</p>
                )}
                {!blocked && (
                  <>
                    <FileUploader
                      compact
                      accept="image/png,image/jpeg"
                      title={t('choose', { name })}
                      onFiles={(files) => {
                        if (files[0]) void choose(part, files[0]);
                      }}
                    />
                    {chosen && (
                      <p className="text-body">{t('chosen', { file: chosen.fileName })}</p>
                    )}
                    {chosen === null && <p className="text-body">{t('willRemove', { name })}</p>}
                    <div className="flex flex-wrap gap-2">
                      {now && chosen === undefined && (
                        <Button size="sm" onClick={() => setDraft((d) => ({ ...d, [part]: null }))}>
                          {t('takeOff', { name })}
                        </Button>
                      )}
                      {chosen !== undefined && (
                        <Button size="sm" variant="ghost" onClick={() => clear(part)}>
                          {t('keep', { name })}
                        </Button>
                      )}
                    </div>
                  </>
                )}
              </section>
            );
          })}
          {blocked ? (
            <p className="text-body text-text-2">{t('pending')}</p>
          ) : (
            <div className="flex flex-col gap-3">
              <Field label={t('reason')}>
                <Input value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
              </Field>
              <Button
                variant="primary"
                className="self-start"
                loading={propose.isPending}
                disabled={Object.keys(draft).length === 0}
                onClick={() => propose.mutate({ entityId, ...draft, reason: reason || null })}
              >
                {t('send')}
              </Button>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}
