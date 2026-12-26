'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  CardHeader,
  Dialog,
  DialogContent,
  Field,
  FileUploader,
  Input,
  Page,
  PageHeader,
  PageSkeleton,
  Select,
  Textarea,
  toast,
} from '@solarhr/ui';
import type { AbsenceView } from '@solarhr/module-offboarding';
import Link from 'next/link';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { putToSignedUrl } from '../documents/upload';
import { LoadError } from '../load-error';
import { ReasonDialog } from '../joining/reason-dialog';
import { openLink, Row, useNs } from '../records/shared';
import { absenceTone } from './absence-list-page';
import { day, ExitDate, useExitError, useExitFail } from './shared';

/**
 * One case of absence without notice, for HR: what to do next, the notices and how each was sent,
 * the replies, the absent days, how each month is paid, and the whole case as one dated trail.
 */
export function AbsenceCasePage({ caseId }: { caseId: string }) {
  const t = useNs('offboarding.absence');
  const ts = useNs('offboarding.absenceStage');
  const errorText = useExitError();
  const query = trpc.offboarding.absence.get.useQuery({ caseId }, { retry: false });
  if (query.isLoadingError)
    return (
      <Page width="reading">
        <LoadError query={query} title={errorText(query.error)} />
      </Page>
    );
  if (!query.data) return <PageSkeleton kind="record" label={t('title')} />;
  const view = query.data;
  return (
    <Page width="reading">
      {query.isError && <LoadError query={query} title={errorText(query.error)} />}
      <PageHeader
        title={view.personName}
        subtitle={t('subtitle', {
          from: day(view.absentFrom),
          last: day(view.lastAttendedOn),
        })}
        meta={
          <Badge tone={absenceTone[view.stage as keyof typeof absenceTone]}>{ts(view.stage)}</Badge>
        }
      />
      <div className="flex flex-col gap-6">
        <Next view={view} />
        <Notices view={view} />
        <Replies view={view} />
        <Days view={view} />
        <PayMonths view={view} />
        <Trail view={view} />
      </div>
    </Page>
  );
}

function useRefresh() {
  const utils = trpc.useUtils();
  return () => {
    void utils.offboarding.invalidate();
    void utils.home.invalidate();
  };
}

function useDone() {
  const refresh = useRefresh();
  return (title: string) => {
    toast({ title, tone: 'positive' });
    refresh();
  };
}

/** Opens a document of the case in a new tab. */
function useDocument(caseId: string) {
  const fail = useExitFail();
  const link = trpc.offboarding.absence.document.useMutation();
  return {
    open: (documentId: string) =>
      link.mutate({ caseId, documentId }, { onSuccess: openLink, onError: fail }),
    pending: link.isPending ? link.variables?.documentId : undefined,
  };
}

