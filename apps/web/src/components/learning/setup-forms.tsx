'use client';

import { Button, Card, Field, Input, Sheet, SheetContent, Textarea, toast } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useEffect, type ReactNode } from 'react';
import { useErrorText, useRefresh } from './hooks';
import { ErrorBanner, Note } from './parts';

/** A set-up form in a sheet: what every one of them shares. */
export function FormSheet({
  open,
  onClose,
  title,
  onSubmit,
  valid,
  busy,
  error,
  children,
  testId,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  onSubmit: () => void;
  valid: boolean;
  busy: boolean;
  error: unknown;
  children: ReactNode;
  testId: string;
}) {
  const t = useTranslations('learning.setup');
  const errorText = useErrorText();
  return (
    <Sheet open={open} onOpenChange={(next) => !next && onClose()}>
      <SheetContent
        title={title}
        footer={
          <>
            <Button onClick={onClose}>{t('cancel')}</Button>
            <Button
              variant="primary"
              type="submit"
              form={testId}
              loading={busy}
              disabled={!valid}
              data-testid={`${testId}-save`}
            >
              {t('save')}
            </Button>
          </>
        }
      >
        <form
          id={testId}
          data-testid={testId}
          className="flex flex-col gap-5"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid) onSubmit();
          }}
        >
          {children}
          {error ? <ErrorBanner text={errorText(error)} testId="setup-error" /> : null}
        </form>
      </SheetContent>
    </Sheet>
  );
}

/** Refreshes everything, says "saved" and closes. */
export function useSaved(onClose: () => void) {
  const t = useTranslations('learning.setup');
  const refresh = useRefresh();
  return () => {
    void refresh();
    toast({ tone: 'positive', title: t('saved') });
    onClose();
  };
}

export function useResetOnOpen(open: boolean, reset: () => void, fill: () => void) {
  useEffect(() => {
    if (!open) return;
    reset();
    fill();
    // The form is filled once, when it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
}

export function TextField({
  label,
  value,
  onChange,
  required,
  multiline,
  numeric,
  maxLength = 200,
  testId,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  required?: boolean;
  multiline?: boolean;
  numeric?: boolean;
  maxLength?: number;
  testId?: string;
}) {
  return (
    <Field label={label} {...(required ? { required } : {})}>
      {multiline ? (
        <Textarea
          value={value}
          maxLength={maxLength}
          onChange={(e) => onChange(e.target.value)}
          data-testid={testId}
        />
      ) : (
        <Input
          value={value}
          maxLength={maxLength}
          {...(numeric ? { inputMode: 'numeric' as const } : {})}
          onChange={(e) => onChange(e.target.value)}
          data-testid={testId}
        />
      )}
    </Field>
  );
}

/** A catalogue row: its name, a line about it and what can be done with it. */
export function CatalogueRow({
  name,
  detail,
  badges,
  actions,
  testId,
}: {
  name: string;
  detail?: string;
  badges?: ReactNode;
  actions?: ReactNode;
  testId: string;
}) {
  return (
    <li data-testid={testId} data-name={name}>
      <Card className="flex flex-wrap items-center justify-between gap-3">
        <span className="flex min-w-0 flex-col">
          <span className="break-words text-body font-medium text-text">{name}</span>
          {detail && <Note>{detail}</Note>}
        </span>
        <span className="flex flex-wrap items-center gap-2">
          {badges}
          {actions}
        </span>
      </Card>
    </li>
  );
}
