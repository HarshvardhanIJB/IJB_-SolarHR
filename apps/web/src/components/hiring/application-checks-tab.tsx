'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  CardHeader,
  Checkbox,
  DatePicker,
  Dialog,
  DialogContent,
  Field,
  Input,
  Select,
  Skeleton,
  Textarea,
  formatDate,
  toast,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { trpc } from '../../trpc/client';
import {
  useInterviewErrorText,
  useOrgToday,
  useRefusalText,
  type RouterOutputs,
} from './interviews-hooks';
import { loadErrorKind } from '../../lib/load-error-kind';
import { LoadError } from '../load-error';

type Reference = RouterOutputs['interviews']['checks']['references']['list']['items'][number];
type Check = RouterOutputs['interviews']['checks']['background']['list']['items'][number];

const KINDS = ['education', 'employment', 'identity', 'address', 'court_records'] as const;
const OUTCOMES = ['pending', 'positive', 'mixed', 'negative', 'unreachable'] as const;

/** Reads a file the person chose as base64 (the server checks the type and size again). */
function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.readAsDataURL(file);
  });
}

/**
 * Screening answers, assessments, references and background checks of one application. Contact
 * details of referees are masked like the candidate's; a background check starts only once the
 * candidate's consent is recorded.
 */
export function ApplicationChecksTab({ applicationId }: { applicationId: string }) {
  return (
    <div className="flex flex-col gap-6">
      <ScreeningCard applicationId={applicationId} />
      <AssessmentsCard applicationId={applicationId} />
      <ReferencesCard applicationId={applicationId} />
      <BackgroundCard applicationId={applicationId} />
    </div>
  );
}

// ── screening ────────────────────────────────────────────────────────────────────────────────────

