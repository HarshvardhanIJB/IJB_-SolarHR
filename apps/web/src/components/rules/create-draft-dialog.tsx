'use client';

import {
  Button,
  DatePicker,
  Dialog,
  DialogContent,
  Field,
  SegmentedControl,
  Select,
  Textarea,
  toast,
} from '@solarhr/ui';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { STATE_CODES, useRulesError, type VersionSummary } from './hooks';

const SAME = '*';

/**
 * Starts a change: a copy of the selected version from a new date (or for another state), or a
 * correction that replaces it. The copy is a draft; nothing changes until someone approves it.
 */
export function CreateDraftDialog({
  open,
  onOpenChange,
  base,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  base: Pick<VersionSummary, 'id' | 'effectiveFrom' | 'scope' | 'status'>;
}) {
  const t = useTranslations('rules.create');
  const ts = useTranslations('rules.states');
  const errorText = useRulesError();
  const router = useRouter();
  const [mode, setMode] = useState<'new_effective' | 'correction'>('new_effective');
  const [from, setFrom] = useState<string | null>(null);
  const [state, setState] = useState(SAME);
  const [note, setNote] = useState('');
  const create = trpc.rules.versions.create.useMutation({
    onSuccess: (draft) => {
      toast({ title: t('created'), tone: 'positive' });
      router.push(`/staff/settings/rules/versions/${draft.id}/edit`);
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const canCorrect = base.status === 'approved';
  const needsDate = mode === 'new_effective';
  const submit = () => {
    create.mutate({
      mode,
      baseVersionId: base.id,
      ...(needsDate && from ? { effectiveFrom: from } : {}),
      ...(needsDate && state !== SAME
        ? {
            scope: {
              country: 'IN',
              ...(base.scope.entity ? { entity: base.scope.entity } : {}),
              state,
            },
          }
        : {}),
      ...(note.trim() ? { changeNote: note.trim() } : {}),
    });
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={t('title')}
        description={t('description')}
        size="md"
        footer={
          <>
            <Button onClick={() => onOpenChange(false)}>{t('cancel')}</Button>
            <Button
              variant="primary"
              loading={create.isPending}
              disabled={needsDate && !from}
              onClick={submit}
            >
              {t('start')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <SegmentedControl
            aria-label={t('mode')}
            value={mode}
            onValueChange={setMode}
            options={[
              { value: 'new_effective', label: t('modeNew') },
              ...(canCorrect ? [{ value: 'correction' as const, label: t('modeCorrect') }] : []),
            ]}
          />
          <p className="text-callout text-text-2">
            {mode === 'new_effective' ? t('modeNewBody') : t('modeCorrectBody')}
          </p>
          {needsDate && (
            <>
              <Field label={t('effectiveFrom')} required>
                <DatePicker value={from} onValueChange={setFrom} placeholder={t('pickDate')} />
              </Field>
              <Field label={t('state')} hint={t('stateHint')}>
                <Select
                  value={state}
                  onValueChange={setState}
                  options={[
                    { value: SAME, label: t('sameScope') },
                    ...STATE_CODES.map((code) => ({ value: code, label: `${ts(code)} (${code})` })),
                  ]}
                />
              </Field>
            </>
          )}
          <Field label={t('note')} optionalLabel={t('optional')}>
            <Textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
          </Field>
        </div>
      </DialogContent>
    </Dialog>
  );
}
