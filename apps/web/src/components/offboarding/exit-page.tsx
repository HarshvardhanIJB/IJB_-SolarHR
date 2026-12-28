'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  CardHeader,
  Checkbox,
  Field,
  Input,
  Page,
  PageHeader,
  PageSkeleton,
  Select,
  Textarea,
  Timeline,
  toast,
  formatMoney,
} from '@solarhr/ui';
import type { ClearanceExitView, ExitView } from '@solarhr/module-offboarding';
import type { Release } from '@solarhr/module-offboarding/pure';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type ReactNode } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { ReasonDialog } from '../joining/reason-dialog';
import { SHORT_REASON_MIN } from '../org/reason-dialog';
import { SignBox } from '../joining/sign-box';
import { NoOtherApprover } from '../records/no-other-approver';
import { openLink, Row, useNs } from '../records/shared';
import { InterviewForm } from './interview-form';
import { EnquiryFacts } from './enquiry-facts';
import { ReleaseField } from './release-field';
import {
  blockText,
  day,
  ExitDate,
  deadlineTone,
  itemTone,
  stageTone,
  useExitError,
  useExitFail,
} from './shared';

/** One exit case: the record HR, approvers and the departments clearing it work from. */
export function ExitPage({ caseId }: { caseId: string }) {
  const t = useNs('offboarding.case');
  const tr = useNs('offboarding.reason');
  const ts = useNs('offboarding.stage');
  const errorText = useExitError();
  const query = trpc.offboarding.get.useQuery({ caseId }, { retry: false });
  if (query.isLoadingError)
    return (
      <Page width="reading">
        <LoadError query={query} title={errorText(query.error)} />
      </Page>
    );
  if (!query.data) return <PageSkeleton kind="record" label={t('back')} />;
  const v = query.data;
  // A refresh that failed keeps the case on screen, with the error above it.
  const failed = query.isError ? <LoadError query={query} title={errorText(query.error)} /> : null;
  if (v.level === 'clearance') return <ClearanceCase view={v} failed={failed} />;
  const back = '/staff/people/exits';
  return (
    <Page width="reading">
      {failed}
      <PageHeader
        back={{ href: back, label: t('back') }}
        title={v.person.name}
        subtitle={[v.person.title, v.person.department, v.person.code].filter(Boolean).join(' · ')}
        meta={
          <>
            {v.reason && <Badge tone="neutral">{tr(v.reason)}</Badge>}
            <Badge tone={stageTone[v.stage as keyof typeof stageTone]}>{ts(v.stage)}</Badge>
          </>
        }
      />
      {v.approvalRequestId && v.stage === 'pending' && (
        <NoOtherApprover requestId={v.approvalRequestId} />
      )}
      <div className="flex flex-col gap-6">
        {v.reopened && <Reopened view={v} />}
        {v.accessProblem && (
          <AccessProblem
            problem={
              v.accessProblem === 'only_administrator' && v.reason === 'death'
                ? 'died_only_administrator'
                : v.accessProblem
            }
          />
        )}
        {v.onlyAdministrator && <AccessProblem problem="blocks_approval" />}
        {v.setAside && <SetAside view={v} />}
        {v.heldBy.length > 0 && <Held view={v} />}
        {v.absence && <AbsenceFacts view={v} absence={v.absence} />}
        {v.can.decide && <Decide view={v} />}
        {v.can.close && <CloseSentBack view={v} />}
        <Notice view={v} />
        {v.stage === 'proposed' && <Proposal view={v} />}
        {v.settlement && <Settlement view={v} />}
        {v.clearance && <Clearance view={v} />}
        {v.letters && <Letters view={v} />}
        {v.interview && (v.can.readInterview || v.can.recordInterview) && <Interview view={v} />}
        {v.rehire && <Rehire view={v} />}
        {(v.change || v.changeBlock !== 'notApproved') && v.level === 'full' && <Change view={v} />}
        <Trail view={v} />
      </div>
    </Page>
  );
}

type View = ExitView;

/** The clearance desk's page: who is leaving, when, and the desk's own items. */
function ClearanceCase({ view, failed }: { view: ClearanceExitView; failed: ReactNode }) {
  const t = useNs('offboarding.case');
  const tc = useNs('offboarding.clearance');
  const ti = useNs('offboarding.item');
  const fail = useExitFail();
  const refresh = useRefresh();
  const signOff = trpc.offboarding.clearance.signOff.useMutation();
  const [refusing, setRefusing] = useState<string | null>(null);
  return (
    <Page width="reading">
      {failed}
      <PageHeader
        back={{ href: '/staff/people/exits/clearance', label: t('back') }}
        title={view.person.name}
        subtitle={[view.person.title, view.person.department, view.person.code]
          .filter(Boolean)
          .join(' · ')}
      />
      <Card data-testid="clearance">
        <CardHeader title={tc('title')} subtitle={t('leavingOn', { date: day(view.lastDay) })} />
        <ul>
          {view.items.map((item) => (
            <Row
              key={item.id}
              testId="clearance-item"
              actions={
                <>
                  <Badge tone={itemTone[item.status as keyof typeof itemTone]}>
                    {ti(item.status)}
                  </Badge>
                  {item.canSignOff && item.status !== 'cleared' && (
                    <Button
                      size="sm"
                      loading={signOff.isPending && signOff.variables?.itemId === item.id}
                      onClick={() =>
                        signOff.mutate(
                          { itemId: item.id, status: 'cleared' },
                          { onSuccess: refresh, onError: fail },
                        )
                      }
                    >
                      {tc('clear')}
                    </Button>
                  )}
                  {item.canSignOff && item.status === 'pending' && (
                    <Button size="sm" onClick={() => setRefusing(item.id)}>
                      {tc('notClear')}
                    </Button>
                  )}
                </>
              }
            >
              <p className="text-body">
                {item.department}: {item.label}
              </p>
              {(item.decidedBy || item.note) && (
                <p className="text-callout text-text-2">
                  {[item.decidedBy, item.note].filter(Boolean).join(' · ')}
                </p>
              )}
            </Row>
          ))}
        </ul>
      </Card>
      <ReasonDialog
        open={refusing !== null}
        onOpenChange={(o) => !o && setRefusing(null)}
        title={tc('notClearTitle')}
        label={tc('note')}
        confirm={tc('notClear')}
        minLength={SHORT_REASON_MIN}
        loading={signOff.isPending}
        onConfirm={(note) =>
          refusing &&
          signOff.mutate(
            { itemId: refusing, status: 'not_cleared', note },
            { onSuccess: () => (setRefusing(null), refresh()), onError: fail },
          )
        }
      />
    </Page>
  );
}

