'use client';

import {
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  Field,
  MonthPicker,
  Select,
  Textarea,
  toast,
} from '@solarhr/ui';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { useNs, useReturnFocus } from '../records/shared';
import { useVaultFail } from './shared';

/** Asks for a bundle: one person's file, or one period's statutory records. A second user approves. */
export function ExportDialog({
  person,
  open,
  onClose,
}: {
  /** Set for one person's file; without it the dialog asks for a period. */
  person?: { id: string; name: string };
  open: boolean;
  onClose: () => void;
}) {
  const t = useNs('vault.export');
  useReturnFocus(open);
  const fail = useVaultFail();
  const utils = trpc.useUtils();
  const entities = trpc.vault.exports.entities.useQuery(undefined, {
    enabled: open && !person,
    retry: false,
  });
  const [entity, setEntity] = useState('');
  const [from, setFrom] = useState<string | null>(null);
  const [to, setTo] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [inFull, setInFull] = useState(false);
  const chosen = entity || entities.data?.[0]?.id || '';
  const ask = trpc.vault.exports.request.useMutation({
    onSuccess: () => {
      toast({ title: t('asked'), tone: 'positive' });
      setReason('');
      setInFull(false);
      void utils.vault.exports.list.invalidate();
      onClose();
    },
    onError: fail,
  });
  const ready = reason.trim().length >= 5 && (person ? true : !!chosen && !!from && !!to);
  const submit = () => {
    const common = { inFull, reason: reason.trim() };
    ask.mutate(
      person
        ? { kind: 'person', personId: person.id, ...common }
        : { kind: 'period', legalEntityId: chosen, fromMonth: from!, toMonth: to!, ...common },
    );
  };
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        title={person ? t('personTitle', { name: person.name }) : t('periodTitle')}
        description={t('description')}
        footer={
          <Button
            variant="primary"
            loading={ask.isPending}
            disabled={!ready}
            onClick={submit}
            data-testid="export-ask"
          >
            {t('ask')}
          </Button>
        }
      >
        <div className="flex flex-col gap-4">
          {!person && (
            <>
              <Field label={t('entity')} required>
                <Select
                  value={chosen}
                  onValueChange={setEntity}
                  options={(entities.data ?? []).map((one) => ({ value: one.id, label: one.name }))}
                />
              </Field>
              <div className="flex flex-col gap-4 sm:flex-row">
                <Field label={t('from')} required>
                  <MonthPicker value={from} onValueChange={setFrom} />
                </Field>
                <Field label={t('to')} required>
                  <MonthPicker value={to} onValueChange={setTo} />
                </Field>
              </div>
            </>
          )}
          <Field label={t('reason')} hint={t('reasonHint')} required>
            <Textarea
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              maxLength={200}
              data-testid="export-reason"
            />
          </Field>
          <Checkbox
            checked={inFull}
            onCheckedChange={(value) => setInFull(value === true)}
            label={t('inFull')}
            description={t('inFullHint')}
            data-testid="export-in-full"
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}
