'use client';

import {
  Badge,
  Banner,
  Button,
  DatePicker,
  DescriptionList,
  Field,
  Sheet,
  SheetContent,
  SkeletonText,
  Textarea,
  toast,
} from '@solarhr/ui';
import { Download, Paperclip, Undo2 } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { useOrgToday } from '../org-today';
import { DocumentUpload, type DocumentTypeInfo, type DocumentUploadAdapter } from '../documents';
import { ClosedBadge, useClosedDays } from '../period-close/closed-mark';
import { DecisionButtons, useDecidable, useDecidableRequests } from './decision';
import { Refusals } from './rule-fields';
import {
  STATUS_TONE,
  formatDay,
  formatDayRow,
  toDays,
  useAccess,
  useErrorText,
  useFocusReturn,
  type RequestRow,
} from './hooks';
import { LoadError } from '../load-error';

const SUPPORTING_TYPE: DocumentTypeInfo = {
  key: 'leave_supporting_document',
  name: 'Leave supporting document',
  expires: false,
  sensitive: false,
  consentRequired: false,
  consentPurpose: null,
  consentTextVersion: null,
  consentGiven: true,
  allowedMediaTypes: ['application/pdf', 'image/jpeg', 'image/png'],
  maxSizeBytes: 5 * 1024 * 1024,
};

const FITNESS_TYPE: DocumentTypeInfo = {
  ...SUPPORTING_TYPE,
  key: 'leave_fitness_certificate',
  name: 'Fitness certificate on return',
};

/**
 * One request in a sheet: what was asked and counted, day by day; the documents attached; the
 * person's own actions (withdraw, cancel before the start, extend, end early) and the manager's
 * decision. The server says where the leave stands (`phase`) so the buttons never depend on a clock here.
 */