function useRefresh() {
  const utils = trpc.useUtils();
  return () => {
    void utils.offboarding.invalidate();
    void utils.home.invalidate();
    void utils.approvals.invalidate();
  };
}

/** What the account change could not do or left alone, or why approval is blocked. */
function AccessProblem({ problem }: { problem: string }) {
  const t = useNs('offboarding.access');
  return (
    <div data-testid="access-problem">
      <Banner tone="warning" title={t(`${problem}.title`)}>
        {t(`${problem}.body`)}
      </Banner>
    </div>
  );
}

/** The employment this exit ended is open again: said plainly, with the one action that follows. */
function Reopened({ view }: { view: View }) {
  const t = useNs('offboarding.reopened');
  const fail = useExitFail();
  const refresh = useRefresh();
  const restore = trpc.offboarding.restoreAccess.useMutation();
  const [asking, setAsking] = useState(false);
  const r = view.reopened!;
  return (
    <div data-testid="reopened">
      <Banner
        tone="warning"
        title={r.on ? t('titleOn', { date: day(r.on) }) : t('title')}
        action={
          view.can.restoreAccess ? (
            <Button size="sm" onClick={() => setAsking(true)} data-testid="restore-access">
              {t('restore')}
            </Button>
          ) : undefined
        }
      >
        {r.accessState === 'staff' ? t('staffAccess') : t('formerAccess')}
      </Banner>
      <ReasonDialog
        open={asking}
        onOpenChange={setAsking}
        title={t('restore')}
        description={t('restoreBody')}
        label={t('reason')}
        confirm={t('restore')}
        loading={restore.isPending}
        onConfirm={(reason) =>
          restore.mutate(
            { caseId: view.id, reason },
            {
              onSuccess: () => {
                setAsking(false);
                toast({ title: t('restored'), tone: 'positive' });
                refresh();
              },
              onError: fail,
            },
          )
        }
      />
    </div>
  );
}

/** A request that stepped aside for the person's resignation, and what HR can do with it. */
function SetAside({ view }: { view: View }) {
  const t = useNs('offboarding.setAside');
  const fail = useExitFail();
  const refresh = useRefresh();
  const withdraw = trpc.offboarding.withdraw.useMutation();
  const [asking, setAsking] = useState<'resume' | 'withdraw' | null>(null);
  const aside = view.setAside!;
  const ended = ['withdrawn', 'rejected'].includes(aside.resignationStage);
  return (
    <div data-testid="set-aside">
      <Banner
        tone="warning"
        title={t('title', { date: day(aside.on) })}
        action={
          view.can.resume || view.can.withdraw ? (
            <div className="flex flex-wrap gap-2">
              {view.can.resume && (
                <Button size="sm" onClick={() => setAsking('resume')}>
                  {t('resume')}
                </Button>
              )}
              {view.can.withdraw && (
                <Button size="sm" onClick={() => setAsking('withdraw')}>
                  {t('withdraw')}
                </Button>
              )}
            </div>
          ) : undefined
        }
      >
        {ended ? t('ended') : t('live')}{' '}
        <Link href={`/staff/people/exits/${aside.byCaseId}`} className="underline">
          {t('open')}
        </Link>
      </Banner>
      {asking === 'resume' && <ResumeDialog view={view} onClose={() => setAsking(null)} />}
      <ReasonDialog
        open={asking === 'withdraw'}
        onOpenChange={(o) => !o && setAsking(null)}
        title={t('withdrawTitle')}
        description={t('withdrawBody')}
        label={t('reason')}
        confirm={t('withdraw')}
        minLength={SHORT_REASON_MIN}
        loading={withdraw.isPending}
        onConfirm={(reason) =>
          withdraw.mutate(
            { caseId: view.id, reason },
            {
              onSuccess: () => {
                setAsking(null);
                toast({ title: t('withdrawn'), tone: 'positive' });
                refresh();
              },
              onError: fail,
            },
          )
        }
      />
    </div>
  );
}

