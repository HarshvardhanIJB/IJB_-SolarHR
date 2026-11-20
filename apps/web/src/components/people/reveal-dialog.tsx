'use client';

import { Banner, Button, Dialog, DialogContent, Field, Textarea } from '@solarhr/ui';
import { Eye, EyeOff } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';

/** How long a revealed value stays on screen before it hides itself. */
const SHOW_SECONDS = 30;
const MIN_REASON = 5;

export interface RevealDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** What is being revealed, e.g. "PAN". */
  label: string;
  /** Who it belongs to (shown in the description). */
  subject: string;
  /** Asks the server for the value with the typed reason; the reveal is audited there. */
  reveal: (reason: string) => Promise<string>;
  /** Display grouping for the value (e.g. Aadhaar in fours). */
  format?: (value: string) => string;
  errorText: (error: unknown) => string;
}

/**
 * Reveal flow: a reason first (it is written to the audit log with the reveal), then the value,
 * shown for a short time and cleared when the dialog closes. The value lives only in this
 * component's state: it is never put in a URL, a cache or a toast.
 */
export function RevealDialog({
  open,
  onOpenChange,
  label,
  subject,
  reveal,
  format,
  errorText,
}: RevealDialogProps) {
  const t = useTranslations('people.reveal');
  const [reason, setReason] = useState('');
  const [value, setValue] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [touched, setTouched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [left, setLeft] = useState(SHOW_SECONDS);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  const clear = () => {
    setValue(null);
    setReason('');
    setTouched(false);
    setError(null);
    setLeft(SHOW_SECONDS);
    if (timer.current) clearInterval(timer.current);
  };

  useEffect(() => {
    if (!open) clear();
  }, [open]);
  useEffect(
    () => () => {
      if (timer.current) clearInterval(timer.current);
    },
    [],
  );

  const reasonError =
    reason.trim().length < MIN_REASON ? t('reasonShort', { min: MIN_REASON }) : undefined;

  const submit = async () => {
    setTouched(true);
    if (reasonError) return;
    setBusy(true);
    setError(null);
    try {
      setValue(await reveal(reason.trim()));
      setLeft(SHOW_SECONDS);
      timer.current = setInterval(() => {
        setLeft((seconds) => {
          if (seconds <= 1) {
            if (timer.current) clearInterval(timer.current);
            setValue(null);
            return 0;
          }
          return seconds - 1;
        });
      }, 1000);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="sm"
        title={t('title', { label })}
        description={t('description', { label, subject })}
        footer={
          value === null && left > 0 ? (
            <>
              <Button onClick={() => onOpenChange(false)}>{t('cancel')}</Button>
              <Button
                variant="primary"
                leading={<Eye />}
                loading={busy}
                onClick={() => void submit()}
              >
                {t('reveal')}
              </Button>
            </>
          ) : (
            <Button leading={<EyeOff />} onClick={() => onOpenChange(false)}>
              {t('hide')}
            </Button>
          )
        }
      >
        {value !== null ? (
          <div className="flex flex-col gap-3">
            <p
              aria-live="polite"
              data-testid="revealed-value"
              className="num select-all rounded-card border border-border bg-surface-2 px-4 py-3 text-title-2"
            >
              {format ? format(value) : value}
            </p>
            <p className="text-callout text-text-2">{t('hidesIn', { seconds: left })}</p>
          </div>
        ) : left === 0 ? (
          <p className="text-body text-text-2">{t('hidden')}</p>
        ) : (
          <form
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <Field
              label={t('reason')}
              required
              hint={t('reasonHint')}
              error={touched ? reasonError : undefined}
            >
              <Textarea
                rows={3}
                value={reason}
                maxLength={200}
                onChange={(event) => setReason(event.target.value)}
              />
            </Field>
            {error && <Banner tone="negative" title={error} />}
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
