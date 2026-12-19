'use client';

import {
  Banner,
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  Field,
  Input,
  toast,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { trpc } from '../../../trpc/client';
import { useErrorText, type CycleView } from '../hooks';

/**
 * Release is one deliberate act with no undo. The dialog says whom it reaches and what follows,
 * and asks for the name of the cycle to be typed before the button works.
 */
export function ReleaseDialog({
  open,
  onOpenChange,
  cycle,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  cycle: CycleView;
  onDone: () => void;
}) {
  const t = useTranslations('performanceCycles.release');
  const common = useTranslations('performance.common');
  const errorText = useErrorText();
  const [typed, setTyped] = useState('');
  const [failure, setFailure] = useState<string | null>(null);
  const release = trpc.performance.cycles.release.useMutation();
  useEffect(() => {
    if (!open) {
      setTyped('');
      setFailure(null);
    }
  }, [open]);
  const people = cycle.progress?.people ?? 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={t('title', { name: cycle.name })}
        description={t('reaches', { count: people })}
        footer={
          <>
            <DialogClose asChild>
              <Button>{common('cancel')}</Button>
            </DialogClose>
            <Button
              variant="destructive"
              loading={release.isPending}
              disabled={typed.trim() !== cycle.name}
              data-testid="release-confirm"
              onClick={() => {
                setFailure(null);
                release.mutate(
                  { id: cycle.id },
                  {
                    onSuccess: (result) => {
                      toast({ title: t('done', { count: result.released }), tone: 'positive' });
                      onOpenChange(false);
                      onDone();
                    },
                    onError: (error) => setFailure(errorText(error)),
                  },
                );
              }}
            >
              {t('confirm')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4" data-testid="release-dialog">
          {failure && <Banner tone="negative" title={failure} />}
          <ul className="list-disc space-y-1 pl-5 text-body">
            <li>{t('noUndo')}</li>
            <li>{t('peopleSee')}</li>
            <li>{t('afterwards')}</li>
          </ul>
          <Field label={t('typeName', { name: cycle.name })}>
            <Input
              value={typed}
              autoComplete="off"
              onChange={(e) => setTyped(e.target.value)}
              data-testid="release-name"
            />
          </Field>
        </div>
      </DialogContent>
    </Dialog>
  );
}
