'use client';

import {
  Button,
  DatePicker,
  Field,
  Input,
  Select,
  Sheet,
  SheetContent,
  Textarea,
  toast,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { DocumentUpload, type DocumentTypeInfo, type DocumentUploadAdapter } from '../documents';
import { useOrgToday } from '../org-today';
import { useErrorText, useRefresh, type CertificationRecord } from './hooks';
import { ErrorBanner, Note } from './parts';

const CERTIFICATE_TYPE: DocumentTypeInfo = {
  key: 'learning_certificate',
  name: 'Skill or safety certificate',
  expires: false,
  sensitive: false,
  consentRequired: false,
  consentPurpose: null,
  consentTextVersion: null,
  consentGiven: true,
  allowedMediaTypes: ['application/pdf', 'image/jpeg', 'image/png'],
  maxSizeBytes: 8 * 1024 * 1024,
};

/** Attach (or replace) the certificate file of a record that still waits. */
export function CertificateUploadSheet({
  certificationId,
  onClose,
}: {
  certificationId: string | null;
  onClose: () => void;
}) {
  const t = useTranslations('learning.record');
  const errorText = useErrorText();
  const refresh = useRefresh();
  const request = trpc.learning.record.requestUpload.useMutation();
  const complete = trpc.learning.record.completeUpload.useMutation();
  const adapter: DocumentUploadAdapter = useMemo(
    () => ({
      request: async (input) => {
        const ticket = await request.mutateAsync({
          certificationId: certificationId!,
          fileName: input.fileName,
          mediaType: input.mediaType,
          sizeBytes: input.sizeBytes,
        });
        return { intentId: ticket.intentId, url: ticket.url, headers: ticket.headers };
      },
      complete: (intentId) => complete.mutateAsync({ certificationId: certificationId!, intentId }),
    }),
    [certificationId, request, complete],
  );
  return (
    <Sheet open={certificationId !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent title={t('attachTitle')}>
        <div data-testid="certificate-upload" className="flex flex-col gap-4">
          <Note>{t('attachHint')}</Note>
          {certificationId && (
            <DocumentUpload
              types={[CERTIFICATE_TYPE]}
              lockedTypeKey={CERTIFICATE_TYPE.key}
              adapter={adapter}
              camera
              errorText={errorText}
              onUploaded={() => {
                void refresh();
                toast({ tone: 'positive', title: t('attached') });
                onClose();
              }}
            />
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

export function CertificationSheet({
  personId,
  own,
  open,
  onOpenChange,
  onSaved,
}: {
  personId: string;
  /** The person's own record waits to be confirmed; one recorded for another does not. */
  own: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The new record, so its file can be attached next. */
  onSaved: (id: string) => void;
}) {
  const t = useTranslations('learning.record');
  const errorText = useErrorText();
  const refresh = useRefresh();
  const today = useOrgToday();
  const types = trpc.learning.catalogue.certificationTypes.useQuery(undefined, { enabled: open });
  const [typeId, setTypeId] = useState('');
  const [issuer, setIssuer] = useState('');
  const [number, setNumber] = useState('');
  const [issuedOn, setIssuedOn] = useState<string | null>(null);
  const [expiresOn, setExpiresOn] = useState<string | null>(null);
  const save = trpc.learning.record.proposeCertification.useMutation({
    onSuccess: (made) => {
      void refresh();
      toast({ tone: 'positive', title: own ? t('proposed') : t('recorded') });
      onOpenChange(false);
      onSaved(made.id);
    },
  });
  const { reset } = save;
  useEffect(() => {
    if (!open) return;
    setTypeId('');
    setIssuer('');
    setNumber('');
    setIssuedOn(null);
    setExpiresOn(null);
    reset();
  }, [open, reset]);
  const list = (types.data ?? []).filter((x) => x.active);
  const chosen = list.find((x) => x.id === typeId);
  const valid =
    typeId !== '' &&
    issuer.trim() !== '' &&
    issuedOn !== null &&
    (!chosen?.validityMonths || expiresOn !== null);
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        title={t('addCertificate')}
        footer={
          <>
            <Button onClick={() => onOpenChange(false)}>{t('cancel')}</Button>
            <Button
              variant="primary"
              type="submit"
              form="certification-form"
              loading={save.isPending}
              disabled={!valid}
              data-testid="certification-save"
            >
              {own ? t('send') : t('record')}
            </Button>
          </>
        }
      >
        <form
          id="certification-form"
          data-testid="certification-sheet"
          className="flex flex-col gap-5"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid)
              save.mutate({
                personId,
                certificationTypeId: typeId,
                issuer: issuer.trim(),
                certificateNumber: number.trim(),
                issuedOn: issuedOn!,
                expiresOn,
              });
          }}
        >
          <Field label={t('certificate')} required>
            <Select
              aria-label={t('certificate')}
              placeholder={t('choose')}
              value={typeId}
              onValueChange={(v) => {
                setTypeId(v);
                const next = list.find((x) => x.id === v);
                if (next?.defaultIssuer && !issuer) setIssuer(next.defaultIssuer);
              }}
              options={list.map((x) => ({ value: x.id, label: x.name }))}
            />
          </Field>
          <Field label={t('issuer')} required>
            <Input
              value={issuer}
              maxLength={200}
              onChange={(e) => setIssuer(e.target.value)}
              data-testid="certification-issuer"
            />
          </Field>
          <Field label={t('number')}>
            <Input
              value={number}
              maxLength={100}
              onChange={(e) => setNumber(e.target.value)}
              data-testid="certification-number"
            />
          </Field>
          <Field label={t('issuedOn')} required>
            <DatePicker
              aria-label={t('issuedOn')}
              value={issuedOn}
              onValueChange={setIssuedOn}
              max={today}
              today={today}
            />
          </Field>
          <Field label={t('expiresOn')} required={!!chosen?.validityMonths}>
            <DatePicker
              aria-label={t('expiresOn')}
              value={expiresOn}
              onValueChange={setExpiresOn}
              {...(issuedOn ? { min: issuedOn } : {})}
              today={today}
            />
          </Field>
          <Note>{own ? t('confirmHint') : t('recordHint')}</Note>
          {save.isError && <ErrorBanner text={errorText(save.error)} testId="record-error" />}
        </form>
      </SheetContent>
    </Sheet>
  );
}

/** Puts a confirmed certificate right: same file, the details as the paper has them, and why. */
export function CorrectionSheet({
  record,
  onClose,
}: {
  record: CertificationRecord | null;
  onClose: () => void;
}) {
  const t = useTranslations('learning.record');
  const errorText = useErrorText();
  const refresh = useRefresh();
  const today = useOrgToday();
  const [issuer, setIssuer] = useState('');
  const [number, setNumber] = useState('');
  const [issuedOn, setIssuedOn] = useState<string | null>(null);
  const [expiresOn, setExpiresOn] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const save = trpc.learning.record.correct.useMutation({
    onSuccess: () => {
      void refresh();
      toast({ tone: 'positive', title: t('correctSaved') });
      onClose();
    },
  });
  const { reset } = save;
  useEffect(() => {
    if (!record) return;
    setIssuer(record.issuer);
    setNumber(record.certificateNumber);
    setIssuedOn(record.issuedOn);
    setExpiresOn(record.expiresOn);
    setReason('');
    reset();
  }, [record, reset]);
  const valid = issuer.trim() !== '' && issuedOn !== null && reason.trim() !== '';
  return (
    <Sheet open={record !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        title={t('correctTitle', { name: record?.name ?? '' })}
        footer={
          <>
            <Button onClick={onClose}>{t('cancel')}</Button>
            <Button
              variant="primary"
              type="submit"
              form="correction-form"
              loading={save.isPending}
              disabled={!valid}
              data-testid="correction-save"
            >
              {t('correctSave')}
            </Button>
          </>
        }
      >
        <form
          id="correction-form"
          data-testid="correction-sheet"
          className="flex flex-col gap-5"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid && record)
              save.mutate({
                id: record.id,
                issuer: issuer.trim(),
                certificateNumber: number.trim(),
                issuedOn: issuedOn!,
                expiresOn,
                reason: reason.trim(),
              });
          }}
        >
          <Note>{t('correctHint')}</Note>
          <Field label={t('issuer')} required>
            <Input
              autoComplete="off"
              spellCheck={false}
              value={issuer}
              maxLength={200}
              onChange={(e) => setIssuer(e.target.value)}
            />
          </Field>
          <Field label={t('number')}>
            <Input
              autoComplete="off"
              spellCheck={false}
              value={number}
              maxLength={100}
              onChange={(e) => setNumber(e.target.value)}
            />
          </Field>
          <Field label={t('issuedOn')} required>
            <DatePicker
              aria-label={t('issuedOn')}
              value={issuedOn}
              onValueChange={setIssuedOn}
              max={today}
              today={today}
            />
          </Field>
          <Field label={t('expiresOn')}>
            <DatePicker
              aria-label={t('expiresOn')}
              value={expiresOn}
              onValueChange={setExpiresOn}
              {...(issuedOn ? { min: issuedOn } : {})}
              today={today}
            />
          </Field>
          <Field label={t('correctReason')} required>
            <Textarea value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
          </Field>
          {save.isError && <ErrorBanner text={errorText(save.error)} testId="record-error" />}
        </form>
      </SheetContent>
    </Sheet>
  );
}

