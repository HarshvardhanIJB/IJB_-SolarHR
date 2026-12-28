'use client';

import { LOCATION_NOTICE_VERSION } from '@solarhr/module-attendance/client';
import { Banner, Button, Dialog, DialogContent } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { useErrorText } from './hooks';

/*
 * The notice a person reads before a position of theirs is first stored: what is stored, who sees
 * it and for how long, and what declining means for them. The wording is default wording (a
 * company's lawyer replaces it), shown and sent for the record as one text.
 */
export function LocationNoticeDialog({
  days,
  mode,
  onAccepted,
  onDecline,
  onDismiss,
}: {
  days: number;
  /** The policy's location check: `refuse` means declining stops an office or site punch. */
  mode: 'flag' | 'refuse';
  onAccepted: () => void;
  onDecline: () => void;
  onDismiss: () => void;
}) {
  const t = useTranslations('attendance.locationNotice');
  const utils = trpc.useUtils();
  const errorText = useErrorText();
  const accept = trpc.attendance.me.acceptNotice.useMutation();
  const [failure, setFailure] = useState<string | null>(null);
  const paragraphs = [
    t('stored'),
    t('never'),
    t('who'),
    t('howLong', { days }),
    t(mode === 'refuse' ? 'ifNotRefuse' : 'ifNotFlag'),
  ];
  return (
    <Dialog open onOpenChange={(open) => !open && onDismiss()}>
      <DialogContent
        title={t('title')}
        footer={
          <>
            <Button onClick={onDecline} data-testid="notice-decline">
              {t('decline')}
            </Button>
            <Button
              variant="primary"
              loading={accept.isPending}
              data-testid="notice-accept"
              onClick={async () => {
                setFailure(null);
                try {
                  // The version this screen's words are of, from the same build as the words.
                  await accept.mutateAsync({
                    text: paragraphs.join('\n'),
                    retentionDays: days,
                    version: LOCATION_NOTICE_VERSION,
                  });
                  await utils.attendance.me.status.invalidate();
                  onAccepted();
                } catch (error) {
                  setFailure(errorText(error));
                  await utils.attendance.me.status.invalidate();
                }
              }}
            >
              {t('accept')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3 text-callout text-text-2" data-testid="location-notice">
          {failure && <Banner tone="negative" title={failure} />}
          {paragraphs.map((text) => (
            <p key={text}>{text}</p>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