function Next({ view }: { view: AbsenceView }) {
  const t = useNs('offboarding.absence');
  const fail = useExitFail();
  const done = useDone();
  const prepare = trpc.offboarding.absence.prepareNotice.useMutation();
  const proposeExit = trpc.offboarding.absence.proposeExit.useMutation();
  const proposeReturn = trpc.offboarding.absence.proposeReturn.useMutation();
  const decide = trpc.offboarding.absence.decideReturn.useMutation();
  const [asking, setAsking] = useState<'returned' | 'resigned' | 'abandoned' | null>(null);
  const [on, setOn] = useState(view.today);

  if (view.stage === 'deciding')
    return (
      <Card data-testid="deciding">
        <CardHeader
          title={t(`proposed.${view.outcome}`)}
          subtitle={view.outcomeOn ? t('proposedOn', { date: day(view.outcomeOn) }) : ''}
        />
        {view.note && <p className="mb-3 text-body">{view.note}</p>}
        {view.exitCaseId ? (
          <Button asChild size="sm">
            <Link href={`/staff/people/exits/${view.exitCaseId}`}>{t('openExit')}</Link>
          </Button>
        ) : view.can.approve ? (
          <div className="flex gap-2">
            {(['approve', 'reject'] as const).map((action) => (
              <Button
                key={action}
                variant={action === 'approve' ? 'primary' : 'secondary'}
                loading={decide.isPending && decide.variables?.action === action}
                data-testid={`return-${action}`}
                onClick={() =>
                  decide.mutate(
                    { caseId: view.id, action },
                    { onSuccess: () => done(t('decided')), onError: fail },
                  )
                }
              >
                {t(action)}
              </Button>
            ))}
          </div>
        ) : (
          <p className="text-callout text-text-2">{t('waiting')}</p>
        )}
      </Card>
    );
  if (view.stage !== 'open')
    return (
      <Banner tone="info" title={t(`closed.${view.stage}`)}>
        {view.exitCaseId ? (
          <Link href={`/staff/people/exits/${view.exitCaseId}`} className="underline">
            {t('openExit')}
          </Link>
        ) : null}
      </Banner>
    );

  const progress = view.progress;
  return (
    <Card data-testid="next">
      <CardHeader
        title={t('next')}
        subtitle={
          progress.complete
            ? t('noticesDone')
            : progress.waitUntil
              ? t('waitUntil', { date: day(progress.waitUntil) })
              : progress.canPrepare
                ? t('prepareNow')
                : t('recordSending')
        }
      />
      <div className="flex flex-wrap gap-2">
        {view.can.notice && progress.canPrepare && (
          <Button
            variant="primary"
            loading={prepare.isPending}
            data-testid="prepare-notice"
            onClick={() =>
              prepare.mutate(
                { caseId: view.id },
                { onSuccess: () => done(t('prepared')), onError: fail },
              )
            }
          >
            {t('prepare', { step: progress.nextStep ?? 1 })}
          </Button>
        )}
        {view.can.decide && (
          <>
            <Button data-testid="end-returned" onClick={() => setAsking('returned')}>
              {t('returned')}
            </Button>
            <Button data-testid="end-resigned" onClick={() => setAsking('resigned')}>
              {t('resigned')}
            </Button>
            <Button
              disabled={!progress.complete}
              data-testid="end-abandoned"
              onClick={() => setAsking('abandoned')}
            >
              {t('abandoned')}
            </Button>
          </>
        )}
      </div>
      <ReasonDialog
        key={asking ?? 'none'}
        open={asking !== null}
        onOpenChange={(open) => !open && setAsking(null)}
        title={asking ? t(`ask.${asking}`) : ''}
        description={asking ? t(`askText.${asking}`) : ''}
        label={t('note')}
        confirm={t('propose')}
        optional
        loading={proposeExit.isPending || proposeReturn.isPending}
        extra={
          asking !== null && asking !== 'abandoned' ? (
            <Field label={t(asking === 'returned' ? 'returnedOn' : 'resignedOn')}>
              <ExitDate value={on} onChange={setOn} today={view.today} testId="outcome-date" />
            </Field>
          ) : undefined
        }
        onConfirm={(note) => {
          const settled = {
            onSuccess: () => {
              setAsking(null);
              done(t('proposedDone'));
            },
            onError: fail,
          };
          if (asking === 'returned')
            proposeReturn.mutate({ caseId: view.id, returnedOn: on, note }, settled);
          else if (asking)
            proposeExit.mutate(
              {
                caseId: view.id,
                outcome: asking,
                note,
                ...(asking === 'resigned' ? { resignedOn: on } : {}),
              },
              settled,
            );
        }}
      />
    </Card>
  );
}