export function SkillSheet({
  personId,
  own,
  open,
  onOpenChange,
}: {
  personId: string;
  /** The person's own record waits to be confirmed; one recorded for another does not. */
  own: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations('learning.record');
  const errorText = useErrorText();
  const refresh = useRefresh();
  const skills = trpc.learning.catalogue.skills.useQuery(undefined, { enabled: open });
  const levels = trpc.learning.record.levels.useQuery(undefined, { enabled: open });
  const [skillId, setSkillId] = useState('');
  const [level, setLevel] = useState('');
  const [note, setNote] = useState('');
  const save = trpc.learning.record.proposeSkill.useMutation({
    onSuccess: () => {
      void refresh();
      toast({ tone: 'positive', title: own ? t('proposed') : t('recorded') });
      onOpenChange(false);
    },
  });
  const { reset } = save;
  useEffect(() => {
    if (!open) return;
    setSkillId('');
    setLevel('');
    setNote('');
    reset();
  }, [open, reset]);
  const valid = skillId !== '' && level !== '';
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        title={t('addSkill')}
        footer={
          <>
            <Button onClick={() => onOpenChange(false)}>{t('cancel')}</Button>
            <Button
              variant="primary"
              type="submit"
              form="skill-form"
              loading={save.isPending}
              disabled={!valid}
              data-testid="skill-save"
            >
              {own ? t('send') : t('record')}
            </Button>
          </>
        }
      >
        <form
          id="skill-form"
          data-testid="skill-sheet"
          className="flex flex-col gap-5"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid) save.mutate({ personId, skillId, level: Number(level), note });
          }}
        >
          <Field label={t('skill')} required>
            <Select
              aria-label={t('skill')}
              placeholder={t('choose')}
              value={skillId}
              onValueChange={setSkillId}
              options={(skills.data ?? [])
                .filter((x) => x.active)
                .map((x) => ({ value: x.id, label: x.name }))}
            />
          </Field>
          <Field label={t('level')} required>
            <Select
              aria-label={t('level')}
              placeholder={t('choose')}
              value={level}
              onValueChange={setLevel}
              options={(levels.data ?? []).map((name, i) => ({
                value: String(i + 1),
                label: name,
              }))}
            />
          </Field>
          <Field label={t('note')}>
            <Textarea value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
          </Field>
          <Note>{own ? t('confirmHint') : t('recordHint')}</Note>
          {save.isError && <ErrorBanner text={errorText(save.error)} testId="record-error" />}
        </form>
      </SheetContent>
    </Sheet>
  );
}

