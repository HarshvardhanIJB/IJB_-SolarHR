'use client';

import { Button, toast } from '@solarhr/ui';
import { Eye } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { trpc } from '../../trpc/client';
import { useErrorText } from './hooks';

/** Opens a check-in photo through a short-lived link. A view of someone else's is logged. */
export function CheckInPhotoButton({ checkInId }: { checkInId: string }) {
  const t = useTranslations('attendance.checkIn');
  const errorText = useErrorText();
  const photo = trpc.attendance.places.photo.useMutation();
  return (
    <Button
      size="sm"
      variant="ghost"
      leading={<Eye />}
      loading={photo.isPending}
      onClick={async () => {
        try {
          const link = await photo.mutateAsync({ checkInId });
          window.open(link.url, '_blank', 'noopener,noreferrer');
        } catch (error) {
          toast({ tone: 'negative', title: errorText(error) });
        }
      }}
    >
      {t('viewPhoto')}
    </Button>
  );
}
