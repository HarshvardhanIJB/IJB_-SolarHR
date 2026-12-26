'use client';

import {
  Banner,
  Checkbox,
  DatePicker,
  Field,
  FileUploader,
  Input,
  Select,
  UploadList,
  type UploadItem,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import type { DocumentTypeInfo, DocumentUploadAdapter } from './types';
import { acceptFor, checkFile, formatBytes, putToSignedUrl } from './upload';

export interface DocumentUploadProps {
  /** Types the person may upload. */
  types: DocumentTypeInfo[];
  adapter: DocumentUploadAdapter;
  /** Called after the server has accepted a file. */
  onUploaded?: (() => void) | undefined;
  /** Adds a version to this document instead of creating a new one. */
  documentId?: string | undefined;
  /** Fixes the type (a new version of an existing document). */
  lockedTypeKey?: string | undefined;
  /** Offer camera capture (a live preview on desktop, the native camera on phones). */
  camera?: boolean;
  /** Turns an API error into text; defaults to a generic message. */
  errorText?: (error: unknown) => string;
}

const stem = (name: string) => name.replace(/\.[^.]+$/, '');

/**
 * Upload control: type, title and expiry, a consent step when the type needs one, then the file.
 * The file goes to storage through a signed URL and is checked again by the server; type and size
 * errors are shown before anything is sent. Independent of people: a screen passes its own adapter.
 */
export function DocumentUpload({
  types,
  adapter,
  onUploaded,
  documentId,
  lockedTypeKey,
  camera = true,
  errorText,
}: DocumentUploadProps) {
  const t = useTranslations('documents');
  const [typeKey, setTypeKey] = useState<string>(lockedTypeKey ?? '');
  const [title, setTitle] = useState('');
  const [expiresOn, setExpiresOn] = useState<string | null>(null);
  const [consent, setConsent] = useState(false);
  const [items, setItems] = useState<UploadItem[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [showErrors, setShowErrors] = useState(false);
  const [busy, setBusy] = useState(false);
  const type = useMemo(() => types.find((row) => row.key === typeKey) ?? null, [types, typeKey]);

  const needsConsent = !!type && type.consentRequired && !type.consentGiven;
  const missing = {
    type: !type,
    expiry: !!type?.expires && !expiresOn,
    consent: needsConsent && !consent,
  };

  const setItem = (id: string, patch: Partial<UploadItem>) =>
    setItems((list) => list.map((item) => (item.id === id ? { ...item, ...patch } : item)));

  const upload = async (files: File[]) => {
    const file = files[0];
    setProblem(null);
    if (!file) return;
    if (!type || missing.expiry || missing.consent) {
      setShowErrors(true);
      return;
    }
    const wrong = checkFile(type, file);
    if (wrong) {
      setProblem(
        t(`errors.${wrong}`, {
          types: type.allowedMediaTypes.map((m) => m.split('/')[1]?.toUpperCase()).join(', '),
          max: formatBytes(type.maxSizeBytes),
        }),
      );
      return;
    }
    const id = `${Date.now()}-${file.name}`;
    setItems([
      { id, name: file.name, size: formatBytes(file.size), status: 'uploading', progress: 0 },
    ]);
    setBusy(true);
    try {
      if (needsConsent) {
        await adapter.recordConsent?.(
          type.key,
          t('consentText', { purpose: type.consentPurpose ?? type.name }),
        );
      }
      const ticket = await adapter.request({
        typeKey: type.key,
        documentId,
        title: (title || stem(file.name)).trim(),
        fileName: file.name,
        mediaType: file.type,
        sizeBytes: file.size,
        expiresOn: type.expires ? expiresOn : null,
      });
      await putToSignedUrl(ticket.url, ticket.headers, file, (fraction) =>
        setItem(id, { progress: fraction }),
      );
      setItem(id, { status: 'checking', progress: 1 });
      await adapter.complete(ticket.intentId);
      setItem(id, { status: 'done' });
      setTitle('');
      setConsent(false);
      onUploaded?.();
    } catch (error) {
      const message = errorText?.(error) ?? t('errors.generic');
      setItem(id, { status: 'error', message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      {!lockedTypeKey && (
        <Field
          label={t('type')}
          required
          error={showErrors && missing.type ? t('errors.typeRequired') : undefined}
        >
          <Select
            value={typeKey}
            onValueChange={(value) => {
              setTypeKey(value);
              setExpiresOn(null);
              setConsent(false);
            }}
            placeholder={t('chooseType')}
            options={types.map((row) => ({ value: row.key, label: row.name }))}
          />
        </Field>
      )}
      <Field label={t('title')} optionalLabel={t('optional')} hint={t('titleHint')}>
        <Input
          autoComplete="off"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          maxLength={200}
        />
      </Field>
      {type?.expires && (
        <Field
          label={t('expiresOn')}
          required
          error={showErrors && missing.expiry ? t('errors.expiryRequired') : undefined}
        >
          <DatePicker value={expiresOn} onValueChange={(value) => setExpiresOn(value ?? null)} />
        </Field>
      )}
      {needsConsent && type && (
        <div className="flex flex-col gap-2 rounded-card border border-border bg-surface-2 p-4">
          <p className="text-callout font-medium">{t('consentTitle')}</p>
          <p className="text-callout text-text-2">
            {t('consentText', { purpose: type.consentPurpose ?? type.name })}
          </p>
          <Checkbox
            checked={consent}
            onCheckedChange={(value) => setConsent(value === true)}
            label={t('consentAccept')}
          />
          {showErrors && missing.consent && (
            <p role="alert" className="text-callout text-negative-ink">
              {t('errors.consentRequired')}
            </p>
          )}
        </div>
      )}
      {type?.consentRequired && type.consentGiven && (
        <p className="text-callout text-text-2">{t('consentOnRecord')}</p>
      )}
      <FileUploader
        camera={camera}
        compact
        disabled={busy}
        {...(type ? { accept: acceptFor(type) } : {})}
        title={t('dropTitle')}
        hint={
          type
            ? t('dropHint', {
                types: type.allowedMediaTypes.map((m) => m.split('/')[1]?.toUpperCase()).join(', '),
                max: formatBytes(type.maxSizeBytes),
              })
            : t('dropHintNoType')
        }
        onFiles={(files) => void upload(files)}
      />
      {problem && <Banner tone="negative" title={problem} />}
      {items.length > 0 && <UploadList items={items} />}
    </div>
  );
}