/** Taking a request up again: the last day confirmed or typed anew, any release, and why. */
function ResumeDialog({ view, onClose }: { view: View; onClose: () => void }) {
  const t = useNs('offboarding.setAside');
  const td = useNs('offboarding.decide');
  const fail = useExitFail();
  const refresh = useRefresh();
  const resume = trpc.offboarding.resume.useMutation();
  const [lastDay, setLastDay] = useState(view.notice.lastDay);
  const [release, setRelease] = useState<Release>(view.release?.kind ?? 'none');
  const [releaseReason, setReleaseReason] = useState(view.release?.reason ?? '');
  const short = view.notice.requiredDays > 0 && lastDay < view.notice.ends;
  return (
    <ReasonDialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={t('resume')}
      description={t('resumeBody')}
      label={t('reason')}
      confirm={t('resume')}
      minLength={SHORT_REASON_MIN}
      loading={resume.isPending}
      extra={
        <>
          <Field label={td('lastDay')}>
            <ExitDate
              value={lastDay}
              onChange={setLastDay}
              today={view.today}
              testId="resume-last-day"
            />
          </Field>
          {short && (
            <>
              <ReleaseField
                reason={view.reason!}
                lastDay={lastDay}
                value={release}
                onChange={setRelease}
                label={td('release')}
              />
              {release !== 'none' && (
                <Field label={td('releaseReason')}>
                  <Input
                    value={releaseReason}
                    onChange={(e) => setReleaseReason(e.target.value)}
                    maxLength={300}
                    data-testid="resume-release-reason"
                  />
                </Field>
              )}
            </>
          )}
        </>
      }
      onConfirm={(reason) =>
        resume.mutate(
          {
            caseId: view.id,
            reason,
            lastDay,
            release: short ? release : 'none',
            releaseReason: short && release !== 'none' ? releaseReason : null,
          },
          {
            onSuccess: () => {
              onClose();
              toast({ title: t('resumed'), tone: 'positive' });
              refresh();
            },
            onError: fail,
          },
        )
      }
    />
  );
}

/** On a resignation: what is set aside for it, which its last approval waits for. */
function Held({ view }: { view: View }) {
  const t = useNs('offboarding.setAside');
  const tr = useNs('offboarding.reason');
  return (
    <div data-testid="held-by">
      <Banner tone="warning" title={t('heldTitle')}>
        {t('heldBody')}{' '}
        {view.heldBy.map((h) => (
          <Link key={h.id} href={`/staff/people/exits/${h.id}`} className="mr-2 underline">
            {t('heldOpen', { kind: tr(h.reason) })}
          </Link>
        ))}
      </Banner>
    </div>
  );
}

/** A resignation left sent back: HR may close it, with a reason its person reads. */
function CloseSentBack({ view }: { view: View }) {
  const t = useNs('offboarding.close');
  const fail = useExitFail();
  const refresh = useRefresh();
  const close = trpc.offboarding.close.useMutation();
  const [asking, setAsking] = useState(false);
  return (
    <div data-testid="close-sent-back">
      <Button onClick={() => setAsking(true)}>{t('action')}</Button>
      <ReasonDialog
        open={asking}
        onOpenChange={setAsking}
        title={t('title')}
        description={t('body')}
        label={t('reason')}
        confirm={t('action')}
        minLength={SHORT_REASON_MIN}
        loading={close.isPending}
        onConfirm={(reason) =>
          close.mutate(
            { caseId: view.id, reason },
            {
              onSuccess: () => {
                setAsking(false);
                toast({ title: t('done'), tone: 'positive' });
                refresh();
              },
              onError: fail,
            },
          )
        }
      />
    </div>
  );
}

