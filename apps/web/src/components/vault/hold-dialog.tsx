'use client';

import { Button, Dialog, DialogContent, Field, Select, Textarea, toast } from '@solarhr/ui';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { useNs, useReturnFocus } from '../records/shared';
import { useVaultFail } from './shared';

export interface HoldChoice {
  value: string;
  label: string;
  targetKind: 'person' | 'document' | 'onboarding_case' | 'exit_case';
  targetId: string;
}

/** Places a hold on one of the things offered (a person, one of their cases, or a document). */
export function HoldDialog({
  choices,
  open,
  onClose,
}: {
  choices: HoldChoice[];
  open: boolean;
  onClose: () => void;
}) {
  const t = useNs('vault.hold');
  useReturnFocus(open);
  const fail = useVaultFail();
  const utils = trpc.useUtils();
  const [picked, setPicked] = useState('');
  const [reason, setReason] = useState('');
  const choice = choices.find((one) => one.value === picked) ?? choices[0];
  const place = trpc.vault.holds.place.useMutation({
    onSuccess: () => {
      toast({ title: t('placed'), tone: 'positive' });
      setReason('');
      void utils.vault.holds.invalidate();
      void utils.vault.overview.invalidate();
      onClose();
    },
    onError: fail,
  });
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        title={t('title')}
        description={t('description')}
        footer={
          <Button
            variant="primary"
            loading={place.isPending}
            disabled={!choice || reason.trim().length < 5}
            onClick={() =>
              place.mutate({
                targetKind: choice!.targetKind,
                targetId: choice!.targetId,
                reason: reason.trim(),
              })
            }
            data-testid="hold-place"
          >
            {t('place')}
          </Button>
        }
      >
        <div className="flex flex-col gap-4">
          {choices.length > 1 ? (
            <Field label={t('on')}>
              <Select
                value={choice?.value ?? ''}
                onValueChange={setPicked}
                options={choices.map((one) => ({ value: one.value, label: one.label }))}
              />
            </Field>
          ) : (
            <p className="text-body">{choice?.label}</p>
          )}
          <Field label={t('reason')} hint={t('reasonHint')} required>
            <Textarea
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              maxLength={500}
              data-testid="hold-reason"
            />
          </Field>
        </div>
      </DialogContent>
    </Dialog>
  );
}