function Notices({ view }: { view: AbsenceView }) {
  const t = useNs('offboarding.absenceNotices');
  const document = useDocument(view.id);
  const [sending, setSending] = useState<string | null>(null);
  return (
    <Card data-testid="notices">
      <CardHeader title={t('title')} subtitle={t('subtitle', { count: view.plan.length })} />
      {view.notices.length === 0 ? (
        <p className="text-callout text-text-2">{t('none')}</p>
      ) : (
        <ul>
          {view.notices.map((n) => (
            <Row
              key={n.id}
              testId="notice"
              actions={
                <>
                  <Badge tone={n.replyDueOn ? 'positive' : 'warning'}>
                    {n.replyDueOn
                      ? t('served')
                      : n.status === 'ready'
                        ? t('toSend')
                        : t('preparing')}
                  </Badge>
                  {n.documentId && (
                    <Button
                      size="sm"
                      loading={document.pending === n.documentId}
                      onClick={() => document.open(n.documentId!)}
                    >
                      {t('letter')}
                    </Button>
                  )}
                  {view.can.notice && n.status === 'ready' && (
                    <Button
                      size="sm"
                      data-testid={`send-${n.step}`}
                      onClick={() => setSending(n.id)}
                    >
                      {t('record')}
                    </Button>
                  )}
                </>
              }
            >
              <p className="text-body">{t(`template.${n.template}`, { step: n.step })}</p>
              {n.replyDueOn && (
                <p className="text-callout text-text-2">
                  {t('replyBy', { date: day(n.replyDueOn) })}
                </p>
              )}
              <ul className="mt-1">
                {n.dispatches.map((d, i) => (
                  <li key={i} className="text-callout" data-testid="dispatch">
                    {d.counts
                      ? t(`sent.${d.channel}`, { date: day(d.sentOn) })
                      : t('queued', { date: day(d.sentOn) })}
                    <span className="text-text-2">
                      {' · '}
                      {[d.address, d.trackingNumber, d.witness].filter(Boolean).join(' · ')}
                    </span>
                    {d.proofDocumentId && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => document.open(d.proofDocumentId!)}
                      >
                        {t('proof')}
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            </Row>
          ))}
        </ul>
      )}
      {sending && <SendDialog view={view} noticeId={sending} onClose={() => setSending(null)} />}
    </Card>
  );
}

/** A file chosen now and uploaded when the form is saved. */
function Attach({
  file,
  onFile,
  title,
}: {
  file: File | null;
  onFile: (file: File) => void;
  title: string;
}) {
  return (
    <FileUploader
      compact
      accept="application/pdf,image/jpeg,image/png"
      title={file ? file.name : title}
      onFiles={(files) => files[0] && onFile(files[0])}
    />
  );
}

function useUpload(caseId: string) {
  const ticket = trpc.offboarding.absence.upload.useMutation();
  return async (file: File, purpose: 'proof' | 'reply' | 'note'): Promise<string> => {
    const got = await ticket.mutateAsync({
      caseId,
      purpose,
      fileName: file.name,
      mediaType: file.type,
      sizeBytes: file.size,
    });
    await putToSignedUrl(got.url, got.headers, file, () => undefined);
    return got.intentId;
  };
}

function SendDialog({
  view,
  noticeId,
  onClose,
}: {
  view: AbsenceView;
  noticeId: string;
  onClose: () => void;
}) {
  const t = useNs('offboarding.absenceNotices');
  const fail = useExitFail();
  const done = useDone();
  const dispatch = trpc.offboarding.absence.dispatch.useMutation();
  const upload = useUpload(view.id);
  const [channel, setChannel] = useState<'registered_post' | 'by_hand' | 'email'>(
    'registered_post',
  );
  const [address, setAddress] = useState('');
  const [sentOn, setSentOn] = useState(view.today);
  const [tracking, setTracking] = useState('');
  const [witness, setWitness] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const ready =
    address.trim().length >= 5 &&
    (channel !== 'registered_post' || (tracking.trim() !== '' && file !== null)) &&
    (channel !== 'by_hand' || witness.trim() !== '');
  const save = async () => {
    setBusy(true);
    try {
      const uploadId = file && channel !== 'email' ? await upload(file, 'proof') : null;
      await dispatch.mutateAsync({
        noticeId,
        channel,
        address: address.trim(),
        sentOn,
        trackingNumber: channel === 'registered_post' ? tracking : null,
        witness: channel === 'by_hand' ? witness : null,
        uploadId,
      });
      done(t('recorded'));
      onClose();
    } catch (error) {
      fail(error);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={t('record')}
        description={t('recordText')}
        footer={
          <>
            <Button onClick={onClose}>{t('cancel')}</Button>
            <Button
              variant="primary"
              disabled={!ready}
              loading={busy}
              data-testid="dispatch-save"
              onClick={() => void save()}
            >
              {t('save')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Field label={t('channel')}>
            <Select
              value={channel}
              onValueChange={(v) => setChannel(v as typeof channel)}
              options={(['registered_post', 'by_hand', 'email'] as const).map((value) => ({
                value,
                label: t(`channelName.${value}`),
              }))}
              aria-label={t('channel')}
            />
          </Field>
          {channel === 'email' && <Banner tone="warning" title={t('emailCounts')} />}
          <Field label={t('address')}>
            <Textarea
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              maxLength={500}
              rows={3}
              data-testid="dispatch-address"
            />
          </Field>
          <Field label={t('sentOn')}>
            <ExitDate value={sentOn} onChange={setSentOn} today={view.today} />
          </Field>
          {channel === 'registered_post' && (
            <>
              <Field label={t('tracking')}>
                <Input
                  value={tracking}
                  onChange={(e) => setTracking(e.target.value)}
                  maxLength={60}
                  data-testid="dispatch-tracking"
                />
              </Field>
              <Attach file={file} onFile={setFile} title={t('receipt')} />
            </>
          )}
          {channel === 'by_hand' && (
            <Field label={t('witness')}>
              <Input
                value={witness}
                onChange={(e) => setWitness(e.target.value)}
                maxLength={120}
                data-testid="dispatch-witness"
              />
            </Field>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Replies({ view }: { view: AbsenceView }) {
  const t = useNs('offboarding.absenceReplies');
  const fail = useExitFail();
  const done = useDone();
  const document = useDocument(view.id);
  const record = trpc.offboarding.absence.recordReply.useMutation();
  const upload = useUpload(view.id);
  const [way, setWay] = useState<'post' | 'hand' | 'email' | 'phone'>('post');
  const [receivedOn, setReceivedOn] = useState(view.today);
  const [text, setText] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      const uploadId = await upload(file!, way === 'phone' ? 'note' : 'reply');
      await record.mutateAsync({ caseId: view.id, way, receivedOn, text, uploadId });
      setText('');
      setFile(null);
      done(t('recorded'));
    } catch (error) {
      fail(error);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card data-testid="replies">
      <CardHeader title={t('title')} />
      {view.replies.length === 0 ? (
        <p className="text-callout text-text-2">{t('none')}</p>
      ) : (
        <ul>
          {view.replies.map((r, i) => (
            <Row
              key={i}
              testId="reply"
              actions={
                r.documentId && (
                  <Button size="sm" onClick={() => document.open(r.documentId!)}>
                    {t('open')}
                  </Button>
                )
              }
            >
              <p className="text-callout text-text-2">
                {t(`way.${r.way}`, { date: day(r.receivedOn) })}
              </p>
              <p className="text-body whitespace-pre-wrap">{r.text}</p>
            </Row>
          ))}
        </ul>
      )}
      {view.can.notice && (
        <div className="mt-4 flex flex-col gap-4 border-t border-border pt-4">
          <p className="text-headline">{t('recordTitle')}</p>
          <Field label={t('how')}>
            <Select
              value={way}
              onValueChange={(v) => setWay(v as typeof way)}
              options={(['post', 'hand', 'email', 'phone'] as const).map((value) => ({
                value,
                label: t(`howName.${value}`),
              }))}
              aria-label={t('how')}
            />
          </Field>
          <Field label={t('receivedOn')}>
            <ExitDate value={receivedOn} onChange={setReceivedOn} today={view.today} />
          </Field>
          <Field label={t('what')}>
            <Textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              maxLength={4000}
              data-testid="reply-text"
            />
          </Field>
          <Attach file={file} onFile={setFile} title={t('document')} />
          <div>
            <Button
              disabled={text.trim().length < 3 || !file}
              loading={busy}
              onClick={() => void save()}
            >
              {t('save')}
            </Button>
          </div>
        </div>
      )}
    </Card>
  );
}

function Days({ view }: { view: AbsenceView }) {
  const t = useNs('offboarding.absenceDays');
  const fail = useExitFail();
  const done = useDone();
  const convert = trpc.leave.lop.convert.useMutation();
  if (view.days.length === 0) return null;
  const tone = {
    loss_of_pay: 'neutral',
    leave: 'positive',
    leave_pending: 'warning',
    undecided: 'warning',
  } as const;
  return (
    <Card data-testid="days">
      <CardHeader title={t('title')} subtitle={t('subtitle')} />
      <ul>
        {view.days.map((d) => (
          <Row
            key={d.date}
            testId="absent-day"
            actions={
              <>
                <Badge tone={tone[d.state as keyof typeof tone]}>{t(`state.${d.state}`)}</Badge>
                {d.state === 'undecided' && view.can.lossOfPay && (
                  <Button
                    size="sm"
                    loading={convert.isPending && convert.variables?.date === d.date}
                    onClick={() =>
                      convert.mutate(
                        { personId: view.personId, date: d.date, reason: t('reason') },
                        { onSuccess: () => done(t('recorded')), onError: fail },
                      )
                    }
                  >
                    {t('lossOfPay')}
                  </Button>
                )}
              </>
            }
          >
            <p className="text-body">{day(d.date)}</p>
          </Row>
        ))}
      </ul>
    </Card>
  );
}

function PayMonths({ view }: { view: AbsenceView }) {
  const t = useNs('offboarding.absencePay');
  const fail = useExitFail();
  const done = useDone();
  const choose = trpc.offboarding.absence.choosePay.useMutation();
  const [asking, setAsking] = useState<{
    month: string;
    choice: 'pay_worked' | 'leave_out';
  } | null>(null);
  const open = view.stage === 'open' || view.stage === 'deciding';
  return (
    <Card data-testid="pay-months">
      <CardHeader title={t('title')} subtitle={t('subtitle')} />
      <ul>
        {view.payMonths.map((m) => (
          <Row
            key={m.month}
            testId="pay-month"
            actions={
              <>
                <Badge tone={m.choice ? 'accent' : 'warning'}>
                  {m.choice ? t(`choice.${m.choice}`) : t('notChosen')}
                </Badge>
                {open && view.can.decide && (
                  <>
                    {m.workedDays && view.can.lossOfPay && (
                      <Button
                        size="sm"
                        data-testid={`pay-worked-${m.month}`}
                        onClick={() => setAsking({ month: m.month, choice: 'pay_worked' })}
                      >
                        {t('payWorked')}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      data-testid={`leave-out-${m.month}`}
                      onClick={() => setAsking({ month: m.month, choice: 'leave_out' })}
                    >
                      {t('leaveOut')}
                    </Button>
                  </>
                )}
              </>
            }
          >
            <p className="text-body">{t('month', { month: m.month })}</p>
            {!m.workedDays && <p className="text-callout text-text-2">{t('noDays')}</p>}
            {m.reason && <p className="text-callout text-text-2">{m.reason}</p>}
          </Row>
        ))}
      </ul>
      <ReasonDialog
        key={asking ? `${asking.month}-${asking.choice}` : 'none'}
        open={asking !== null}
        onOpenChange={(o) => !o && setAsking(null)}
        title={asking ? t(`ask.${asking.choice}`) : ''}
        description={asking ? t(`askText.${asking.choice}`) : ''}
        label={t('why')}
        confirm={t('confirm')}
        loading={choose.isPending}
        onConfirm={(reason) =>
          asking &&
          choose.mutate(
            { caseId: view.id, month: asking.month, choice: asking.choice, reason },
            {
              onSuccess: () => {
                setAsking(null);
                done(t('chosen'));
              },
              onError: fail,
            },
          )
        }
      />
    </Card>
  );
}

function Trail({ view }: { view: AbsenceView }) {
  const t = useNs('offboarding.absenceTrail');
  const document = useDocument(view.id);
  return (
    <Card data-testid="trail">
      <CardHeader title={t('title')} subtitle={t('subtitle')} />
      <ol>
        {view.trail.map((e, i) => (
          <Row
            key={i}
            testId="trail-entry"
            actions={
              e.documentId && (
                <Button size="sm" variant="ghost" onClick={() => document.open(e.documentId!)}>
                  {t('open')}
                </Button>
              )
            }
          >
            <p className="text-body">{t(`kind.${e.kind}`, { step: e.detail['step'] ?? '' })}</p>
            <p className="text-callout text-text-2">
              {[t('at', { at: new Date(e.at).toLocaleString('en-IN') }), e.by]
                .filter(Boolean)
                .join(' · ')}
            </p>
            {e.on && <p className="text-callout">{t('dated', { date: day(e.on) })}</p>}
            {(['address', 'tracking', 'witness', 'comment'] as const).map((k) =>
              e.detail[k] ? (
                <p key={k} className="text-callout text-text-2">
                  {e.detail[k]}
                </p>
              ) : null,
            )}
          </Row>
        ))}
      </ol>
    </Card>
  );
}
