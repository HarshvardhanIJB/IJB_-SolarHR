'use client';

import type { RatingStep } from '@solarhr/module-performance/client';
import { Banner, Field, Select, toast } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { trpc } from '../../../trpc/client';
import { useErrorText } from '../hooks';
import type { CalibrationRow } from './model';
import { ReasonDialog } from './parts';

/**
 * Changes one rating in calibration. It says plainly that the change is recorded with the
 * person's name and the reason, and that the person sees only the final rating after release.
 */
export function AdjustDialog({
  row,
  scale,
  open,
  onOpenChange,
  onDone,
}: {
  row: CalibrationRow | null;
  scale: RatingStep[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDone: () => void;
}) {
  const t = useTranslations('performanceCycles.calibration');
  const errorText = useErrorText();
  const [rating, setRating] = useState('');
  const [failure, setFailure] = useState<string | null>(null);
  const adjust = trpc.performance.calibration.adjust.useMutation();
  useEffect(() => {
    if (!open) {
      setRating('');
      setFailure(null);
    }
  }, [open]);

  return (
    <ReasonDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('adjustTitle', { name: row?.name ?? '' })}
      confirmLabel={t('adjustConfirm')}
      pending={adjust.isPending}
      error={failure}
      canConfirm={rating !== '' && Number(rating) !== row?.rating}
      testId="adjust-dialog"
      onConfirm={(reason) => {
        if (!row) return;
        setFailure(null);
        adjust.mutate(
          { reviewId: row.reviewId, rating: Number(rating), reason },
          {
            onSuccess: () => {
              toast({ title: t('adjusted'), tone: 'positive' });
              onOpenChange(false);
              onDone();
            },
            onError: (error) => setFailure(errorText(error)),
          },
        );
      }}
    >
      <Banner tone="warning" title={t('adjustWarning')} />
      <Field
        label={t('adjustRating')}
        hint={row?.ratingLabel ? t('adjustCurrent', { label: row.ratingLabel }) : ''}
        required
      >
        <Select
          placeholder={t('adjustPlaceholder')}
          options={scale.map((step) => ({
            value: String(step.value),
            label: `${step.value} · ${step.label}`,
          }))}
          value={rating}
          onValueChange={setRating}
        />
      </Field>
    </ReasonDialog>
  );
}
