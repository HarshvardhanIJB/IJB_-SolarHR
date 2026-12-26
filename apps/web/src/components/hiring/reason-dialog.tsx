'use client';

import { useTranslations } from 'next-intl';
import { ReasonDialog as SharedReasonDialog } from '../org/reason-dialog';

/** Asks for the reason behind an action that ends something (cancel, close). */
export function ReasonDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  confirmLabel: string;
  destructive?: boolean;
  pending?: boolean;
  onConfirm: (reason: string) => void;
}) {
  const t = useTranslations('hiring.common');
  return (
    <SharedReasonDialog {...props} label={t('reason')} cancelLabel={t('cancel')} maxLength={300} />
  );
}