function Decide({ view }: { view: View }) {
  const t = useNs('offboarding.decide');
  const fail = useExitFail();
  const refresh = useRefresh();
  const decide = trpc.offboarding.decide.useMutation();
  const [lastDay, setLastDay] = useState(view.notice.lastDay);
  const [release, setRelease] = useState<Release>(view.release?.kind ?? 'none');
  const [releaseReason, setReleaseReason] = useState(view.release?.reason ?? '');
  const [comment, setComment] = useState('');
  const short = view.notice.requiredDays > 0 && lastDay < view.notice.ends;
  // Counted by attendance, notice can be short whatever the dates say: waiving is offered for it.
  const counted = !!view.absence?.attended;
  const [waive, setWaive] = useState(false);
  const waiving = counted && waive;
  const run = (action: 'approve' | 'reject' | 'send_back') =>
    decide.mutate(
      {
        caseId: view.id,
        action,
        comment: comment.trim() || null,
        // The count of notice served shown above is what is being approved.
        ...(action === 'approve' && view.absence?.attended
          ? { noticeServedSeen: view.absence.attended.served }
          : {}),
        ...(action === 'approve' && view.can.setLastDay
          ? {
              lastDay,
              release: waiving ? 'waiver' : short ? release : 'none',
              releaseReason: waiving || (short && release !== 'none') ? releaseReason : null,
            }
          : {}),
      },
      {
        onSuccess: () => {
          toast({ title: t(`done_${action}`), tone: 'positive' });
          refresh();
        },
        onError: fail,
      },
    );
  return (
    <Card data-testid="decide">
      <CardHeader title={view.waitingOn ?? t('title')} subtitle={t('subtitle')} />
      <div className="flex flex-col gap-4">
        {view.can.setLastDay && (
          <>
            <Field label={t('lastDay')} hint={t('lastDayHint', { date: day(view.notice.ends) })}>
              <ExitDate
                value={lastDay}
                onChange={setLastDay}
                today={view.today}
                testId="approve-last-day"
              />
            </Field>
            {counted && (
              <>
                <Checkbox
                  label={t('waiveCounted')}
                  description={t('waiveCountedHint')}
                  checked={waive}
                  onCheckedChange={(v) => setWaive(v === true)}
                />
                {waive && (
                  <Field label={t('releaseReason')}>
                    <Input
                      value={releaseReason}
                      onChange={(e) => setReleaseReason(e.target.value)}
                      maxLength={300}
                    />
                  </Field>
                )}
              </>
            )}
            {short && !waiving && (
              <>
                <ReleaseField
                  reason={view.reason!}
                  lastDay={lastDay}
                  value={release}
                  onChange={setRelease}
                  label={t('release')}
                />
                {release !== 'none' && (
                  <Field label={t('releaseReason')}>
                    <Input
                      value={releaseReason}
                      onChange={(e) => setReleaseReason(e.target.value)}
                      maxLength={300}
                      data-testid="approve-release-reason"
                    />
                  </Field>
                )}
              </>
            )}
          </>
        )}
        <Field label={t('comment')} hint={t('commentHint')}>
          <Textarea value={comment} onChange={(e) => setComment(e.target.value)} maxLength={1000} />
        </Field>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="primary"
            loading={decide.isPending && decide.variables?.action === 'approve'}
            disabled={
              view.can.setLastDay &&
              (waiving
                ? releaseReason.trim().length < 3
                : short && (release === 'none' || releaseReason.trim().length < 3))
            }
            onClick={() => run('approve')}
            data-testid="approve-exit"
          >
            {view.can.setLastDay || view.absence?.unserved ? t('approve') : t('accept')}
          </Button>
          <Button
            disabled={!comment.trim()}
            loading={decide.isPending && decide.variables?.action === 'send_back'}
            onClick={() => run('send_back')}
          >
            {t('sendBack')}
          </Button>
          <Button
            variant="destructive"
            disabled={!comment.trim()}
            loading={decide.isPending && decide.variables?.action === 'reject'}
            onClick={() => run('reject')}
          >
            {t('reject')}
          </Button>
        </div>
      </div>
    </Card>
  );
}

/**
 * What the approver reads before deciding an exit that came from an absence: notice is as the
 * company's absence policy has it, with no release to give here.
 */
function AbsenceFacts({ view, absence }: { view: View; absence: NonNullable<View['absence']> }) {
  const t = useNs('offboarding.exitAbsence');
  const tr = useNs('offboarding.absenceReplies');
  const unserved = absence.unserved;
  return (
    <Card data-testid="exit-absence">
      <CardHeader
        title={t('title')}
        subtitle={t('subtitle', { date: day(absence.lastAttendedOn) })}
      />
      <div className="flex flex-col gap-3">
        {absence.lastDayReason && (
          <p className="text-body">{t('lastDayWhy', { reason: absence.lastDayReason })}</p>
        )}
        {unserved && (
          <p className="text-body" data-testid="notice-treatment">
            {!unserved.recover
              ? t('notRecovered', { days: unserved.days })
              : unserved.amountHidden
                ? t('recoveredHidden', { days: unserved.days })
                : unserved.amount === null
                  ? t('recoveredUnknown', { days: unserved.days })
                  : t('recovered', {
                      days: unserved.days,
                      amount: formatMoney(BigInt(unserved.amount)),
                    })}
          </p>
        )}
        {unserved?.gratuityForfeited && <p className="text-body">{t('gratuityForfeited')}</p>}
        {absence.attended && (
          <p className="text-body">
            {t('attended', {
              served: absence.attended.served,
              absent: absence.attended.absent,
              toCome: absence.attended.toCome,
            })}
          </p>
        )}
        {absence.attended && absence.attended.unknown.length > 0 && (
          <Banner
            tone="warning"
            title={t('unknownDays', {
              days: absence.attended.unknown.map((d) => day(d)).join(', '),
            })}
          />
        )}
        {absence.approvedServed !== null && (
          <p className="text-body">{t('approvedServed', { served: absence.approvedServed })}</p>
        )}
        {absence.enquiry && (
          <div data-testid="exit-enquiry">
            <p className="text-headline">{t('enquiry')}</p>
            <EnquiryFacts record={absence.enquiry} />
          </div>
        )}
        <div>
          <p className="text-headline">{t('replies')}</p>
          {absence.replies.length === 0 ? (
            <p className="text-callout text-text-2">{tr('none')}</p>
          ) : (
            <ul>
              {absence.replies.map((r, i) => (
                <Row key={i} testId="exit-reply">
                  <p className="text-callout text-text-2">
                    {tr(`way.${r.way}`, { date: day(r.receivedOn) })}
                    {r.cited ? ` · ${t('cited')}` : ''}
                  </p>
                  <p className="text-body whitespace-pre-wrap">{r.text}</p>
                </Row>
              ))}
            </ul>
          )}
        </div>
        <Link
          href={`/staff/people/exits/absence/${absence.caseId}`}
          className="text-callout underline"
        >
          {t('openCase', { name: view.person.name })}
        </Link>
      </div>
    </Card>
  );
}

