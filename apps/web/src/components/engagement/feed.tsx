'use client';

import {
  Avatar,
  Badge,
  Button,
  Dialog,
  DialogContent,
  Field,
  Textarea,
  formatDate,
  toast,
} from '@solarhr/ui';
import { Trophy } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { useErrorText, type FeedItem } from './hooks';

/** Thank-you notes and awards, newest first. A moderator may hide a note, saying why. */
export function Feed({ items, canHide = false }: { items: FeedItem[]; canHide?: boolean }) {
  const t = useTranslations('engagement.feed');
  const [hiding, setHiding] = useState<string | null>(null);
  return (
    <>
      <ul
        aria-label={t('label')}
        className="flex flex-col divide-y divide-border"
        data-testid="feed"
      >
        {items.map((item) => (
          <li
            key={`${item.kind}-${item.id}`}
            className="flex gap-3 py-4 first:pt-0 last:pb-0"
            data-testid="feed-item"
            data-kind={item.kind}
          >
            {item.kind === 'award' ? (
              <span className="grid size-8 shrink-0 place-items-center rounded-full bg-accent-wash text-accent-ink">
                <Trophy aria-hidden="true" className="size-4" />
              </span>
            ) : (
              <Avatar name={item.fromName} size="sm" />
            )}
            <div className="min-w-0 flex-1">
              <p className="text-body">
                <Link
                  href={`/staff/recognition/${item.toPersonId}`}
                  className="rounded-xs font-medium hover:underline focus-visible:outline-2 focus-visible:outline-accent"
                >
                  {item.kind === 'award'
                    ? t('awarded', { to: item.toName })
                    : t('thanked', { from: item.fromName, to: item.toName })}
                </Link>
              </p>
              <p className="whitespace-pre-wrap break-words text-body">{item.message}</p>
              <p className="mt-1 flex flex-wrap items-center gap-2 text-callout text-text-2">
                <Badge tone="accent" icon={false}>
                  {item.label}
                </Badge>
                <time dateTime={item.on}>{formatDate(item.on, 'en-IN', 'short')}</time>
              </p>
              {item.hiddenReason && (
                <p className="mt-1 text-callout text-negative-ink">
                  {t('hidden', { reason: item.hiddenReason })}
                </p>
              )}
            </div>
            {canHide && item.kind === 'kudos' && !item.hiddenReason && (
              <Button size="sm" variant="ghost" onClick={() => setHiding(item.id)}>
                {t('hide')}
              </Button>
            )}
          </li>
        ))}
      </ul>
      {hiding && <HideDialog id={hiding} onClose={() => setHiding(null)} />}
    </>
  );
}

function HideDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const t = useTranslations('engagement.feed');
  const tc = useTranslations('engagement.common');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const [reason, setReason] = useState('');
  const hide = trpc.engagement.kudos.hide.useMutation({
    onSuccess: () => {
      toast({ title: t('hiddenToast'), tone: 'positive' });
      void utils.engagement.kudos.invalidate();
      void utils.engagement.home.invalidate();
      onClose();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={t('hideTitle')}
        description={t('hideBody')}
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              {tc('cancel')}
            </Button>
            <Button
              variant="primary"
              loading={hide.isPending}
              disabled={reason.trim().length < 3}
              onClick={() => hide.mutate({ id, reason })}
            >
              {t('hide')}
            </Button>
          </>
        }
      >
        <Field label={t('reason')} required>
          <Textarea value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} />
        </Field>
      </DialogContent>
    </Dialog>
  );
}