function ScreeningCard({ applicationId }: { applicationId: string }) {
  const t = useTranslations('interviews.screening');
  const q = trpc.interviews.screening.forApplication.useQuery({ applicationId }, { retry: false });
  if (q.isLoading) return <Skeleton className="h-24" rounded="card" />;
  // A person who may not see these answers gets no card; any other failure says so, with a retry.
  if (q.isLoadingError && loadErrorKind(q.error) !== 'noAccess') {
    return (
      <Card data-testid="screening-answers">
        <CardHeader title={t('answersTitle')} subtitle={t('answersSubtitle')} />
        <LoadError query={q} />
      </Card>
    );
  }
  if (!q.data) return null;
  return (
    <Card data-testid="screening-answers">
      <CardHeader title={t('answersTitle')} subtitle={t('answersSubtitle')} />
      {q.isError && (
        <div className="mb-4">
          <LoadError query={q} />
        </div>
      )}
      {q.data.knockedOut && (
        <Banner tone="warning" title={t('doesNotMeetTitle')} className="mb-4">
          <ul className="mt-1 list-disc pl-5">
            {q.data.failures.map((f) => (
              <li key={f.question}>
                {t('doesNotMeet', { question: f.question, answer: f.answer })}
              </li>
            ))}
          </ul>
          <p className="mt-2">{t('flagOnly')}</p>
        </Banner>
      )}
      <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
        {q.data.answers.map((a) => (
          <div key={a.key} className="min-w-0">
            <dt className="text-callout text-text-2">{a.question}</dt>
            <dd className="text-body">{a.answer}</dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}

// ── assessments ──────────────────────────────────────────────────────────────────────────────────

function AssessmentsCard({ applicationId }: { applicationId: string }) {
  const t = useTranslations('interviews.assessment');
  const tc = useTranslations('interviews.common');
  const errorText = useInterviewErrorText();
  const utils = trpc.useUtils();
  const q = trpc.interviews.assessments.list.useQuery({ applicationId }, { retry: false });
  const [sending, setSending] = useState(false);
  const [recording, setRecording] = useState<string | null>(null);
  const cancel = trpc.interviews.assessments.cancel.useMutation({
    onSuccess: () => void utils.interviews.assessments.invalidate(),
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const fileUrl = trpc.interviews.assessments.fileUrl.useMutation({
    onSuccess: (link) => window.open(link.url, '_blank', 'noopener'),
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  // No card for a person who may not see it; any other first-load failure says so, with a retry.
  // A refresh that fails keeps the card, with the error above the list.
  if (q.isLoadingError) {
    return loadErrorKind(q.error) === 'noAccess' ? null : (
      <Card data-testid="assessments">
        <CardHeader title={t('title')} subtitle={t('subtitle')} />
        <LoadError query={q} />
      </Card>
    );
  }
  return (
    <Card data-testid="assessments">
      <CardHeader
        title={t('title')}
        subtitle={t('subtitle')}
        action={
          q.data?.can.manage ? (
            <Button onClick={() => setSending(true)}>{t('send')}</Button>
          ) : undefined
        }
      />
      {q.isError && (
        <div className="mb-4">
          <LoadError query={q} />
        </div>
      )}
      {q.isLoading ? (
        <Skeleton className="h-16" />
      ) : (q.data?.items.length ?? 0) === 0 ? (
        <p className="text-callout text-text-2">{t('none')}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border">
          {q.data!.items.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{a.title}</span>
                <span className="block text-callout text-text-2">
                  {t('deadline', { date: formatDate(a.deadline) })}
                  {a.status === 'completed' && a.score !== null
                    ? ` · ${t('score', { score: a.score, max: a.maxScore ?? '–' })}`
                    : ''}
                </span>
                {a.notes && <span className="block text-callout">{a.notes}</span>}
              </span>
              <Badge
                tone={
                  a.status === 'completed'
                    ? 'positive'
                    : a.status === 'cancelled'
                      ? 'neutral'
                      : a.overdue
                        ? 'warning'
                        : 'accent'
                }
              >
                {a.overdue ? t('overdue') : t(`status.${a.status}`)}
              </Badge>
              {a.hasFile && (
                <Button size="sm" variant="ghost" onClick={() => fileUrl.mutate({ id: a.id })}>
                  {t('openFile')}
                </Button>
              )}
              {q.data!.can.manage && a.status === 'sent' && (
                <>
                  <Button size="sm" onClick={() => setRecording(a.id)}>
                    {t('record')}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => cancel.mutate({ id: a.id })}>
                    {tc('cancel')}
                  </Button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      <SendAssessmentDialog
        applicationId={applicationId}
        open={sending}
        onOpenChange={setSending}
      />
      <ResultDialog id={recording} onClose={() => setRecording(null)} />
    </Card>
  );
}

function SendAssessmentDialog({
  applicationId,
  open,
  onOpenChange,
}: {
  applicationId: string;
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const t = useTranslations('interviews.assessment');
  const tc = useTranslations('interviews.common');
  const errorText = useInterviewErrorText();
  const refusalText = useRefusalText();
  const utils = trpc.useUtils();
  const today = useOrgToday();
  const [title, setTitle] = useState('');
  const [link, setLink] = useState('');
  const [date, setDate] = useState('');
  const [time, setTime] = useState('18:00');
  useEffect(() => {
    if (!open) {
      setTitle('');
      setLink('');
      setDate('');
      setTime('18:00');
    }
  }, [open]);
  const send = trpc.interviews.assessments.send.useMutation({
    onSuccess: (r) => {
      const why = r.candidateNotice === 'refused' ? refusalText(r.candidateReason) : null;
      toast({
        title: t('sent'),
        description:
          r.candidateNotice === 'sent'
            ? t('candidateNotified')
            : why
              ? t('notNotifiedWhy', { reason: why })
              : t('notNotified'),
        tone: r.candidateNotice === 'sent' ? 'positive' : 'warning',
      });
      void utils.interviews.assessments.invalidate();
      void utils.pipeline.invalidate();
      onOpenChange(false);
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={t('sendTitle')}
        description={t('sendBody')}
        size="sm"
        footer={
          <>
            <Button onClick={() => onOpenChange(false)}>{tc('cancel')}</Button>
            <Button
              variant="primary"
              loading={send.isPending}
              disabled={title.trim().length < 3 || !/^https?:\/\//i.test(link.trim()) || !date}
              onClick={() =>
                send.mutate({
                  applicationId,
                  title: title.trim(),
                  link: link.trim(),
                  deadlineDate: date,
                  deadlineTime: time,
                })
              }
            >
              {t('sendConfirm')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Field label={t('name')} required>
            <Input value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} />
          </Field>
          <Field label={t('link')} required hint={t('linkHint')}>
            <Input
              type="url"
              inputMode="url"
              placeholder={tc('urlPlaceholder')}
              value={link}
              maxLength={500}
              onChange={(e) => setLink(e.target.value)}
            />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label={t('deadlineDate')} required>
              <DatePicker
                min={today}
                value={date || null}
                onValueChange={(d) => setDate(d ?? '')}
                today={today}
              />
            </Field>
            <Field label={t('deadlineTime')} required>
              <Input type="time" value={time} onChange={(e) => setTime(e.target.value)} />
            </Field>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function ResultDialog({ id, onClose }: { id: string | null; onClose: () => void }) {
  const t = useTranslations('interviews.assessment');
  const tc = useTranslations('interviews.common');
  const errorText = useInterviewErrorText();
  const utils = trpc.useUtils();
  const [score, setScore] = useState('');
  const [max, setMax] = useState('');
  const [notes, setNotes] = useState('');
  const [file, setFile] = useState<File | null>(null);
  useEffect(() => {
    if (!id) {
      setScore('');
      setMax('');
      setNotes('');
      setFile(null);
    }
  }, [id]);
  const record = trpc.interviews.assessments.recordResult.useMutation({
    onSuccess: () => {
      toast({ title: t('recorded'), tone: 'positive' });
      void utils.interviews.assessments.invalidate();
      onClose();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  return (
    <Dialog open={id !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={t('recordTitle')}
        description={t('recordBody')}
        size="sm"
        footer={
          <>
            <Button onClick={onClose}>{tc('cancel')}</Button>
            <Button
              variant="primary"
              loading={record.isPending}
              disabled={score.trim() === '' || Number.isNaN(Number(score))}
              onClick={async () => {
                if (!id) return;
                const base64 = file ? await readBase64(file) : null;
                record.mutate({
                  id,
                  score: Number(score),
                  ...(max.trim() !== '' ? { maxScore: Number(max) } : {}),
                  ...(notes.trim() ? { notes: notes.trim() } : {}),
                  ...(file && base64
                    ? {
                        file: {
                          fileName: file.name,
                          mediaType: file.type as 'application/pdf',
                          base64,
                        },
                      }
                    : {}),
                });
              }}
            >
              {t('recordConfirm')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <div className="grid grid-cols-2 gap-3">
            <Field label={t('scoreLabel')} required>
              <Input inputMode="decimal" value={score} onChange={(e) => setScore(e.target.value)} />
            </Field>
            <Field label={t('maxLabel')} optionalLabel={tc('optional')}>
              <Input inputMode="decimal" value={max} onChange={(e) => setMax(e.target.value)} />
            </Field>
          </div>
          <Field label={t('notesLabel')} optionalLabel={tc('optional')}>
            <Textarea
              rows={3}
              maxLength={2000}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </Field>
          <Field label={t('fileLabel')} optionalLabel={tc('optional')} hint={t('fileHint')}>
            <Input
              type="file"
              accept="application/pdf,image/png,image/jpeg,.docx"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
          </Field>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ── references ───────────────────────────────────────────────────────────────────────────────────

function ReferencesCard({ applicationId }: { applicationId: string }) {
  const t = useTranslations('interviews.references');
  const errorText = useInterviewErrorText();
  const utils = trpc.useUtils();
  const q = trpc.interviews.checks.references.list.useQuery({ applicationId }, { retry: false });
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Reference | null>(null);
  const remove = trpc.interviews.checks.references.remove.useMutation({
    onSuccess: () => void utils.interviews.checks.references.invalidate(),
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  if (q.isLoadingError) {
    return loadErrorKind(q.error) === 'noAccess' ? null : (
      <Card data-testid="references">
        <CardHeader title={t('title')} />
        <LoadError query={q} />
      </Card>
    );
  }
  const data = q.data;
  return (
    <Card data-testid="references">
      <CardHeader
        title={t('title')}
        subtitle={
          data ? t('counted', { obtained: data.obtained, required: data.required }) : undefined
        }
        action={
          data?.can.manage ? <Button onClick={() => setAdding(true)}>{t('add')}</Button> : undefined
        }
      />
      {q.isError && (
        <div className="mb-4">
          <LoadError query={q} />
        </div>
      )}
      {data && data.required > data.obtained && (
        <Banner tone="info" title={t('neededTitle')} className="mb-4">
          {t('neededBody', { required: data.required, obtained: data.obtained })}
        </Banner>
      )}
      {q.isLoading ? (
        <Skeleton className="h-16" />
      ) : (data?.items.length ?? 0) === 0 ? (
        <p className="text-callout text-text-2">{t('none')}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border">
          {data!.items.map((r) => (
            <li
              key={r.id}
              className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3"
              data-testid="reference-row"
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{r.name}</span>
                <span className="block truncate text-callout text-text-2">
                  {[r.relationship, r.organisation].filter(Boolean).join(' · ')}
                </span>
                <span
                  className="block text-callout text-text-2 num"
                  data-testid="reference-contact"
                >
                  {[r.phone, r.email].filter(Boolean).join(' · ')}
                </span>
                {r.notes && <span className="block text-callout">{r.notes}</span>}
              </span>
              <Badge
                tone={
                  r.outcome === 'positive'
                    ? 'positive'
                    : r.outcome === 'negative'
                      ? 'negative'
                      : r.outcome === 'pending'
                        ? 'neutral'
                        : 'warning'
                }
              >
                {t(`outcome.${r.outcome}`)}
              </Badge>
              {data!.can.manage && (
                <>
                  <Button size="sm" onClick={() => setEditing(r)}>
                    {t('recordOutcome')}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => remove.mutate({ id: r.id })}>
                    {t('remove')}
                  </Button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      <AddReferenceDialog applicationId={applicationId} open={adding} onOpenChange={setAdding} />
      <OutcomeDialog reference={editing} onClose={() => setEditing(null)} />
    </Card>
  );
}

function AddReferenceDialog({
  applicationId,
  open,
  onOpenChange,
}: {
  applicationId: string;
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const t = useTranslations('interviews.references');
  const tc = useTranslations('interviews.common');
  const errorText = useInterviewErrorText();
  const utils = trpc.useUtils();
  const [v, setV] = useState({
    name: '',
    organisation: '',
    relationship: '',
    phone: '',
    email: '',
  });
  useEffect(() => {
    if (!open) setV({ name: '', organisation: '', relationship: '', phone: '', email: '' });
  }, [open]);
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) =>
    setV((x) => ({ ...x, [k]: e.target.value }));
  const add = trpc.interviews.checks.references.add.useMutation({
    onSuccess: () => {
      toast({ title: t('added'), tone: 'positive' });
      void utils.interviews.checks.references.invalidate();
      onOpenChange(false);
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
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
              loading={add.isPending}
              disabled={
                v.name.trim().length < 2 ||
                v.relationship.trim().length < 2 ||
                (!v.phone.trim() && !v.email.trim())
              }
              onClick={() =>
                add.mutate({
                  applicationId,
                  name: v.name.trim(),
                  relationship: v.relationship.trim(),
                  ...(v.organisation.trim() ? { organisation: v.organisation.trim() } : {}),
                  ...(v.phone.trim() ? { phone: v.phone.trim() } : {}),
                  ...(v.email.trim() ? { email: v.email.trim() } : {}),
                })
              }
            >
              {t('addConfirm')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Field label={t('name')} required>
            <Input value={v.name} maxLength={120} onChange={set('name')} />
          </Field>
          <Field label={t('relationship')} required>
            <Input
              value={v.relationship}
              maxLength={120}
              placeholder={t('relationshipPlaceholder')}
              onChange={set('relationship')}
            />
          </Field>
          <Field label={t('organisation')} optionalLabel={tc('optional')}>
            <Input value={v.organisation} maxLength={120} onChange={set('organisation')} />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('phone')}>
              <Input inputMode="tel" value={v.phone} maxLength={30} onChange={set('phone')} />
            </Field>
            <Field label={t('email')}>
              <Input type="email" value={v.email} maxLength={200} onChange={set('email')} />
            </Field>
          </div>
          <p className="text-callout text-text-2">{t('contactHint')}</p>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function OutcomeDialog({
  reference,
  onClose,
}: {
  reference: Reference | null;
  onClose: () => void;
}) {
  const t = useTranslations('interviews.references');
  const tc = useTranslations('interviews.common');
  const errorText = useInterviewErrorText();
  const utils = trpc.useUtils();
  const [outcome, setOutcome] = useState<(typeof OUTCOMES)[number]>('positive');
  const [notes, setNotes] = useState('');
  useEffect(() => {
    if (reference) {
      setOutcome(reference.outcome === 'pending' ? 'positive' : reference.outcome);
      setNotes(reference.notes ?? '');
    }
  }, [reference]);
  const save = trpc.interviews.checks.references.outcome.useMutation({
    onSuccess: () => {
      toast({ title: t('outcomeSaved'), tone: 'positive' });
      void utils.interviews.checks.references.invalidate();
      onClose();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  return (
    <Dialog open={reference !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={t('outcomeTitle', { name: reference?.name ?? '' })}
        description={t('outcomeBody')}
        size="sm"
        footer={
          <>
            <Button onClick={onClose}>{tc('cancel')}</Button>
            <Button
              variant="primary"
              loading={save.isPending}
              onClick={() =>
                reference &&
                save.mutate({
                  id: reference.id,
                  outcome,
                  ...(notes.trim() ? { notes: notes.trim() } : {}),
                })
              }
            >
              {t('outcomeSave')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Field label={t('outcomeLabel')} required>
            <Select
              aria-label={t('outcomeLabel')}
              value={outcome}
              onValueChange={(v) => setOutcome(v as typeof outcome)}
              options={OUTCOMES.map((o) => ({ value: o, label: t(`outcome.${o}`) }))}
            />
          </Field>
          <Field label={t('notesLabel')} optionalLabel={tc('optional')}>
            <Textarea
              rows={3}
              maxLength={2000}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </Field>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ── background checks ────────────────────────────────────────────────────────────────────────────

function BackgroundCard({ applicationId }: { applicationId: string }) {
  const t = useTranslations('interviews.background');
  const errorText = useInterviewErrorText();
  const utils = trpc.useUtils();
  const q = trpc.interviews.checks.background.list.useQuery({ applicationId }, { retry: false });
  const [consenting, setConsenting] = useState(false);
  const [starting, setStarting] = useState(false);
  const [finishing, setFinishing] = useState<Check | null>(null);
  const progress = trpc.interviews.checks.background.update.useMutation({
    onSuccess: () => void utils.interviews.checks.background.invalidate(),
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const report = trpc.interviews.checks.background.reportUrl.useMutation({
    onSuccess: (link) => window.open(link.url, '_blank', 'noopener'),
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  if (q.isLoadingError) {
    return loadErrorKind(q.error) === 'noAccess' ? null : (
      <Card data-testid="background-checks">
        <CardHeader title={t('title')} subtitle={t('subtitle')} />
        <LoadError query={q} />
      </Card>
    );
  }
  const data = q.data;
  return (
    <Card data-testid="background-checks">
      <CardHeader
        title={t('title')}
        subtitle={t('subtitle')}
        action={
          data?.can.manage ? (
            <Button onClick={() => setStarting(true)} disabled={!data.consent.recorded}>
              {t('start')}
            </Button>
          ) : undefined
        }
      />
      {q.isError && (
        <div className="mb-4">
          <LoadError query={q} />
        </div>
      )}
      {data && !data.consent.recorded && (
        <Banner
          tone="warning"
          title={t('consentNeededTitle')}
          className="mb-4"
          action={
            data.can.manage ? (
              <Button size="sm" onClick={() => setConsenting(true)}>
                {t('recordConsent')}
              </Button>
            ) : undefined
          }
        >
          {t('consentNeededBody')}
        </Banner>
      )}
      {data?.consent.recorded && (
        <p className="mb-3 text-callout text-text-2">
          {t('consentOn', { date: formatDate(data.consent.recordedAt!) })}
        </p>
      )}
      {q.isLoading ? (
        <Skeleton className="h-16" />
      ) : (data?.items.length ?? 0) === 0 ? (
        <p className="text-callout text-text-2">{t('none')}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border">
          {data!.items.map((c) => (
            <li
              key={c.id}
              className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3"
              data-testid="background-row"
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{c.providerName}</span>
                <span className="block text-callout text-text-2">
                  {c.checks.map((k) => t(`kind.${k}`)).join(', ')}
                </span>
                {c.resultNote && <span className="block text-callout">{c.resultNote}</span>}
              </span>
              {c.result && (
                <Badge tone={c.result === 'clear' ? 'positive' : 'warning'}>
                  {t(`result.${c.result}`)}
                </Badge>
              )}
              <Badge
                tone={
                  c.status === 'completed'
                    ? 'positive'
                    : c.status === 'cancelled'
                      ? 'neutral'
                      : 'accent'
                }
              >
                {t(`status.${c.status}`)}
              </Badge>
              {c.hasReport && (
                <Button size="sm" variant="ghost" onClick={() => report.mutate({ id: c.id })}>
                  {t('openReport')}
                </Button>
              )}
              {data!.can.manage && (c.status === 'requested' || c.status === 'in_progress') && (
                <>
                  {c.status === 'requested' && (
                    <Button
                      size="sm"
                      onClick={() => progress.mutate({ id: c.id, action: 'in_progress' })}
                    >
                      {t('markInProgress')}
                    </Button>
                  )}
                  <Button size="sm" onClick={() => setFinishing(c)}>
                    {t('recordResult')}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => progress.mutate({ id: c.id, action: 'cancel' })}
                  >
                    {t('cancelCheck')}
                  </Button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      <ConsentDialog
        applicationId={applicationId}
        text={data?.consent.text ?? ''}
        open={consenting}
        onOpenChange={setConsenting}
      />
      <StartDialog applicationId={applicationId} open={starting} onOpenChange={setStarting} />
      <FinishDialog check={finishing} onClose={() => setFinishing(null)} />
    </Card>
  );
}

function ConsentDialog({
  applicationId,
  text,
  open,
  onOpenChange,
}: {
  applicationId: string;
  text: string;
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const t = useTranslations('interviews.background');
  const tc = useTranslations('interviews.common');
  const errorText = useInterviewErrorText();
  const utils = trpc.useUtils();
  const [method, setMethod] = useState<'paper' | 'verbal' | 'email'>('paper');
  const [confirmed, setConfirmed] = useState(false);
  useEffect(() => {
    if (!open) setConfirmed(false);
  }, [open]);
  const save = trpc.interviews.checks.background.consent.useMutation({
    onSuccess: () => {
      toast({ title: t('consentSaved'), tone: 'positive' });
      void utils.interviews.checks.background.invalidate();
      onOpenChange(false);
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={t('consentTitle')}
        description={t('consentBody')}
        size="md"
        footer={
          <>
            <Button onClick={() => onOpenChange(false)}>{tc('cancel')}</Button>
            <Button
              variant="primary"
              loading={save.isPending}
              disabled={!confirmed}
              onClick={() => save.mutate({ applicationId, method })}
            >
              {t('consentConfirm')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <blockquote className="rounded-control bg-surface-2 px-4 py-3 text-callout">
            {text}
          </blockquote>
          <Field label={t('consentMethod')} required>
            <Select
              aria-label={t('consentMethod')}
              value={method}
              onValueChange={(v) => setMethod(v as typeof method)}
              options={(['paper', 'verbal', 'email'] as const).map((m) => ({
                value: m,
                label: t(`method.${m}`),
              }))}
            />
          </Field>
          <Checkbox
            checked={confirmed}
            onCheckedChange={(c) => setConfirmed(c === true)}
            label={t('consentTick')}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}

function StartDialog({
  applicationId,
  open,
  onOpenChange,
}: {
  applicationId: string;
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const t = useTranslations('interviews.background');
  const tc = useTranslations('interviews.common');
  const errorText = useInterviewErrorText();
  const utils = trpc.useUtils();
  const [provider, setProvider] = useState('');
  const [kinds, setKinds] = useState<(typeof KINDS)[number][]>([]);
  useEffect(() => {
    if (!open) {
      setProvider('');
      setKinds([]);
    }
  }, [open]);
  const start = trpc.interviews.checks.background.start.useMutation({
    onSuccess: () => {
      toast({ title: t('started'), tone: 'positive' });
      void utils.interviews.checks.background.invalidate();
      onOpenChange(false);
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={t('startTitle')}
        description={t('startBody')}
        size="sm"
        footer={
          <>
            <Button onClick={() => onOpenChange(false)}>{tc('cancel')}</Button>
            <Button
              variant="primary"
              loading={start.isPending}
              disabled={provider.trim().length < 2 || kinds.length === 0}
              onClick={() =>
                start.mutate({ applicationId, providerName: provider.trim(), checks: kinds })
              }
            >
              {t('startConfirm')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Field label={t('provider')} required>
            <Input value={provider} maxLength={120} onChange={(e) => setProvider(e.target.value)} />
          </Field>
          <fieldset className="flex flex-col gap-2 border-0 p-0">
            <legend className="mb-1 text-callout font-medium">{t('checksLabel')}</legend>
            {KINDS.map((k) => (
              <Checkbox
                key={k}
                checked={kinds.includes(k)}
                onCheckedChange={(c) =>
                  setKinds((list) => (c === true ? [...list, k] : list.filter((x) => x !== k)))
                }
                label={t(`kind.${k}`)}
              />
            ))}
          </fieldset>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function FinishDialog({ check, onClose }: { check: Check | null; onClose: () => void }) {
  const t = useTranslations('interviews.background');
  const tc = useTranslations('interviews.common');
  const errorText = useInterviewErrorText();
  const utils = trpc.useUtils();
  const [result, setResult] = useState<'clear' | 'discrepancy'>('clear');
  const [note, setNote] = useState('');
  const [file, setFile] = useState<File | null>(null);
  useEffect(() => {
    if (!check) {
      setResult('clear');
      setNote('');
      setFile(null);
    }
  }, [check]);
  const finish = trpc.interviews.checks.background.update.useMutation({
    onSuccess: () => {
      toast({ title: t('resultSaved'), tone: 'positive' });
      void utils.interviews.checks.background.invalidate();
      onClose();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  return (
    <Dialog open={check !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={t('resultTitle')}
        description={t('resultBody')}
        size="sm"
        footer={
          <>
            <Button onClick={onClose}>{tc('cancel')}</Button>
            <Button
              variant="primary"
              loading={finish.isPending}
              onClick={async () => {
                if (!check) return;
                const base64 = file ? await readBase64(file) : null;
                finish.mutate({
                  id: check.id,
                  action: 'complete',
                  result,
                  ...(note.trim() ? { resultNote: note.trim() } : {}),
                  ...(file && base64
                    ? {
                        report: {
                          fileName: file.name,
                          mediaType: file.type as 'application/pdf',
                          base64,
                        },
                      }
                    : {}),
                });
              }}
            >
              {t('resultConfirm')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Field label={t('resultLabel')} required>
            <Select
              aria-label={t('resultLabel')}
              value={result}
              onValueChange={(v) => setResult(v as typeof result)}
              options={[
                { value: 'clear', label: t('result.clear') },
                { value: 'discrepancy', label: t('result.discrepancy') },
              ]}
            />
          </Field>
          <Field label={t('noteLabel')} optionalLabel={tc('optional')}>
            <Textarea
              rows={3}
              maxLength={2000}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </Field>
          <Field label={t('reportLabel')} optionalLabel={tc('optional')} hint={t('reportHint')}>
            <Input
              type="file"
              accept="application/pdf,image/png,image/jpeg"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
          </Field>
        </div>
      </DialogContent>
    </Dialog>
  );
}
