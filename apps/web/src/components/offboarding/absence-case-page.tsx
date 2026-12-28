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
import { absenceTone, OwedMonths } from './absence-list-page';
import { EnquiryFacts } from './enquiry-facts';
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
        {view.enquiry && <Enquiry view={view} enquiry={view.enquiry} />}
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
    open: (documentId: string, versionId?: string | null) =>
      link.mutate(
        { caseId, documentId, ...(versionId ? { versionId } : {}) },
        { onSuccess: openLink, onError: fail },
      ),
    pending: link.isPending ? link.variables?.documentId : undefined,
  };
}

type Outcome = 'returned' | 'resigned' | 'abandoned';

function Next({ view }: { view: AbsenceView }) {
  const t = useNs('offboarding.absence');
  const fail = useExitFail();
  const done = useDone();
  const prepare = trpc.offboarding.absence.prepareNotice.useMutation();
  const [asking, setAsking] = useState<Outcome | null>(null);

  if (view.stage === 'deciding') return <Waiting view={view} />;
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
            ? view.enquiry && !view.enquiry.record
              ? t('enquiryFirst')
              : t('noticesDone')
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
              disabled={!progress.complete || (!!view.enquiry && !view.enquiry.record)}
              data-testid="end-abandoned"
              onClick={() => setAsking('abandoned')}
            >
              {t('abandoned')}
            </Button>
          </>
        )}
      </div>
      {asking && <OutcomeDialog view={view} outcome={asking} onClose={() => setAsking(null)} />}
    </Card>
  );
}

/** A proposal waiting for its second person, or a return sent back to be amended. */
function Waiting({ view }: { view: AbsenceView }) {
  const t = useNs('offboarding.absence');
  const fail = useExitFail();
  const done = useDone();
  const decide = trpc.offboarding.absence.decideReturn.useMutation();
  const drop = trpc.offboarding.absence.withdrawReturn.useMutation();
  const [amending, setAmending] = useState(false);
  const cited = view.replies.find((r) => r.id === view.resignationReplyId);
  return (
    <Card data-testid="deciding">
      <CardHeader
        title={t(`proposed.${view.outcome}`)}
        subtitle={view.outcomeOn ? t('proposedOn', { date: day(view.outcomeOn) }) : ''}
      />
      {view.returnSentBack && <Banner tone="warning" title={t('sentBack')} />}
      {view.confirmedLastDay && (
        <p className="mb-3 text-body">
          {t('lastDayIs', { date: day(view.confirmedLastDay) })}
          {view.lastDayReason ? ` · ${view.lastDayReason}` : ''}
        </p>
      )}
      {cited && <p className="mb-3 text-body">{t('restsOn', { date: day(cited.receivedOn) })}</p>}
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
      ) : view.can.resubmit ? (
        <div className="flex gap-2">
          <Button variant="primary" onClick={() => setAmending(true)}>
            {t('sendAgain')}
          </Button>
          <Button
            loading={drop.isPending}
            onClick={() =>
              drop.mutate(
                { caseId: view.id },
                { onSuccess: () => done(t('dropped')), onError: fail },
              )
            }
          >
            {t('drop')}
          </Button>
        </div>
      ) : (
        <p className="text-callout text-text-2">{t('waiting')}</p>
      )}
      {amending && (
        <OutcomeDialog view={view} outcome="returned" again onClose={() => setAmending(false)} />
      )}
    </Card>
  );
}

