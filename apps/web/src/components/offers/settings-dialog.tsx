'use client';

import { Button, Dialog, DialogContent, Field, Input, toast } from '@solarhr/ui';
import { Settings2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useOffersError } from './hooks';

const days = (text: string) => (/^\d{1,2}$/.test(text.trim()) ? Number(text.trim()) : null);

/** How long an offer stays open, and the longest any one offer may be given. */
export function OfferSettingsDialog() {
  const t = useTranslations('offers.settings');
  const errorText = useOffersError();
  const utils = trpc.useUtils();
  const [open, setOpen] = useState(false);
  const [validity, setValidity] = useState('');
  const [maximum, setMaximum] = useState('');
  const settings = trpc.offers.settings.get.useQuery(undefined, { enabled: open, retry: false });
  const update = trpc.offers.settings.update.useMutation({
    onSuccess: () => {
      toast({ title: t('saved'), tone: 'positive' });
      close();
      void utils.offers.invalidate();
    },
    onError: (e) => toast({ title: errorText(e), tone: 'negative' }),
  });
  // Typed values win; until then the stored ones show.
  const validityText = validity || String(settings.data?.validityDays ?? '');
  const maximumText = maximum || String(settings.data?.maxValidityDays ?? '');
  const usual = days(validityText);
  const longest = maximumText.trim() ? days(maximumText) : null;
  // Reminders that would come before the offer is even out are dropped: say which first.
  const dropped =
    usual === null ? [] : (settings.data?.reminderDays ?? []).filter((d) => d >= usual);
  const close = () => {
    setOpen(false);
    setValidity('');
    setMaximum('');
  };
  const valid =
    usual !== null &&
    usual >= 1 &&
    usual <= 90 &&
    (maximumText.trim() === '' || (longest !== null && longest >= usual && longest <= 90));

  return (
    <>
      <Button leading={<Settings2 />} onClick={() => setOpen(true)} data-testid="offer-settings">
        {t('open')}
      </Button>
      <Dialog open={open} onOpenChange={(next) => (next ? setOpen(true) : close())}>
        <DialogContent
          title={t('title')}
          description={t('description')}
          size="sm"
          footer={
            <>
              <Button onClick={close}>{t('cancel')}</Button>
              <Button
                variant="primary"
                disabled={!valid || !settings.isSuccess}
                loading={update.isPending}
                onClick={() =>
                  update.mutate({
                    validityDays: usual!,
                    maxValidityDays: longest,
                    // No settings yet: there are no reminders to keep.
                    reminderDays: (settings.data?.reminderDays ?? []).filter((d) => d < usual!),
                  })
                }
                data-testid="save-settings"
              >
                {t('save')}
              </Button>
            </>
          }
        >
          <div className="flex flex-col gap-3">
            {settings.isError && <LoadError query={settings} />}
            {dropped.length > 0 && (
              <p className="text-callout text-text-2" role="status">
                {t('dropped', { days: dropped.join(', ') })}
              </p>
            )}
            <Field label={t('validityDays')} hint={t('validityHint')} required>
              <Input
                inputMode="numeric"
                value={validityText}
                onChange={(e) => setValidity(e.target.value)}
                maxLength={2}
              />
            </Field>
            <Field label={t('maxValidityDays')} hint={t('maxHint')}>
              <Input
                inputMode="numeric"
                value={maximumText}
                onChange={(e) => setMaximum(e.target.value)}
                maxLength={2}
              />
            </Field>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