export function RequestSheet({
  request,
  own,
  onClose,
}: {
  request: RequestRow;
  own: boolean;
  onClose: () => void;
}) {
  const t = useTranslations('leave.request');
  const tc = useTranslations('leave.apply');
  const locale = useLocale();
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const returnFocus = useFocusReturn();
  const decidableRequests = useDecidableRequests();
  const decidableCancellations = useDecidable('leave.cancellation');
  const cancel = trpc.leave.me.cancel.useMutation();
  const withdrawSentBack = trpc.leave.requests.withdrawSentBack.useMutation();
  const access = useAccess();
  const extend = trpc.leave.me.extend.useMutation();
  const earlyEnd = trpc.leave.me.earlyEnd.useMutation();
  const docs = trpc.leave.documents.list.useQuery({ requestId: request.id }, { retry: false });
  const requestUpload = trpc.leave.documents.requestUpload.useMutation();
  const completeUpload = trpc.leave.documents.complete.useMutation();
  const download = trpc.leave.documents.download.useMutation();
  const [mode, setMode] = useState<'none' | 'extend' | 'early' | 'upload'>('none');
  const [kind, setKind] = useState<'medical' | 'fitness'>('medical');
  const today = useOrgToday();
  const [toDate, setToDate] = useState('');
  const [cancelFrom, setCancelFrom] = useState('');
  const [reason, setReason] = useState('');
  const [failure, setFailure] = useState<string | null>(null);
  const close = () => {
    onClose();
    returnFocus();
  };
  const refresh = () =>
    Promise.all([
      utils.leave.invalidate(),
      utils.approvals.invalidate(),
      utils.attendance.invalidate(),
    ]);
  const last = request.effectiveTo ?? request.toDate;
  const label = `${formatDay(request.fromDate, locale)} – ${formatDay(last, locale)}`;
  // Days in a closed period are frozen (period close): the screen says so.
  const closedOn = useClosedDays([request.personId], request.fromDate, last);

  const uploadAdapter: DocumentUploadAdapter = useMemo(
    () => ({
      request: async (input) => {
        const ticket = await requestUpload.mutateAsync({
          requestId: request.id,
          kind,
          title: input.title,
          fileName: input.fileName,
          mediaType: input.mediaType,
          sizeBytes: input.sizeBytes,
        });
        return { intentId: ticket.intentId, url: ticket.url, headers: ticket.headers };
      },
      complete: (intentId) => completeUpload.mutateAsync({ requestId: request.id, intentId }),
    }),
    [request.id, kind, requestUpload, completeUpload],
  );

  const run = async (work: () => Promise<unknown>, done: string) => {
    setFailure(null);
    try {
      await work();
      await refresh();
      toast({ tone: 'positive', title: done });
      setMode('none');
      setReason('');
    } catch (error) {
      setFailure(errorText(error));
    }
  };

  // HR may also withdraw a request that was sent back: it holds its days until somebody does.
  const canWithdraw = own
    ? request.status === 'pending' || request.status === 'sent_back'
    : access.override && request.status === 'sent_back';
  const canCancel = own && request.status === 'approved' && request.phase === 'upcoming';
  const canEndEarly =
    own &&
    request.status === 'approved' &&
    request.phase === 'started' &&
    !request.pendingCancellation;
  const canExtend =
    own &&
    (request.status === 'approved' || request.status === 'pending') &&
    request.phase !== 'past';
  const fitnessAsked =
    request.status === 'approved' && request.details.fitnessWithinDays !== undefined;
  const fitnessFiled = (docs.data ?? []).some((doc) => doc.kind === 'fitness');
  const needsDocument =
    request.documentRequired && request.documentCount === 0 && request.status === 'pending';
  // Where the company allows days for it, the warning names the date.
  const dated = (request.details.medicalWithinDays ?? 0) > 0 ? request.medicalDue : null;
  const mayUpload = own && ['pending', 'approved', 'sent_back'].includes(request.status);

  return (
    <Sheet open onOpenChange={(open) => !open && close()}>
      <SheetContent title={request.typeName} description={label} width="lg">
        <div className="flex flex-col gap-6">
          {failure && <Banner tone="negative" title={failure} />}
          <div className="flex flex-wrap items-center gap-2">
            {/* A person's own waiting request is not theirs to act on: quiet. */}
            <Badge
              tone={
                own && request.status === 'pending'
                  ? 'neutral'
                  : STATUS_TONE[request.status as keyof typeof STATUS_TONE]
              }
            >
              {t(`states.${request.status as 'pending'}`)}
            </Badge>
            {!request.paid && (
              <Badge tone="warning" icon={false}>
                {t('unpaid')}
              </Badge>
            )}
            {request.extendsRequestId && (
              <Badge tone="neutral" icon={false}>
                {t('extension')}
              </Badge>
            )}
            {request.pendingCancellation && (
              <Badge tone="accent" icon={false}>
                {t('earlyEndPending', {
                  date: formatDay(request.pendingCancellation.cancelFrom, locale),
                })}
              </Badge>
            )}
          </div>
          {dated ? (
            <Banner
              tone="warning"
              title={t(dated.overdue ? 'medicalOverdue' : 'medicalDue', {
                date: formatDay(dated.by, locale, 'full'),
              })}
            />
          ) : (
            (needsDocument || request.medicalDue) && (
              <Banner tone="warning" title={t('documentNeeded')} />
            )
          )}
          {request.fitnessDue && !fitnessFiled && (
            <Banner
              tone={request.fitnessDue.overdue ? 'negative' : 'warning'}
              title={t(request.fitnessDue.overdue ? 'fitnessOverdue' : 'fitnessDue', {
                date: formatDay(request.fitnessDue.by, locale, 'full'),
              })}
            />
          )}

          <DescriptionList
            columns={2}
            items={[
              { label: t('person'), value: request.personName },
              { label: t('days'), value: t('daysValue', { days: toDays(request.milliDays) }) },
              { label: t('reason'), value: request.reason },
            ]}
          />

          {request.details.override && (
            <section aria-labelledby="request-override" data-testid="request-override">
              <h3 id="request-override" className="mb-2 text-headline">
                {t('overrideTitle')}
              </h3>
              <p className="text-callout">{request.details.override.reason}</p>
              <Refusals problems={request.details.override.problems} />
            </section>
          )}

          {(request.details.eventDate || request.details.relation || request.details.toldAt) && (
            <DescriptionList
              columns={2}
              items={[
                ...(request.details.relation
                  ? [{ label: t('relation'), value: request.details.relation }]
                  : []),
                ...(request.details.eventDate
                  ? [
                      {
                        label: t('eventDate'),
                        value: formatDay(request.details.eventDate, locale, 'full'),
                      },
                    ]
                  : []),
                ...(request.details.toldAt
                  ? [
                      {
                        label: t('toldAt'),
                        value: `${formatDay(request.details.toldAt.slice(0, 10), locale, 'full')}, ${request.details.toldAt.slice(11)}${request.details.toldNote ? ` · ${request.details.toldNote}` : ''}`,
                      },
                    ]
                  : []),
              ]}
            />
          )}

          <section aria-labelledby="request-days">
            <h3 id="request-days" className="mb-2 text-headline">
              {t('dayByDay')}
            </h3>
            <ol
              className="flex flex-col divide-y divide-border rounded-card border border-border"
              data-testid="request-days"
            >
              {request.breakdown.map((day) => (
                <li
                  key={day.date}
                  className="flex items-center justify-between gap-3 px-3 py-2 text-callout"
                >
                  <span className="num flex items-center gap-2">
                    {formatDayRow(day.date, locale)}
                    {closedOn(request.personId, day.date) && <ClosedBadge />}
                  </span>
                  {day.sandwiched ? (
                    <Badge tone="warning" icon={false}>
                      {tc('sandwiched')}
                    </Badge>
                  ) : day.skipped ? (
                    <Badge tone="neutral" icon={false}>
                      {day.skipped === 'holiday'
                        ? tc('skippedHoliday', { name: day.label ?? '' })
                        : tc('skippedWeeklyOff')}
                    </Badge>
                  ) : (
                    <span className="text-text-2">
                      {tc('counted', { days: toDays(day.milliDays) })}
                      {day.date > last && ` · ${t('released')}`}
                    </span>
                  )}
                </li>
              ))}
            </ol>
          </section>

          <section aria-labelledby="request-docs">
            <h3 id="request-docs" className="mb-2 text-headline">
              {t('documents')}
            </h3>
            {docs.isLoadingError ? (
              <LoadError query={docs} />
            ) : docs.isPending ? (
              <SkeletonText lines={2} />
            ) : (docs.data ?? []).length === 0 ? (
              <p className="text-callout text-text-2">{t('noDocuments')}</p>
            ) : (
              <ul className="flex flex-col gap-2">
                {(docs.data ?? []).map((doc) => (
                  <li
                    key={doc.id}
                    className="flex items-center justify-between gap-3 rounded-control bg-surface-2 px-3 py-2 text-callout"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <Paperclip aria-hidden="true" className="size-4 shrink-0 text-text-2" />
                      <span className="truncate">{doc.title}</span>
                      {doc.kind === 'fitness' && (
                        <Badge tone="neutral" icon={false}>
                          {t('fitness')}
                        </Badge>
                      )}
                    </span>
                    <Button
                      size="sm"
                      variant="ghost"
                      leading={<Download />}
                      aria-label={t('openDocument', { title: doc.title })}
                      onClick={async () => {
                        try {
                          const link = await download.mutateAsync({
                            requestId: request.id,
                            documentId: doc.id,
                          });
                          window.open(link.url, '_blank', 'noopener,noreferrer');
                        } catch (error) {
                          setFailure(errorText(error));
                        }
                      }}
                    >
                      {t('open')}
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            {mayUpload && mode !== 'upload' && (
              <div className="mt-3 flex flex-wrap gap-2">
                <Button
                  leading={<Paperclip />}
                  onClick={() => {
                    setKind('medical');
                    setMode('upload');
                  }}
                >
                  {t('addDocument')}
                </Button>
                {fitnessAsked && !fitnessFiled && (
                  <Button
                    leading={<Paperclip />}
                    data-testid="add-fitness"
                    onClick={() => {
                      setKind('fitness');
                      setMode('upload');
                    }}
                  >
                    {t('addFitness')}
                  </Button>
                )}
              </div>
            )}
            {mode === 'upload' && (
              <div className="mt-3">
                <DocumentUpload
                  types={[kind === 'fitness' ? FITNESS_TYPE : SUPPORTING_TYPE]}
                  lockedTypeKey={(kind === 'fitness' ? FITNESS_TYPE : SUPPORTING_TYPE).key}
                  adapter={uploadAdapter}
                  errorText={errorText}
                  onUploaded={() => {
                    setMode('none');
                    void refresh();
                  }}
                />
              </div>
            )}
          </section>

          {mode === 'extend' && (
            <form
              className="flex flex-col gap-4 rounded-card border border-border p-4"
              aria-label={t('extendTitle')}
              onSubmit={(event) => {
                event.preventDefault();
                void run(
                  () => extend.mutateAsync({ requestId: request.id, toDate, reason }),
                  t('extended'),
                );
              }}
            >
              <h3 className="text-headline">{t('extendTitle')}</h3>
              <Field label={t('extendTo')}>
                <DatePicker
                  value={toDate || null}
                  onValueChange={(d) => setToDate(d ?? '')}
                  min={last}
                  today={today}
                />
              </Field>
              <Field label={t('reason')} required>
                <Textarea
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  rows={2}
                  maxLength={500}
                />
              </Field>
              <div className="flex justify-end gap-2">
                <Button type="button" onClick={() => setMode('none')}>
                  {t('back')}
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  loading={extend.isPending}
                  disabled={!toDate || reason.trim().length < 3}
                >
                  {t('extendSend')}
                </Button>
              </div>
            </form>
          )}
          {mode === 'early' && (
            <form
              className="flex flex-col gap-4 rounded-card border border-border p-4"
              aria-label={t('earlyTitle')}
              onSubmit={(event) => {
                event.preventDefault();
                void run(
                  () => earlyEnd.mutateAsync({ requestId: request.id, cancelFrom, reason }),
                  t('earlySent'),
                );
              }}
            >
              <h3 className="text-headline">{t('earlyTitle')}</h3>
              <p className="text-callout text-text-2">{t('earlyBody')}</p>
              <Field label={t('earlyFrom')}>
                <DatePicker
                  value={cancelFrom || null}
                  onValueChange={(d) => setCancelFrom(d ?? '')}
                  max={last}
                  today={today}
                />
              </Field>
              <Field label={t('reason')} required>
                <Textarea
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  rows={2}
                  maxLength={500}
                />
              </Field>
              <div className="flex justify-end gap-2">
                <Button type="button" onClick={() => setMode('none')}>
                  {t('back')}
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  loading={earlyEnd.isPending}
                  disabled={!cancelFrom || reason.trim().length < 3}
                >
                  {t('earlySend')}
                </Button>
              </div>
            </form>
          )}

          <div className="flex flex-wrap items-center gap-2">
            {request.status === 'pending' &&
              request.approvalRequestId &&
              decidableRequests.has(request.approvalRequestId) && (
                <DecisionButtons
                  requestId={request.approvalRequestId}
                  subject={`${request.personName}, ${label}`}
                  onDone={close}
                />
              )}
            {request.pendingCancellation?.approvalRequestId &&
              decidableCancellations.has(request.pendingCancellation.approvalRequestId) && (
                <span className="flex items-center gap-2">
                  <span className="text-callout text-text-2">{t('earlyEndAsk')}</span>
                  <DecisionButtons
                    requestId={request.pendingCancellation.approvalRequestId}
                    subject={`${request.personName}, ${t('earlyTitle')}`}
                    onDone={close}
                  />
                </span>
              )}
            {canWithdraw && (
              <Button
                leading={<Undo2 />}
                loading={cancel.isPending || withdrawSentBack.isPending}
                onClick={() =>
                  run(
                    () =>
                      own
                        ? cancel.mutateAsync({ requestId: request.id })
                        : withdrawSentBack.mutateAsync({ requestId: request.id }),
                    t('withdrawn'),
                  )
                }
                data-testid="withdraw-leave"
              >
                {t('withdraw')}
              </Button>
            )}
            {canCancel && (
              <Button
                variant="destructive-quiet"
                loading={cancel.isPending}
                onClick={() =>
                  run(() => cancel.mutateAsync({ requestId: request.id }), t('cancelled'))
                }
                data-testid="cancel-leave"
              >
                {t('cancel')}
              </Button>
            )}
            {canExtend && mode === 'none' && (
              <Button onClick={() => setMode('extend')}>{t('extend')}</Button>
            )}
            {canEndEarly && mode === 'none' && (
              <Button onClick={() => setMode('early')}>{t('endEarly')}</Button>
            )}
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}