function OutcomeDialog({
  view,
  outcome,
  again = false,
  onClose,
}: {
  view: AbsenceView;
  outcome: Outcome;
  again?: boolean;
  onClose: () => void;
}) {
  const t = useNs('offboarding.absence');
  const tr = useNs('offboarding.absenceReplies');
  const fail = useExitFail();
  const done = useDone();
  const proposeExit = trpc.offboarding.absence.proposeExit.useMutation();
  const proposeReturn = trpc.offboarding.absence.proposeReturn.useMutation();
  const resubmit = trpc.offboarding.absence.resubmitReturn.useMutation();
  // A resignation from the person's own sign-in carries its own dates and needs nothing cited.
  const theirs = outcome === 'resigned' ? view.ownResignation : null;
  const exit = outcome !== 'returned' && !theirs;
  const citable = view.replies.filter((r) => r.receivedOn >= view.absentFrom);
  const [returnedOn, setReturnedOn] = useState((again && view.outcomeOn) || view.today);
  const [replyId, setReplyId] = useState('');
  const [lastDay, setLastDay] = useState(view.lastAttendedOn);
  const [why, setWhy] = useState('');
  const settled = {
    onSuccess: () => {
      onClose();
      done(t('proposedDone'));
    },
    onError: fail,
  };
  return (
    <ReasonDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={t(`ask.${outcome}`)}
      description={t(theirs ? 'askText.ownResignation' : `askText.${outcome}`)}
      label={t('note')}
      confirm={t('propose')}
      optional
      loading={proposeExit.isPending || proposeReturn.isPending || resubmit.isPending}
      extra={
        outcome === 'returned' ? (
          <Field label={t('returnedOn')}>
            <ExitDate
              value={returnedOn}
              onChange={setReturnedOn}
              today={view.today}
              testId="outcome-date"
            />
          </Field>
        ) : theirs ? (
          <p className="text-body">{t('ownLastDay', { date: day(theirs) })}</p>
        ) : (
          <>
            {outcome === 'resigned' &&
              (citable.length === 0 ? (
                <Banner tone="warning" title={t('noReply')} />
              ) : (
                <Field label={t('whichReply')}>
                  <Select
                    value={replyId}
                    onValueChange={setReplyId}
                    options={citable.map((r) => ({
                      value: r.id,
                      label: tr(`way.${r.way}`, { date: day(r.receivedOn) }),
                    }))}
                    aria-label={t('whichReply')}
                  />
                </Field>
              ))}
            <Field label={t('lastDay')}>
              <ExitDate
                value={lastDay}
                onChange={setLastDay}
                today={view.today}
                min={view.lastAttendedOn}
              />
            </Field>
            {lastDay !== view.lastAttendedOn && (
              <Field label={t('lastDayWhy')}>
                <Input value={why} onChange={(e) => setWhy(e.target.value)} maxLength={300} />
              </Field>
            )}
          </>
        )
      }
      onConfirm={(note) => {
        if (outcome === 'returned')
          (again ? resubmit : proposeReturn).mutate({ caseId: view.id, returnedOn, note }, settled);
        else
          proposeExit.mutate(
            {
              caseId: view.id,
              outcome,
              note,
              ...(exit ? { lastDay, lastDayReason: why, replyId: replyId || null } : {}),
            },
            settled,
          );
      }}
    />
  );
}