function Fact({ label, value, testId }: { label: string; value: string; testId?: string }) {
  return (
    <div className="grid gap-1 border-b border-border py-3 last:border-b-0 sm:grid-cols-[12rem_minmax(0,1fr)]">
      <dt className="text-callout text-text-2">{label}</dt>
      <dd className="text-body tabular-nums" data-testid={testId}>
        {value}
      </dd>
    </div>
  );
}

function Notice({ view }: { view: View }) {
  const t = useNs('offboarding.notice');
  const tl = useNs('offboarding.release');
  const fail = useExitFail();
  const refresh = useRefresh();
  const withdraw = trpc.offboarding.withdraw.useMutation();
  const n = view.notice;
  return (
    <Card>
      <CardHeader title={t('title')} />
      <dl className="flex flex-col">
        <Fact
          label={t('raised')}
          value={`${day(view.raisedOn)}${view.raisedBy ? ` · ${view.raisedBy}` : ''}`}
        />
        {n.requiredDays > 0 && <Fact label={t('start')} value={day(n.start)} />}
        {n.requiredDays > 0 && (
          <Fact label={t('required')} value={t('days', { count: n.requiredDays })} />
        )}
        {n.requiredDays > 0 && <Fact label={t('ends')} value={day(n.ends)} />}
        <Fact
          label={n.approved ? t('lastDayApproved') : t('lastDayAsked')}
          value={day(n.lastDay)}
          testId="last-day"
        />
        {n.requiredDays > 0 && (
          <Fact label={t('shortfall')} value={t('days', { count: n.shortfallDays })} />
        )}
        {n.unknownDays > 0 && (
          <Fact label={t('unknown')} value={t('days', { count: n.unknownDays })} />
        )}
        {view.release && (
          <Fact
            label={t('release')}
            value={`${tl(view.release.kind)}${view.release.reason ? `: ${view.release.reason}` : ''}`}
          />
        )}
      </dl>
      {view.note && (
        <p className="mt-4 whitespace-pre-line text-body" data-testid="exit-note">
          {view.note}
        </p>
      )}
      {view.can.withdraw && view.stage !== 'set_aside' && (
        <div className="mt-4">
          <Button
            loading={withdraw.isPending}
            onClick={() =>
              withdraw.mutate({ caseId: view.id }, { onSuccess: refresh, onError: fail })
            }
          >
            {t('withdraw')}
          </Button>
        </div>
      )}
    </Card>
  );
}

function Proposal({ view }: { view: View }) {
  const t = useNs('offboarding.proposal');
  const fail = useExitFail();
  const refresh = useRefresh();
  const dismiss = trpc.offboarding.dismiss.useMutation();
  const [dismissing, setDismissing] = useState(false);
  return (
    <Card>
      <CardHeader title={t('title')} subtitle={t('subtitle')} />
      <div className="flex flex-wrap gap-2">
        {view.can.raiseProposal && (
          <Button asChild variant="primary">
            <Link
              href={`/staff/people/exits/new?proposal=${view.id}&person=${view.person.id}&reason=${view.reason ?? ''}&last=${view.notice.lastDay}`}
            >
              {t('raise')}
            </Link>
          </Button>
        )}
        {view.can.dismiss && <Button onClick={() => setDismissing(true)}>{t('dismiss')}</Button>}
      </div>
      <ReasonDialog
        open={dismissing}
        onOpenChange={setDismissing}
        title={t('dismissTitle')}
        label={t('reason')}
        confirm={t('dismiss')}
        minLength={SHORT_REASON_MIN}
        loading={dismiss.isPending}
        onConfirm={(reason) =>
          dismiss.mutate(
            { caseId: view.id, reason },
            { onSuccess: () => (setDismissing(false), refresh()), onError: fail },
          )
        }
      />
    </Card>
  );
}

function Settlement({ view }: { view: View }) {
  const t = useNs('offboarding.settlement');
  const td = useNs('offboarding.deadline');
  const tss = useNs('offboarding.settlementStatus');
  const te = useNs('offboarding.errors');
  const fail = useExitFail();
  const refresh = useRefresh();
  const open = trpc.offboarding.settlement.open.useMutation();
  const s = view.settlement!;
  return (
    <Card data-testid="settlement">
      <CardHeader title={t('title')} />
      {[...new Set(s.lateRecoveries.map((l) => l.approvedOn))].map((on) => (
        <Banner key={on} tone="warning" title={t('lateTitle', { date: day(on) })} className="mb-4">
          {t('lateBody')}
        </Banner>
      ))}
      {s.waitingOnClearance && (
        <Banner tone="warning" title={t('waitingTitle')} className="mb-4">
          {t('waitingBody')}
        </Banner>
      )}
      {s.id ? (
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="accent">{tss.has(s.status ?? '') ? tss(s.status!) : s.status}</Badge>
          <Badge tone={deadlineTone[s.deadline]}>{td(s.deadline)}</Badge>
          {s.dueOn && (
            <span className="text-callout text-text-2">{t('dueOn', { date: day(s.dueOn) })}</span>
          )}
          <Button asChild size="sm">
            <Link href={`/staff/payroll/settlements/${s.id}`}>{t('open')}</Link>
          </Button>
        </div>
      ) : (
        <>
          <Banner tone="negative" title={t('notOpened')}>
            {blockText(te, s.problem)}
          </Banner>
          {view.can.openSettlement && (
            <Button
              className="mt-4"
              loading={open.isPending}
              onClick={() =>
                open.mutate({ caseId: view.id }, { onSuccess: refresh, onError: fail })
              }
            >
              {t('openAgain')}
            </Button>
          )}
        </>
      )}
    </Card>
  );
}