/** Refusing needs a reason the person will read. */
export function RejectSheet({
  target,
  onClose,
}: {
  target: { kind: 'skill' | 'certification'; id: string } | null;
  onClose: () => void;
}) {
  const t = useTranslations('learning.record');
  const errorText = useErrorText();
  const refresh = useRefresh();
  const [note, setNote] = useState('');
  const decide = trpc.learning.record.decide.useMutation({
    onSuccess: () => {
      void refresh();
      toast({ tone: 'positive', title: t('refused') });
      onClose();
    },
  });
  const { reset } = decide;
  useEffect(() => {
    setNote('');
    reset();
  }, [target, reset]);
  return (
    <Sheet open={target !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        title={t('refuseTitle')}
        footer={
          <>
            <Button onClick={onClose}>{t('cancel')}</Button>
            <Button
              variant="primary"
              loading={decide.isPending}
              disabled={!note.trim()}
              onClick={() =>
                target && decide.mutate({ ...target, confirm: false, note, documentId: null })
              }
              data-testid="reject-save"
            >
              {t('refuse')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Field label={t('reason')} required>
            <Textarea value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
          </Field>
          {decide.isError && <ErrorBanner text={errorText(decide.error)} testId="record-error" />}
        </div>
      </SheetContent>
    </Sheet>
  );
}
