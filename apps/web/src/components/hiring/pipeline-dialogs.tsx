'use client';

import {
  Banner,
  Button,
  Combobox,
  Dialog,
  DialogContent,
  Field,
  Select,
  Textarea,
  toast,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { trpc } from '../../trpc/client';
import { usePipelineErrorText, type RouterOutputs } from './pipeline-hooks';

/** Asks for the reason (from the HR-edited list) and an optional note before rejecting. */
export function RejectDialog({
  open,
  onOpenChange,
  count,
  pending,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  count: number;
  pending?: boolean;
  onConfirm: (reasonId: string, note: string) => void;
}) {
  const t = useTranslations('pipeline.reject');
  const tc = useTranslations('pipeline.common');
  const reasons = trpc.pipeline.settings.reasons.list.useQuery(undefined, {
    enabled: open,
    retry: false,
  });
  const [reasonId, setReasonId] = useState('');
  const [note, setNote] = useState('');
  useEffect(() => {
    if (!open) {
      setReasonId('');
      setNote('');
    }
  }, [open]);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={t('title', { count })}
        description={t('body')}
        size="sm"
        footer={
          <>
            <Button onClick={() => onOpenChange(false)}>{tc('cancel')}</Button>
            <Button
              variant="destructive"
              loading={pending ?? false}
              disabled={!reasonId}
              onClick={() => onConfirm(reasonId, note.trim())}
            >
              {t('confirm', { count })}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Field label={t('reason')} required>
            <Select
              aria-label={t('reason')}
              value={reasonId}
              onValueChange={setReasonId}
              placeholder={t('reasonPlaceholder')}
              options={(reasons.data ?? []).map((r) => ({ value: r.id, label: r.name }))}
            />
          </Field>
          <Field label={t('note')} optionalLabel={tc('optional')} hint={t('noteHint')}>
            <Textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={3}
              maxLength={500}
            />
          </Field>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Picks one option (a stage, or a stage kind) for a bulk move. */
export function ChoiceDialog({
  open,
  onOpenChange,
  title,
  description,
  label,
  confirmLabel,
  options,
  pending,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  label: string;
  confirmLabel: string;
  options: { value: string; label: string }[];
  pending?: boolean;
  onConfirm: (value: string) => void;
}) {
  const tc = useTranslations('pipeline.common');
  const [value, setValue] = useState('');
  useEffect(() => {
    if (!open) setValue('');
  }, [open]);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={title}
        {...(description ? { description } : {})}
        size="sm"
        footer={
          <>
            <Button onClick={() => onOpenChange(false)}>{tc('cancel')}</Button>
            <Button
              variant="primary"
              loading={pending ?? false}
              disabled={!value}
              onClick={() => onConfirm(value)}
            >
              {confirmLabel}
            </Button>
          </>
        }
      >
        <Field label={label} required>
          <Select aria-label={label} value={value} onValueChange={setValue} options={options} />
        </Field>
      </DialogContent>
    </Dialog>
  );
}

/** Adds tags from the organisation's list to the candidates behind the selected applications. */
export function TagDialog({
  open,
  onOpenChange,
  pending,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pending?: boolean;
  onConfirm: (tagIds: string[]) => void;
}) {
  const t = useTranslations('pipeline.tags');
  const tc = useTranslations('pipeline.common');
  const tags = trpc.pipeline.settings.tags.list.useQuery(undefined, {
    enabled: open,
    retry: false,
  });
  const [ids, setIds] = useState<string[]>([]);
  useEffect(() => {
    if (!open) setIds([]);
  }, [open]);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={t('addTitle')}
        description={t('addBody')}
        size="sm"
        footer={
          <>
            <Button onClick={() => onOpenChange(false)}>{tc('cancel')}</Button>
            <Button
              variant="primary"
              loading={pending ?? false}
              disabled={ids.length === 0}
              onClick={() => onConfirm(ids)}
            >
              {t('add')}
            </Button>
          </>
        }
      >
        <Field label={t('label')}>
          <Combobox
            multiple
            value={ids}
            onValueChange={setIds}
            aria-label={t('label')}
            placeholder={t('placeholder')}
            options={(tags.data ?? []).map((x) => ({ value: x.id, label: x.name }))}
          />
        </Field>
      </DialogContent>
    </Dialog>
  );
}

type Preview = RouterOutputs['pipeline']['messages']['preview'];

/**
 * Message from a template, with a preview before sending. For one application (or one candidate)
 * it shows the rendered text; for many it previews the first and sends one message each.
 */
export function MessageDialog({
  open,
  onOpenChange,
  applicationIds,
  candidateId,
  openingId,
  purpose,
  onSent,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  applicationIds?: string[];
  candidateId?: string;
  openingId?: string;
  purpose?: string;
  onSent?: () => void;
}) {
  const t = useTranslations('pipeline.message');
  const tc = useTranslations('pipeline.common');
  const errorText = usePipelineErrorText();
  const templates = trpc.pipeline.settings.messageTemplates.list.useQuery(
    purpose ? { purpose } : undefined,
    { enabled: open, retry: false },
  );
  const [templateId, setTemplateId] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const many = (applicationIds?.length ?? 0) > 1;
  const first = applicationIds?.[0];
  const target = first ? { applicationId: first } : candidateId ? { candidateId } : null;

  const previewMutation = trpc.pipeline.messages.preview.useMutation({
    onSuccess: (data) => {
      setPreview(data);
      setPreviewError(null);
    },
    onError: (error) => {
      setPreview(null);
      setPreviewError(errorText(error));
    },
  });
  const send = trpc.pipeline.messages.send.useMutation();
  const sendBulk = trpc.pipeline.bulk.message.useMutation();
  const utils = trpc.useUtils();

  useEffect(() => {
    if (!open) {
      setTemplateId('');
      setPreview(null);
      setPreviewError(null);
    }
  }, [open]);
  useEffect(() => {
    if (open && templateId && target) {
      previewMutation.mutate({ ...target, templateId, ...(openingId ? { openingId } : {}) });
    }
    // The mutation object changes on every render; the chosen template and target are the inputs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, templateId, first, candidateId, openingId]);

  const done = () => {
    void utils.pipeline.invalidate();
    onOpenChange(false);
    onSent?.();
  };
  const submit = async () => {
    try {
      if (many && applicationIds) {
        const results = await sendBulk.mutateAsync({ applicationIds, templateId });
        const ok = results.filter((r) => r.ok).length;
        toast({
          title: t('sentMany', { ok, total: results.length }),
          tone: ok === results.length ? 'positive' : 'warning',
        });
      } else if (target) {
        await send.mutateAsync({ ...target, templateId, ...(openingId ? { openingId } : {}) });
        toast({ title: t('sent'), tone: 'positive' });
      }
      done();
    } catch (error) {
      toast({ title: errorText(error), tone: 'negative' });
    }
  };
  const blocked =
    !preview ||
    preview.warnings.noAddress ||
    preview.warnings.consentWithdrawn ||
    preview.warnings.tooLong ||
    preview.warnings.missingFields.length > 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={many ? t('titleMany', { count: applicationIds?.length ?? 0 }) : t('title')}
        description={t('body')}
        size="md"
        footer={
          <>
            <Button onClick={() => onOpenChange(false)}>{tc('cancel')}</Button>
            <Button
              variant="primary"
              loading={send.isPending || sendBulk.isPending}
              disabled={blocked && !(many && preview && !preview.warnings.consentWithdrawn)}
              onClick={() => void submit()}
            >
              {many ? t('sendMany', { count: applicationIds?.length ?? 0 }) : t('send')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Field label={t('template')} required>
            <Select
              aria-label={t('template')}
              value={templateId}
              onValueChange={setTemplateId}
              placeholder={t('templatePlaceholder')}
              options={(templates.data ?? []).map((x) => ({
                value: x.id,
                label: x.name,
                meta: t(`channel.${x.channel}`),
              }))}
            />
          </Field>
          {previewError && <Banner tone="negative" title={previewError} />}
          {preview && (
            <section
              aria-label={t('preview')}
              className="flex flex-col gap-3 rounded-card bg-surface-2 p-4"
            >
              <p className="text-caption text-text-2">
                {t('previewTo', {
                  channel: t(`channel.${preview.channel}`),
                  to: preview.destinationMasked ?? '—',
                })}
                {many ? ` · ${t('previewFirst')}` : ''}
              </p>
              {preview.subject && <p className="text-headline">{preview.subject}</p>}
              <p className="whitespace-pre-wrap text-body" data-testid="message-preview">
                {preview.body}
              </p>
            </section>
          )}
          {preview?.warnings.noAddress && <Banner tone="warning" title={t('noAddress')} />}
          {preview?.warnings.consentWithdrawn && (
            <Banner tone="warning" title={t('consentWithdrawn')} />
          )}
          {preview?.warnings.tooLong && <Banner tone="warning" title={t('tooLong')} />}
          {(preview?.warnings.missingFields.length ?? 0) > 0 && (
            <Banner
              tone="warning"
              title={t('missingFields', { fields: preview!.warnings.missingFields.join(', ') })}
            />
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