function Clearance({ view }: { view: View }) {
  const t = useNs('offboarding.clearance');
  const ti = useNs('offboarding.item');
  const fail = useExitFail();
  const refresh = useRefresh();
  const signOff = trpc.offboarding.clearance.signOff.useMutation();
  const override = trpc.offboarding.clearance.override.useMutation();
  const openAssets = trpc.offboarding.clearance.assets.useMutation();
  const router = useRouter();
  const [refusing, setRefusing] = useState<string | null>(null);
  const [overriding, setOverriding] = useState(false);
  const c = view.clearance!;
  return (
    <Card data-testid="clearance">
      <CardHeader
        title={t('title')}
        subtitle={c.complete ? t('complete') : t('pending', { count: c.pending + c.notCleared })}
      />
      <ul>
        <Row
          testId="clearance-assets"
          actions={
            <Badge tone={c.assets.cleared ? 'positive' : 'warning'}>
              {c.assets.cleared ? ti('cleared') : ti('pending')}
            </Badge>
          }
        >
          <p className="text-body">{t('assets')}</p>
          <p className="text-callout text-text-2">
            {c.assets.cleared ? t('assetsDone') : t('assetsHeld', { count: c.assets.outstanding })}{' '}
            {view.level !== 'review' && !view.can.openAssetClearance && (
              <Link
                href={`/staff/assets/clearance/${view.person.id}`}
                className="rounded-control text-accent-ink underline"
              >
                {t('assetsLink')}
              </Link>
            )}
          </p>
          {view.can.openAssetClearance && (
            <Button
              size="sm"
              className="mt-2"
              loading={openAssets.isPending}
              data-testid="open-asset-clearance"
              onClick={() =>
                openAssets.mutate(
                  { caseId: view.id },
                  {
                    onSuccess: (r) => router.push(`/staff/assets/clearance/${r.personId}`),
                    onError: fail,
                  },
                )
              }
            >
              {t('assetsOpen')}
            </Button>
          )}
        </Row>
        {c.items.map((item) => (
          <Row
            key={item.id}
            testId="clearance-item"
            actions={
              <>
                <Badge tone={itemTone[item.status as keyof typeof itemTone]}>
                  {ti(item.status)}
                </Badge>
                {item.canSignOff && item.status !== 'cleared' && (
                  <Button
                    size="sm"
                    loading={signOff.isPending && signOff.variables?.itemId === item.id}
                    onClick={() =>
                      signOff.mutate(
                        { itemId: item.id, status: 'cleared' },
                        { onSuccess: refresh, onError: fail },
                      )
                    }
                  >
                    {t('clear')}
                  </Button>
                )}
                {item.canSignOff && item.status === 'pending' && (
                  <Button size="sm" onClick={() => setRefusing(item.id)}>
                    {t('notClear')}
                  </Button>
                )}
              </>
            }
          >
            <p className="text-body">
              {item.department}: {item.label}
            </p>
            {(item.decidedBy || item.note) && (
              <p className="text-callout text-text-2">
                {[item.decidedBy, item.note].filter(Boolean).join(' · ')}
              </p>
            )}
          </Row>
        ))}
      </ul>
      {c.override && (
        <Banner tone="warning" title={t('overridden')} className="mt-4">
          {[c.override.reason, c.override.by].filter(Boolean).join(' · ')}
        </Banner>
      )}
      {view.can.override && (
        <Button className="mt-4" onClick={() => setOverriding(true)}>
          {t('override')}
        </Button>
      )}
      <ReasonDialog
        open={refusing !== null}
        onOpenChange={(o) => !o && setRefusing(null)}
        title={t('notClearTitle')}
        label={t('note')}
        confirm={t('notClear')}
        minLength={SHORT_REASON_MIN}
        loading={signOff.isPending}
        onConfirm={(note) =>
          refusing &&
          signOff.mutate(
            { itemId: refusing, status: 'not_cleared', note },
            { onSuccess: () => (setRefusing(null), refresh()), onError: fail },
          )
        }
      />
      <ReasonDialog
        open={overriding}
        onOpenChange={setOverriding}
        title={t('overrideTitle')}
        description={t('overrideBody')}
        label={t('reason')}
        confirm={t('override')}
        loading={override.isPending}
        onConfirm={(reason) =>
          override.mutate(
            { caseId: view.id, reason },
            { onSuccess: () => (setOverriding(false), refresh()), onError: fail },
          )
        }
      />
    </Card>
  );
}

