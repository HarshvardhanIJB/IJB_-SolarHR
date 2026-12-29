'use client';

import { Banner, Button, Dialog, DialogContent, toast } from '@solarhr/ui';
import { Copy } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { absoluteLink, when } from './hooks';

export interface ShownLink {
  name: string;
  link: string | null;
  expiresAt: string | Date;
  sentTo: 'email' | null;
  sendFailed?: boolean | undefined;
}

/**
 * Invitation links, shown once: whoever closes this cannot see them again (only a new invitation,
 * which cancels the old one, can). Each link is single use and lapses after 72 hours.
 */
export function LinkDialog({ links, onClose }: { links: ShownLink[]; onClose: () => void }) {
  const t = useTranslations('access.link');
  async function copy(link: string) {
    try {
      await navigator.clipboard.writeText(absoluteLink(link));
      toast({ title: t('copied'), tone: 'positive' });
    } catch {
      /* clipboard blocked: the link stays visible to copy by hand */
    }
  }
  return (
    <Dialog open={links.length > 0} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={t('title')}
        description={t('description')}
        size="lg"
        footer={
          <Button variant="primary" onClick={onClose} data-testid="links-done">
            {t('done')}
          </Button>
        }
      >
        <div className="flex flex-col gap-4">
          <Banner tone="warning" title={t('onceTitle')}>
            {t('onceBody')}
          </Banner>
          <ul className="flex flex-col gap-3">
            {links.map((entry) => (
              <li key={`${entry.name}-${entry.link ?? 'sent'}`} className="flex flex-col gap-1.5">
                <span className="text-callout font-medium">{entry.name}</span>
                {entry.sendFailed && <Banner tone="warning" title={t('sendFailed')} />}
                {entry.link ? (
                  <div className="flex items-start gap-2">
                    <code
                      className="min-w-0 flex-1 break-all rounded-control bg-surface-2 px-3 py-2 text-caption"
                      data-testid="invitation-link"
                    >
                      {absoluteLink(entry.link)}
                    </code>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => void copy(entry.link!)}
                      aria-label={t('copyFor', { name: entry.name })}
                    >
                      <Copy aria-hidden="true" />
                      {t('copy')}
                    </Button>
                  </div>
                ) : (
                  <span className="text-callout text-text-2">{t('sent')}</span>
                )}
                <span className="text-caption text-text-2">
                  {t('expires', { when: when(entry.expiresAt) })}
                </span>
              </li>
            ))}
          </ul>
        </div>
      </DialogContent>
    </Dialog>
  );
}
