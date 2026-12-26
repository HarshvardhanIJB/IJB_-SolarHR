'use client';

import {
  Banner,
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  Field,
  Textarea,
  toast,
} from '@solarhr/ui';
import { TRPCClientError } from '@trpc/client';
import { MessageSquarePlus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';

const MAX = 2000;

/** Maps a server error key (errors.demo.suggestion.empty) to demo.errors text, else the generic one. */
export function useDemoErrorText() {
  const t = useTranslations('demo.errors');
  return (error: unknown): string => {
    const message = error instanceof TRPCClientError ? String(error.message) : '';
    const key = message.replace(/^errors\.demo\.suggestion\./, '').replace(/^errors\.demo\./, '');
    if (key && key !== message && t.has(key as never)) return t(key as never);
    if (message === 'errors.core.accessDenied') return t('accessDenied');
    return t('generic');
  };
}

/**
 * Demo mode only (the shells render it only then): a button on every staff and candidate screen
 * that opens a short form. The page address is read from the browser here, but the role and the
 * time are recorded by the server.
 */
export function SuggestButton() {
  const t = useTranslations('demo.suggest');
  const errorText = useDemoErrorText();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [failure, setFailure] = useState<string | null>(null);
  const create = trpc.demo.suggestions.create.useMutation();

  async function send() {
    setFailure(null);
    if (text.trim().length === 0) return setFailure(t('tooShort'));
    try {
      await create.mutateAsync({
        pagePath: `${window.location.pathname}${window.location.search}`,
        text,
      });
      toast({ tone: 'positive', title: t('thanks') });
      setText('');
      setOpen(false);
    } catch (error) {
      setFailure(errorText(error));
    }
  }

  return (
    <>
      <div
        data-sh-chrome
        className="fixed bottom-[calc(5rem+env(safe-area-inset-bottom))] right-4 z-30 md:bottom-6 md:right-6 print:hidden"
      >
        <Button
          variant="secondary"
          leading={<MessageSquarePlus />}
          onClick={() => setOpen(true)}
          data-testid="suggest-open"
          className="shadow-popover"
        >
          {t('button')}
        </Button>
      </div>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          title={t('title')}
          description={t('subtitle')}
          footer={
            <>
              <DialogClose asChild>
                <Button>{t('cancel')}</Button>
              </DialogClose>
              <Button
                variant="primary"
                loading={create.isPending}
                onClick={() => void send()}
                data-testid="suggest-send"
              >
                {t('send')}
              </Button>
            </>
          }
        >
          <div className="flex flex-col gap-4">
            {failure && <Banner tone="negative" title={failure} />}
            <Field label={t('label')}>
              <Textarea
                value={text}
                onChange={(event) => setText(event.target.value)}
                placeholder={t('placeholder')}
                maxLength={MAX}
                rows={5}
                autoFocus
                data-testid="suggest-text"
              />
            </Field>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
