'use client';

import type { ReactNode } from 'react';
import { ReasonDialog as SharedReasonDialog } from '../org/reason-dialog';
import { useT } from './hooks';

/** Asks for a few words (a reason or a note) before an action that needs one. */
export function ReasonDialog({
  confirm,
  minLength,
  optional = false,
  loading,
  ...props
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  label: string;
  confirm: string;
  minLength?: number;
  optional?: boolean;
  loading?: boolean;
  destructive?: boolean;
  extra?: ReactNode;
  onConfirm: (text: string) => void;
}) {
  const t = useT('dialog');
  return (
    <SharedReasonDialog
      {...props}
      confirmLabel={confirm}
      cancelLabel={t('cancel')}
      min={minLength}
      pending={loading}
      optionalLabel={optional ? t('optional') : undefined}
    />
  );
}
