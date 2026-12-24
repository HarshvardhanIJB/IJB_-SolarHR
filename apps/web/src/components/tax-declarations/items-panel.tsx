'use client';

import { Badge, Banner, Button, Card, FileUploader, toast, type Tone } from '@solarhr/ui';
import { FileText } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { putToSignedUrl } from '../documents/upload';
import { dayText, useMoney } from '../loans/hooks';
import { useItemName, useTaxError, type TaxItem } from './hooks';

export const PROOF_TONE: Record<TaxItem['status'], Tone> = {
  no_proof: 'neutral',
  pending: 'warning',
  accepted: 'positive',
  rejected: 'negative',
};

/**
 * The items of the employee's declaration that need proof: what was declared, where each stands,
 * why one was sent back, and a place to add a photo or a file while the proof window is open.
 */
export function ItemsPanel({
  taxYear,
  items,
  proofsOpen,
}: {
  taxYear: string;
  items: TaxItem[];
  proofsOpen: boolean;
}) {
  const t = useTranslations('taxDeclarations.items');
  const tm = useTranslations('taxDeclarations.mine');
  const te = useTranslations('taxDeclarations.errors');
  const money = useMoney();
  const name = useItemName();
  const fail = useTaxError();
  const utils = trpc.useUtils();
  const request = trpc.taxDeclarations.requestUpload.useMutation();
  const complete = trpc.taxDeclarations.completeUpload.useMutation();
  const withdraw = trpc.taxDeclarations.withdrawProof.useMutation();
  const open = trpc.taxDeclarations.openProof.useMutation();
  const [busy, setBusy] = useState<string | null>(null);
  const refresh = () => void utils.taxDeclarations.invalidate();
  const failed = (error: unknown) => toast({ title: fail(error), tone: 'negative' });

  const upload = async (itemKey: string, file: File) => {
    setBusy(itemKey);
    try {
      const ticket = await request.mutateAsync({
        taxYear,
        itemKey,
        fileName: file.name,
        mediaType: file.type,
        sizeBytes: file.size,
      });
      await putToSignedUrl(ticket.url, ticket.headers, file, () => undefined);
      const done = await complete.mutateAsync({ taxYear, itemKey, intentId: ticket.intentId });
      if (done.status === 'completed') toast({ title: t('uploaded'), tone: 'positive' });
      else toast({ title: te('fileType'), tone: 'negative' });
    } catch (error) {
      failed(error);
    } finally {
      setBusy(null);
      refresh();
    }
  };

  if (items.length === 0) return <p className="text-callout text-text-2">{tm('noItems')}</p>;
  return (
    <ul className="flex flex-col gap-3">
      {items.map((item) => (
        <li key={item.key}>
          <Card padding="md" data-testid="tax-item" data-item={item.key}>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <h3 className="min-w-0 text-headline">{name(item)}</h3>
              <Badge tone={PROOF_TONE[item.status]}>{t(`status.${item.status}`)}</Badge>
            </div>
            <p className="num mt-1 text-callout text-text-2">
              {t('declared')}{' '}
              <span data-testid="item-declared">
                {item.kind === 'rent'
                  ? t('perMonth', { amount: money(item.declared) })
                  : money(item.declared)}
              </span>
              {item.accepted !== null && item.status === 'accepted' && (
                <span data-testid="item-accepted">
                  {' · '}
                  {t('accepted', { amount: money(item.accepted) })}
                </span>
              )}
            </p>
            {item.parts.map((part) => (
              <p key={part.key} className="num text-callout text-text-2" data-testid="item-part">
                {t(`part.${part.key}`, { amount: money(part.declared) })}
                {part.accepted !== null &&
                  item.status === 'accepted' &&
                  ` · ${t('accepted', { amount: money(part.accepted) })}`}
              </p>
            ))}
            {item.reason && (
              <div className="mt-2">
                <Banner tone="negative" title={t('status.rejected')}>
                  <span data-testid="item-reason">{item.reason}</span>
                </Banner>
              </div>
            )}
            {item.proofs.length > 0 && (
              <ul className="mt-3 flex flex-col gap-2">
                {item.proofs.map((proof) => (
                  <li key={proof.id} className="flex flex-wrap items-center gap-2 text-callout">
                    <FileText aria-hidden="true" className="size-4 text-text-2" />
                    <span className="min-w-0 flex-1 truncate" data-testid="proof-name">
                      {proof.fileName}
                    </span>
                    <span className="text-caption text-text-2">{dayText(proof.uploadedOn)}</span>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        open.mutate(
                          { proofId: proof.id },
                          {
                            onSuccess: (link) => window.open(link.url, '_blank', 'noopener'),
                            onError: failed,
                          },
                        )
                      }
                    >
                      {t('open')}
                    </Button>
                    {item.status === 'pending' && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          withdraw.mutate(
                            { proofId: proof.id },
                            {
                              onSuccess: () => {
                                toast({ title: t('withdrawn'), tone: 'positive' });
                                refresh();
                              },
                              onError: failed,
                            },
                          )
                        }
                      >
                        {t('withdraw')}
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {proofsOpen && (
              <div className="mt-3">
                <FileUploader
                  camera
                  compact
                  accept="image/jpeg,image/png,application/pdf"
                  title={t('addProof')}
                  hint={t('proofHint')}
                  disabled={busy === item.key}
                  onFiles={(files) => {
                    const file = files[0];
                    if (file) void upload(item.key, file);
                  }}
                />
              </div>
            )}
          </Card>
        </li>
      ))}
    </ul>
  );
}