function Notices({ view }: { view: AbsenceView }) {
  const t = useNs('offboarding.absenceNotices');
  const document = useDocument(view.id);
  const [sending, setSending] = useState<string | null>(null);
  const [delivering, setDelivering] = useState<{ id: string; sentOn: string } | null>(null);
  const fail = useExitFail();
  const done = useDone();
  const retry = trpc.offboarding.absence.retryNotice.useMutation();
  const fromDelivery = view.terms.replyClockFrom === 'delivery';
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
                  <Badge
                    tone={
                      n.replyDueOn ? 'positive' : n.status === 'failed' ? 'negative' : 'warning'
                    }
                  >
                    {n.replyDueOn
                      ? t('served')
                      : n.status === 'ready'
                        ? t('toSend')
                        : n.status === 'failed'
                          ? t('failed')
                          : t('preparing')}
                  </Badge>
                  {view.can.notice && n.status === 'failed' && (
                    <Button
                      size="sm"
                      loading={retry.isPending}
                      onClick={() =>
                        retry.mutate(
                          { noticeId: n.id },
                          { onSuccess: () => done(t('retried')), onError: fail },
                        )
                      }
                    >
                      {t('retry')}
                    </Button>
                  )}
                  {n.documentId && (
                    <Button
                      size="sm"
                      loading={document.pending === n.documentId}
                      onClick={() => document.open(n.documentId!, n.versionId)}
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
              {n.failureReason && (
                <p className="text-callout text-negative">
                  {n.failureReason === 'errors.templates.notPublished'
                    ? t('noTemplate')
                    : t('failureOther', { code: n.failureReason })}
                </p>
              )}
              {n.replyDueOn && (
                <p className="text-callout text-text-2">
                  {t('replyBy', { date: day(n.replyDueOn) })}
                </p>
              )}
              <ul className="mt-1">
                {n.dispatches.map((d) => (
                  <li key={d.id} className="text-callout" data-testid="dispatch">
                    {d.channel === 'email'
                      ? t(d.queued ? 'queued' : 'notQueued', { date: day(d.sentOn) })
                      : t(`sent.${d.channel}`, { date: day(d.sentOn) })}
                    {d.delivery &&
                      ` · ${t(`delivery.${d.delivery.outcome}`, { date: day(d.delivery.on) })}`}
                    {!d.counts && d.channel !== 'email' && ` · ${t('doesNotCount')}`}
                    {fromDelivery &&
                      d.channel === 'registered_post' &&
                      !d.delivery &&
                      !n.replyDueOn &&
                      ` · ${t('awaitingDelivery')}`}
                    <span className="text-text-2">
                      {' · '}
                      {[d.address ?? t('addressUnreadable'), d.trackingNumber, d.witness]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                    {d.proofDocumentId && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => document.open(d.proofDocumentId!, d.proofVersionId)}
                      >
                        {t('proof')}
                      </Button>
                    )}
                    {view.can.notice && d.channel === 'registered_post' && !d.delivery && (
                      <Button size="sm" variant="ghost" onClick={() => setDelivering(d)}>
                        {t('recordDelivery')}
                      </Button>
                    )}
                    {d.proofChanged && <span className="text-text-2"> {t('replaced')}</span>}
                  </li>
                ))}
              </ul>
            </Row>
          ))}
        </ul>
      )}
      {sending && <SendDialog view={view} noticeId={sending} onClose={() => setSending(null)} />}
      {delivering && (
        <DeliveryDialog view={view} sent={delivering} onClose={() => setDelivering(null)} />
      )}
    </Card>
  );
}