function Letters({ view }: { view: View }) {
  const t = useNs('offboarding.letters');
  const tk = useNs('offboarding.letterKind');
  const tst = useNs('offboarding.letterStatus');
  const te = useNs('offboarding.errors');
  const fail = useExitFail();
  const refresh = useRefresh();
  const l = view.letters!;
  const signers = trpc.offboarding.letters.signatories.useQuery(
    { caseId: view.id },
    { enabled: view.can.prepareLetters, retry: false },
  );
  const prepare = trpc.offboarding.letters.prepare.useMutation();
  const sign = trpc.offboarding.letters.sign.useMutation();
  const link = trpc.offboarding.letters.link.useMutation();
  const [signer, setSigner] = useState('');
  const [signing, setSigning] = useState<string | null>(null);
  // Two letters after abandonment are not the relieving pair the card otherwise describes.
  const abandoned = l.offered.includes('termination');
  const missing = l.offered.filter((k) => !l.list.some((x) => x.kind === k));
  const blocked = missing.map((k) => l.blocks[k]).find(Boolean) ?? null;
  return (
    <Card data-testid="letters">
      <CardHeader title={t('title')} subtitle={t(abandoned ? 'subtitleAbandoned' : 'subtitle')} />
      {l.list.length > 0 && (
        <ul>
          {l.list.map((letter) => (
            <Row
              key={letter.id}
              testId="letter"
              actions={
                <>
                  <Badge tone={letter.status === 'signed' ? 'positive' : 'neutral'}>
                    {tst(letter.status)}
                  </Badge>
                  {letter.status !== 'queued' && letter.status !== 'waiting_for_template' && (
                    <Button
                      size="sm"
                      loading={link.isPending && link.variables?.letterId === letter.id}
                      onClick={() =>
                        link.mutate({ letterId: letter.id }, { onSuccess: openLink, onError: fail })
                      }
                    >
                      {t('open')}
                    </Button>
                  )}
                  {letter.canSign && (
                    <Button size="sm" onClick={() => setSigning(letter.id)}>
                      {t('sign')}
                    </Button>
                  )}
                </>
              }
            >
              <p className="text-body">{tk(letter.kind)}</p>
              {letter.signer && (
                <p className="text-callout text-text-2">{t('signer', { name: letter.signer })}</p>
              )}
            </Row>
          ))}
        </ul>
      )}
      {signing && (
        <div className="mt-4">
          <SignBox
            testId="letter-sign"
            busy={sign.isPending}
            onSign={(signature) =>
              sign.mutate(
                {
                  letterId: signing,
                  method: signature.method,
                  typedName: signature.typedName ?? null,
                  drawnPng: signature.drawnPng ?? null,
                },
                {
                  onSuccess: () => {
                    setSigning(null);
                    toast({ title: t('signed'), tone: 'positive' });
                    refresh();
                  },
                  onError: fail,
                },
              )
            }
          />
        </div>
      )}
      {missing.length > 0 && view.can.prepareLetters && (
        <div className="mt-4 flex flex-col gap-3">
          {signers.isError && <LoadError query={signers} />}
          {signers.isLoadingError ? null : blocked ? (
            <p className="text-callout text-text-2" data-testid="letters-blocked">
              {blockText(te, blocked)}
            </p>
          ) : (
            <>
              <Field label={t('signatory')} hint={t('signatoryHint')}>
                <Select
                  value={signer}
                  onValueChange={setSigner}
                  placeholder={t('choose')}
                  options={(signers.data ?? []).map((x) => ({ value: x.userId, label: x.name }))}
                  aria-label={t('signatory')}
                />
              </Field>
              <div>
                <Button
                  variant="primary"
                  disabled={!signer}
                  loading={prepare.isPending}
                  onClick={() =>
                    prepare.mutate(
                      { caseId: view.id, signerUserId: signer },
                      {
                        onSuccess: () => {
                          toast({ title: t('prepared'), tone: 'positive' });
                          refresh();
                        },
                        onError: fail,
                      },
                    )
                  }
                  data-testid="prepare-letters"
                >
                  {t('prepare')}
                </Button>
              </div>
            </>
          )}
        </div>
      )}
    </Card>
  );
}

function Interview({ view }: { view: View }) {
  const t = useNs('offboarding.interview');
  const [reading, setReading] = useState(false);
  const query = trpc.offboarding.interview.get.useQuery(
    { caseId: view.id },
    { enabled: reading || (view.can.recordInterview && !view.interview!.answered), retry: false },
  );
  return (
    <Card data-testid="interview">
      <CardHeader
        title={t('title')}
        subtitle={view.interview!.answered ? t('answered') : t('notAnswered')}
      />
      {view.interview!.answered && view.can.readInterview && !reading && (
        <Button onClick={() => setReading(true)}>{t('read')}</Button>
      )}
      {query.isError && <LoadError query={query} />}
      {reading && query.data?.answers && (
        <dl className="flex flex-col" data-testid="interview-answers">
          {query.data.onBehalf && <p className="mb-2 text-callout text-text-2">{t('onBehalf')}</p>}
          {query.data.questions.map((q) => (
            <Fact key={q.key} label={q.text} value={query.data!.answers![q.key] ?? '—'} />
          ))}
        </dl>
      )}
      {!view.interview!.answered && query.data?.can.record && (
        <InterviewForm caseId={view.id} questions={query.data.questions} onBehalf />
      )}
    </Card>
  );
}

