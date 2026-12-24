'use client';

import {
  Button,
  Combobox,
  Dialog,
  DialogContent,
  Field,
  Select,
  Textarea,
  toast,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { useErrorText } from './hooks';

/** Thank a colleague: who, which value, a few words. */
export function GiveKudosDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useTranslations('engagement.give');
  const tc = useTranslations('engagement.common');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const colleagues = trpc.engagement.kudos.colleagues.useQuery(undefined, {
    enabled: open,
    retry: false,
  });
  const values = trpc.engagement.kudos.values.useQuery(undefined, { enabled: open, retry: false });
  const [to, setTo] = useState<string | null>(null);
  const [value, setValue] = useState('');
  const [message, setMessage] = useState('');
  const give = trpc.engagement.kudos.give.useMutation({
    onSuccess: () => {
      toast({ title: t('sent'), tone: 'positive' });
      setTo(null);
      setValue('');
      setMessage('');
      void utils.engagement.kudos.invalidate();
      void utils.engagement.home.invalidate();
      onClose();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        title={t('title')}
        description={t('description')}
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>
              {tc('cancel')}
            </Button>
            <Button
              variant="primary"
              loading={give.isPending}
              disabled={!to || !value || !message.trim()}
              onClick={() => give.mutate({ toPersonId: to!, valueId: value, message })}
            >
              {t('send')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Field label={t('colleague')} required>
            <Combobox
              value={to}
              onValueChange={setTo}
              placeholder={t('colleaguePlaceholder')}
              searchPlaceholder={t('search')}
              emptyText={t('none')}
              options={(colleagues.data ?? []).map((c) => ({
                value: c.personId,
                label: c.name,
                hint: c.title,
              }))}
            />
          </Field>
          <Field label={t('value')} required>
            <Select
              value={value}
              onValueChange={setValue}
              options={(values.data ?? [])
                .filter((v) => v.active)
                .map((v) => ({ value: v.id, label: v.name }))}
            />
          </Field>
          <Field label={t('message')} required>
            <Textarea
              value={message}
              maxLength={500}
              onChange={(e) => setMessage(e.target.value)}
            />
          </Field>
        </div>
      </DialogContent>
    </Dialog>
  );
}