/** What became of a registered post. */
function DeliveryDialog({
  view,
  sent,
  onClose,
}: {
  view: AbsenceView;
  sent: { id: string; sentOn: string };
  onClose: () => void;
}) {
  const t = useNs('offboarding.absenceNotices');
  const fail = useExitFail();
  const done = useDone();
  const record = trpc.offboarding.absence.delivery.useMutation();
  const [outcome, setOutcome] = useState<'delivered' | 'returned'>('delivered');
  const [on, setOn] = useState(view.today);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={t('recordDelivery')}
        size="sm"
        footer={
          <>
            <Button onClick={onClose}>{t('cancel')}</Button>
            <Button
              variant="primary"
              disabled={!on}
              loading={record.isPending}
              onClick={() =>
                record.mutate(
                  { dispatchId: sent.id, outcome, on },
                  {
                    onSuccess: () => {
                      done(t('deliveryRecorded'));
                      onClose();
                    },
                    onError: fail,
                  },
                )
              }
            >
              {t('save')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Field label={t('whatHappened')}>
            <Select
              value={outcome}
              onValueChange={(v) => setOutcome(v as typeof outcome)}
              options={(['delivered', 'returned'] as const).map((value) => ({
                value,
                label: t(`outcomeName.${value}`),
              }))}
              aria-label={t('whatHappened')}
            />
          </Field>
          <Field label={t('onDate')}>
            <ExitDate value={on} onChange={setOn} today={view.today} min={sent.sentOn} />
          </Field>
        </div>
      </DialogContent>
    </Dialog>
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
  return async (
    file: File,
    purpose: 'proof' | 'reply' | 'note' | 'enquiry' | 'charge_sheet',
  ): Promise<string> => {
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
      const sent = await dispatch.mutateAsync({
        noticeId,
        channel,
        address: address.trim(),
        sentOn,
        trackingNumber: channel === 'registered_post' ? tracking : null,
        witness: channel === 'by_hand' ? witness : null,
        uploadId,
      });
      if (sent.emailQueued === undefined) done(t('recorded'));
      else if (sent.emailQueued > 0) done(t('emailQueued'));
      else {
        done(t('recorded'));
        toast({ title: t(sent.emailFailed ? 'emailFailed' : 'emailNotSent'), tone: 'warning' });
      }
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
          {view.replies.map((r) => (
            <Row
              key={r.id}
              testId="reply"
              actions={
                r.documentId && (
                  <Button size="sm" onClick={() => document.open(r.documentId!, r.versionId)}>
                    {t('open')}
                  </Button>
                )
              }
            >
              <p className="text-callout text-text-2">
                {t(`way.${r.way}`, { date: day(r.receivedOn) })}
              </p>
              <p className="text-body whitespace-pre-wrap">{r.text}</p>
              {r.unreadable && <p className="text-callout text-negative">{t('unreadable')}</p>}
              {r.changed && <p className="text-callout text-text-2">{t('replaced')}</p>}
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

/** The domestic enquiry, shown only where the case's policy holds one. */
function Enquiry({
  view,
  enquiry,
}: {
  view: AbsenceView;
  enquiry: NonNullable<AbsenceView['enquiry']>;
}) {
  const t = useNs('offboarding.absenceEnquiry');
  const document = useDocument(view.id);
  const record = enquiry.record;
  return (
    <Card data-testid="enquiry">
      <CardHeader title={t('title')} subtitle={t('subtitle')} />
      {record ? (
        <div className="flex flex-col gap-2">
          <EnquiryFacts record={record} />
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => document.open(record.documentId, record.versionId)}>
              {t('openRecord')}
            </Button>
            {record.chargeSheet && (
              <Button
                size="sm"
                onClick={() =>
                  document.open(record.chargeSheet!.documentId, record.chargeSheet!.versionId)
                }
              >
                {t('openChargeSheet')}
              </Button>
            )}
          </div>
        </div>
      ) : (
        <p className="text-callout text-text-2">{t('none')}</p>
      )}
      {enquiry.canRecord && <EnquiryForm view={view} again={!!record} />}
    </Card>
  );
}

function EnquiryForm({ view, again }: { view: AbsenceView; again: boolean }) {
  const t = useNs('offboarding.absenceEnquiry');
  const fail = useExitFail();
  const done = useDone();
  const save = trpc.offboarding.absence.recordEnquiry.useMutation();
  const upload = useUpload(view.id);
  const [heldOn, setHeldOn] = useState(view.today);
  const [heldBy, setHeldBy] = useState('');
  const [attended, setAttended] = useState<'yes' | 'no'>('yes');
  const [answered, setAnswered] = useState<'yes' | 'no'>('yes');
  const [response, setResponse] = useState('');
  const [finding, setFinding] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [charge, setCharge] = useState<File | null>(null);
  const [chargeOn, setChargeOn] = useState('');
  const [busy, setBusy] = useState(false);
  const ready =
    !!file &&
    heldBy.trim().length >= 3 &&
    finding.trim().length >= 5 &&
    (answered === 'no' || response.trim().length > 0) &&
    (!charge || !!chargeOn);
  const submit = async () => {
    setBusy(true);
    try {
      const uploadId = await upload(file!, 'enquiry');
      const chargeSheet = charge
        ? { uploadId: await upload(charge, 'charge_sheet'), datedOn: chargeOn }
        : null;
      await save.mutateAsync({
        caseId: view.id,
        heldOn,
        heldBy,
        attended: attended === 'yes',
        response: answered === 'yes' ? response : null,
        finding,
        uploadId,
        chargeSheet,
      });
      setFile(null);
      setCharge(null);
      done(t('recorded'));
    } catch (error) {
      fail(error);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mt-4 flex flex-col gap-4 border-t border-border pt-4">
      <p className="text-headline">{t(again ? 'recordAgain' : 'recordTitle')}</p>
      <Field label={t('heldOn')}>
        <ExitDate value={heldOn} onChange={setHeldOn} today={view.today} testId="enquiry-date" />
      </Field>
      <Field label={t('heldBy')}>
        <Input value={heldBy} onChange={(e) => setHeldBy(e.target.value)} maxLength={120} />
      </Field>
      <Field label={t('attended')}>
        <Select
          value={attended}
          onValueChange={(v) => setAttended(v as 'yes' | 'no')}
          options={[
            { value: 'yes', label: t('attendedYes') },
            { value: 'no', label: t('attendedNo') },
          ]}
          aria-label={t('attended')}
        />
      </Field>
      <Field label={t('answered')}>
        <Select
          value={answered}
          onValueChange={(v) => setAnswered(v as 'yes' | 'no')}
          options={[
            { value: 'yes', label: t('answeredYes') },
            { value: 'no', label: t('answeredNo') },
          ]}
          aria-label={t('answered')}
        />
      </Field>
      {answered === 'yes' && (
        <Field label={t('response')}>
          <Textarea
            value={response}
            onChange={(e) => setResponse(e.target.value)}
            maxLength={4000}
          />
        </Field>
      )}
      <Field label={t('finding')}>
        <Textarea value={finding} onChange={(e) => setFinding(e.target.value)} maxLength={4000} />
      </Field>
      <Attach file={file} onFile={setFile} title={t('document')} />
      <Attach file={charge} onFile={setCharge} title={t('chargeSheet')} />
      {charge && (
        <Field label={t('chargeSheetOn')}>
          <ExitDate value={chargeOn} onChange={setChargeOn} today={heldOn} />
        </Field>
      )}
      <div>
        <Button
          disabled={!ready}
          loading={busy}
          data-testid="enquiry-save"
          onClick={() => void submit()}
        >
          {t('save')}
        </Button>
      </div>
    </div>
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
    unknown: 'warning',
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
  const decide = trpc.offboarding.absence.decidePay.useMutation();
  const withdraw = trpc.offboarding.absence.withdrawPay.useMutation();
  const [asking, setAsking] = useState<{
    month: string;
    choice: 'pay_worked' | 'leave_out';
  } | null>(null);
  return (
    <Card data-testid="pay-months">
      <CardHeader title={t('title')} subtitle={t('subtitle')} />
      <OwedMonths owed={view.owed} />
      <ul>
        {view.payMonths.map((m) => {
          const waiting = m.waiting;
          return (
            <Row
              key={m.month}
              testId="pay-month"
              actions={
                <>
                  <Badge tone={m.choice ? 'accent' : 'warning'}>
                    {m.choice ? t(`choice.${m.choice}`) : t('notChosen')}
                  </Badge>
                  {waiting && (waiting.mine || waiting.sentBack) && view.can.askPay && (
                    <Button
                      size="sm"
                      loading={withdraw.isPending}
                      onClick={() =>
                        withdraw.mutate(
                          { choiceId: waiting.id },
                          { onSuccess: () => done(t('withdrawn')), onError: fail },
                        )
                      }
                    >
                      {t('withdraw')}
                    </Button>
                  )}
                  {waiting &&
                    !waiting.mine &&
                    !waiting.sentBack &&
                    view.can.approvePay &&
                    (['approve', 'reject'] as const).map((action) => (
                      <Button
                        key={action}
                        size="sm"
                        variant={action === 'approve' ? 'primary' : 'secondary'}
                        data-testid={`pay-${action}-${m.month}`}
                        loading={decide.isPending && decide.variables?.action === action}
                        onClick={() =>
                          decide.mutate(
                            { choiceId: waiting.id, action },
                            { onSuccess: () => done(t('decided')), onError: fail },
                          )
                        }
                      >
                        {t(action)}
                      </Button>
                    ))}
                  {!waiting && view.can.askPay && (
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
              {waiting && (
                <p className="text-callout">
                  {t(waiting.sentBack ? 'sentBack' : 'waiting', {
                    choice: t(`choice.${waiting.choice}`),
                    reason: waiting.reason,
                  })}
                </p>
              )}
            </Row>
          );
        })}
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