function Rehire({ view }: { view: View }) {
  const t = useNs('offboarding.rehire');
  const fail = useExitFail();
  const refresh = useRefresh();
  const save = trpc.offboarding.rehire.useMutation();
  const [status, setStatus] = useState(view.rehire!.status ?? '');
  const [reason, setReason] = useState(view.rehire!.reason ?? '');
  return (
    <Card data-testid="rehire">
      <CardHeader title={t('title')} subtitle={t('subtitle')} />
      {view.can.rehire ? (
        <div className="flex flex-col gap-3">
          <Field label={t('status')}>
            <Select
              value={status}
              onValueChange={setStatus}
              placeholder={t('choose')}
              options={(['eligible', 'not_eligible', 'conditional'] as const).map((x) => ({
                value: x,
                label: t(x),
              }))}
              aria-label={t('status')}
            />
          </Field>
          <Field label={t('reason')}>
            <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
          </Field>
          <div>
            <Button
              disabled={!status || reason.trim().length < 3}
              loading={save.isPending}
              onClick={() =>
                save.mutate(
                  { caseId: view.id, status: status as 'eligible', reason },
                  {
                    onSuccess: () => {
                      toast({ title: t('saved'), tone: 'positive' });
                      refresh();
                    },
                    onError: fail,
                  },
                )
              }
            >
              {t('save')}
            </Button>
          </div>
        </div>
      ) : (
        <p className="text-body">
          {view.rehire!.status
            ? `${t(view.rehire!.status)} · ${view.rehire!.reason ?? ''}`
            : t('none')}
        </p>
      )}
    </Card>
  );
}

function Change({ view }: { view: View }) {
  const t = useNs('offboarding.change');
  const te = useNs('offboarding.errors');
  const fail = useExitFail();
  const refresh = useRefresh();
  const request = trpc.offboarding.change.request.useMutation();
  const [kind, setKind] = useState<'withdraw' | 'change_date' | ''>('');
  const [newLastDay, setNewLastDay] = useState(view.notice.lastDay);
  const [release, setRelease] = useState<Release>('none');
  const [releaseReason, setReleaseReason] = useState('');
  const [reason, setReason] = useState('');
  const short = view.notice.requiredDays > 0 && newLastDay < view.notice.ends;
  return (
    <Card data-testid="change">
      <CardHeader title={t('title')} subtitle={t('subtitle')} />
      {view.change ? (
        <Banner
          tone="info"
          title={t(view.change.kind === 'withdraw' ? 'pendingWithdraw' : 'pendingDate')}
        >
          {[view.change.newLastDay ? day(view.change.newLastDay) : null, view.change.reason]
            .filter(Boolean)
            .join(' · ')}
        </Banner>
      ) : view.changeBlock ? (
        <p className="text-callout text-text-2" data-testid="change-blocked">
          {blockText(te, view.changeBlock)}{' '}
          {view.changeBlock === 'settlementMoved' && view.settlement?.id && (
            <Link
              href={`/staff/payroll/settlements/${view.settlement.id}`}
              className="rounded-control text-accent-ink underline"
            >
              {t('openSettlement')}
            </Link>
          )}
        </p>
      ) : view.can.requestChange ? (
        <div className="flex flex-col gap-3">
          <Field label={t('kind')}>
            <Select
              value={kind}
              onValueChange={(x) => setKind(x as 'withdraw' | 'change_date')}
              placeholder={t('choose')}
              options={[
                { value: 'change_date', label: t('change_date') },
                { value: 'withdraw', label: t('withdraw') },
              ]}
              aria-label={t('kind')}
            />
          </Field>
          {kind === 'change_date' && (
            <>
              <Field label={t('newLastDay')}>
                <ExitDate
                  value={newLastDay}
                  onChange={setNewLastDay}
                  today={view.today}
                  min={view.today}
                  testId="change-last-day"
                />
              </Field>
              {short && (
                <>
                  <ReleaseField
                    reason={view.reason!}
                    lastDay={newLastDay}
                    value={release}
                    onChange={setRelease}
                    label={t('release')}
                  />
                  {release !== 'none' && (
                    <Field label={t('releaseReason')}>
                      <Input
                        value={releaseReason}
                        onChange={(e) => setReleaseReason(e.target.value)}
                        maxLength={300}
                      />
                    </Field>
                  )}
                </>
              )}
            </>
          )}
          {kind && (
            <>
              <Field label={t('reason')}>
                <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
              </Field>
              <div>
                <Button
                  disabled={reason.trim().length < 3}
                  loading={request.isPending}
                  onClick={() =>
                    request.mutate(
                      {
                        caseId: view.id,
                        kind,
                        reason,
                        ...(kind === 'change_date'
                          ? {
                              newLastDay,
                              release: short ? release : 'none',
                              releaseReason: short && release !== 'none' ? releaseReason : null,
                            }
                          : {}),
                      },
                      {
                        onSuccess: () => {
                          toast({ title: t('sent'), tone: 'positive' });
                          setKind('');
                          refresh();
                        },
                        onError: fail,
                      },
                    )
                  }
                >
                  {t('send')}
                </Button>
              </div>
            </>
          )}
        </div>
      ) : null}
    </Card>
  );
}

function Trail({ view }: { view: View }) {
  const t = useNs('offboarding.trail');
  const when = (iso: string) =>
    new Intl.DateTimeFormat('en-IN', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone: 'Asia/Kolkata',
    }).format(new Date(iso));
  return (
    <Card data-testid="trail">
      <CardHeader title={t('title')} />
      <Timeline
        items={view.trail.map((e, i) => ({
          id: `${i}`,
          title: t.has(e.action) ? t(e.action) : t('other'),
          time: when(e.at),
          dateTime: e.at,
          ...(e.actor ? { actor: e.actor } : {}),
          ...(e.comment ? { body: e.comment } : {}),
        }))}
      />
    </Card>
  );
}
