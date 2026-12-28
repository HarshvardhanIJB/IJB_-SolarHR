'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  CardHeader,
  EmptyState,
  Field,
  Input,
  Page,
  PageHeader,
  PageSkeleton,
  Textarea,
  toast,
} from '@solarhr/ui';
import { noticeEnds } from '@solarhr/module-offboarding/pure';
import type { MyExit } from '@solarhr/module-offboarding';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { ReasonDialog } from '../joining/reason-dialog';
import { SHORT_REASON_MIN } from '../org/reason-dialog';
import { openLink, Row, useNs } from '../records/shared';
import { InterviewForm } from './interview-form';
import { MyNotices } from './my-notices';
import { blockText, day, ExitDate, itemTone, stageTone, useExitError, useExitFail } from './shared';

/**
 * The person's own exit: resign, follow where it stands, withdraw or ask for a new last day, answer
 * the exit interview, and download the signed letters. An exit HR raised shows only once approved.
 */
export function MyExitPage() {
  const t = useNs('offboarding.mine');
  const tr = useNs('offboarding.reason');
  const ts = useNs('offboarding.stage');
  const errorText = useExitError();
  const query = trpc.offboarding.mine.get.useQuery(undefined, { retry: false });
  if (query.isLoadingError)
    return (
      <Page width="reading">
        <LoadError query={query} title={errorText(query.error)} />
      </Page>
    );
  if (!query.data) return <PageSkeleton kind="record" label={t('title')} />;
  const data = query.data;
  return (
    <Page width="reading">
      {/* A refresh that failed keeps the exit on screen, with the error above it. */}
      {query.isError && <LoadError query={query} title={errorText(query.error)} />}
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        meta={
          data.exit && (
            <>
              {data.exit.reason && <Badge tone="neutral">{tr(data.exit.reason)}</Badge>}
              <Badge tone={stageTone[data.exit.stage as keyof typeof stageTone]}>
                {ts(data.exit.stage)}
              </Badge>
            </>
          )
        }
      />
      <div className="flex flex-col gap-6">
        <MyNotices />
        {data.exit ? (
          <Exit data={data} />
        ) : data.canResign && data.noticeDays !== null ? (
          <Resign today={data.today} noticeDays={data.noticeDays} />
        ) : data.canResign ? (
          <Card data-testid="no-notice">
            <EmptyState
              illustration="done"
              title={t('noNoticeTitle')}
              description={t('noNoticeBody')}
            />
          </Card>
        ) : (
          <Card>
            <EmptyState illustration="done" title={t('noneTitle')} description={t('noneBody')} />
          </Card>
        )}
        {data.history.length > 0 && (
          <Card>
            <CardHeader title={t('history')} />
            <ul>
              {data.history.map((h) => (
                <Row
                  key={h.id}
                  testId="exit-history"
                  actions={
                    <Badge tone="neutral">
                      {h.closedReason === null ? ts(h.stage) : t('closedByHr')}
                    </Badge>
                  }
                >
                  {h.reason && <p className="text-body">{tr(h.reason)}</p>}
                  <p className="text-callout text-text-2">{day(h.lastDay)}</p>
                  {h.closedReason !== null && <p className="text-body">{h.closedReason}</p>}
                </Row>
              ))}
            </ul>
          </Card>
        )}
      </div>
    </Page>
  );
}

type Data = MyExit;

function Resign({ today, noticeDays }: { today: string; noticeDays: number }) {
  const t = useNs('offboarding.resign');
  const fail = useExitFail();
  const utils = trpc.useUtils();
  const resign = trpc.offboarding.mine.resign.useMutation();
  const ends = noticeEnds(today, noticeDays);
  const [lastDay, setLastDay] = useState(ends);
  const [note, setNote] = useState('');
  const [releaseReason, setReleaseReason] = useState('');
  const early = noticeDays > 0 && lastDay < ends;
  return (
    <Card data-testid="resign">
      <CardHeader
        title={t('title')}
        subtitle={t('subtitle', { days: noticeDays, date: day(ends) })}
      />
      <div className="flex flex-col gap-4">
        <Field label={t('lastDay')} hint={t('lastDayHint')}>
          <ExitDate
            value={lastDay}
            onChange={setLastDay}
            today={today}
            min={today}
            testId="resign-last-day"
          />
        </Field>
        {early && (
          <Field label={t('earlyReason')} hint={t('earlyHint')}>
            <Input
              value={releaseReason}
              onChange={(e) => setReleaseReason(e.target.value)}
              maxLength={300}
              data-testid="resign-early-reason"
            />
          </Field>
        )}
        <Field label={t('note')} hint={t('noteHint')}>
          <Textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={1000}
            data-testid="resign-note"
          />
        </Field>
        <div>
          <Button
            variant="primary"
            disabled={!lastDay || (early && releaseReason.trim().length < 3)}
            loading={resign.isPending}
            onClick={() =>
              resign.mutate(
                {
                  lastDay,
                  note: note.trim() || undefined,
                  ...(early ? { releaseReason } : {}),
                },
                {
                  onSuccess: () => {
                    toast({ title: t('sent'), tone: 'positive' });
                    void utils.offboarding.invalidate();
                    void utils.home.invalidate();
                  },
                  onError: fail,
                },
              )
            }
            data-testid="resign-send"
          >
            {t('send')}
          </Button>
        </div>
      </div>
    </Card>
  );
}

function Exit({ data }: { data: Data }) {
  const t = useNs('offboarding.mine');
  const ti = useNs('offboarding.item');
  const tk = useNs('offboarding.letterKind');
  const te = useNs('offboarding.errors');
  const fail = useExitFail();
  const utils = trpc.useUtils();
  const refresh = () => {
    void utils.offboarding.invalidate();
    void utils.home.invalidate();
  };
  const exit = data.exit!;
  const withdraw = trpc.offboarding.mine.withdraw.useMutation();
  const change = trpc.offboarding.change.request.useMutation();
  const link = trpc.offboarding.mine.letter.useMutation();
  const interview = trpc.offboarding.mine.interview.useQuery(
    { caseId: exit.id },
    { enabled: exit.can.answerInterview, retry: false },
  );
  const [asking, setAsking] = useState<'withdraw' | 'change_date' | null>(null);
  const [newLastDay, setNewLastDay] = useState(exit.lastDay);
  const ends = exit.noticeEnds;
  const early = ends !== null && newLastDay < ends;
  return (
    <>
      <Card data-testid="my-exit">
        <CardHeader
          title={
            exit.reason === null
              ? t('endsOn')
              : exit.approved
                ? t('lastDayApproved')
                : t('lastDayAsked')
          }
          subtitle={day(exit.lastDay)}
        />
        {exit.waitingOn && (
          <p className="text-callout text-text-2">{t('waitingOn', { step: exit.waitingOn })}</p>
        )}
        {exit.noticeStart === null ? (
          <p className="text-callout text-text-2">{t('hrWillShare')}</p>
        ) : (
          <dl className="mt-2 flex flex-col text-callout">
            <div className="flex gap-2">
              <dt className="text-text-2">{t('noticeStart')}</dt>
              <dd>{day(exit.noticeStart!)}</dd>
            </div>
            <div className="flex gap-2">
              <dt className="text-text-2">{t('noticeEnds')}</dt>
              <dd>{day(exit.noticeEnds!)}</dd>
            </div>
            {exit.shortfallDays > 0 && (
              <div className="flex gap-2">
                <dt className="text-text-2">{t('shortfall')}</dt>
                <dd>{t('days', { count: exit.shortfallDays })}</dd>
              </div>
            )}
          </dl>
        )}
        {exit.change && (
          <Banner
            tone="info"
            className="mt-4"
            title={t(exit.change.kind === 'withdraw' ? 'pendingWithdraw' : 'pendingDate')}
          >
            {exit.change.newLastDay ? day(exit.change.newLastDay) : ''}
          </Banner>
        )}
        <div className="mt-4 flex flex-wrap gap-2">
          {exit.can.withdraw && (
            <Button
              loading={withdraw.isPending}
              onClick={() =>
                withdraw.mutate({ caseId: exit.id }, { onSuccess: refresh, onError: fail })
              }
              data-testid="withdraw-resignation"
            >
              {t('withdraw')}
            </Button>
          )}
          {exit.can.requestChange && (
            <>
              <Button onClick={() => setAsking('change_date')}>{t('askDate')}</Button>
              <Button onClick={() => setAsking('withdraw')}>{t('askWithdraw')}</Button>
            </>
          )}
        </div>
        {exit.approved && exit.changeBlock && exit.changeBlock !== 'notOwn' && !exit.change && (
          <p className="mt-2 text-callout text-text-2">{blockText(te, exit.changeBlock)}</p>
        )}
      </Card>
      {exit.approved && exit.reason !== null && (
        <Card>
          <CardHeader title={t('clearance')} subtitle={t('clearanceHint')} />
          <ul>
            {exit.assetsCleared !== null && (
              <Row
                actions={
                  <Badge tone={exit.assetsCleared ? 'positive' : 'warning'}>
                    {ti(exit.assetsCleared ? 'cleared' : 'pending')}
                  </Badge>
                }
              >
                <p className="text-body">{t('assets')}</p>
              </Row>
            )}
            {exit.clearance.map((c) => (
              <Row
                key={c.department}
                actions={
                  <Badge tone={itemTone[c.status as keyof typeof itemTone]}>{ti(c.status)}</Badge>
                }
              >
                <p className="text-body">
                  {c.department}: {c.label}
                </p>
              </Row>
            ))}
          </ul>
        </Card>
      )}
      {exit.can.answerInterview && interview.isError && <LoadError query={interview} />}
      {exit.can.answerInterview && interview.data && (
        <Card data-testid="my-interview">
          <CardHeader title={t('interview')} subtitle={t('interviewHint')} />
          <InterviewForm caseId={exit.id} questions={interview.data.questions} />
        </Card>
      )}
      {exit.approved && exit.interview && (
        <Card>
          <CardHeader title={t('interview')} subtitle={t('interviewDone')} />
        </Card>
      )}
      {exit.letters.length > 0 && (
        <Card data-testid="my-letters">
          <CardHeader title={t('letters')} />
          <ul>
            {exit.letters.map((l) => (
              <Row
                key={l.id}
                actions={
                  <Button
                    size="sm"
                    loading={link.isPending && link.variables?.letterId === l.id}
                    onClick={() =>
                      link.mutate({ letterId: l.id }, { onSuccess: openLink, onError: fail })
                    }
                    data-testid={`download-${l.kind}`}
                  >
                    {t('download')}
                  </Button>
                }
              >
                <p className="text-body">{tk(l.kind)}</p>
              </Row>
            ))}
          </ul>
        </Card>
      )}
      <ReasonDialog
        open={asking !== null}
        onOpenChange={(o) => !o && setAsking(null)}
        title={asking === 'withdraw' ? t('askWithdraw') : t('askDate')}
        description={t('askHint')}
        label={t('reason')}
        confirm={t('ask')}
        minLength={SHORT_REASON_MIN}
        loading={change.isPending}
        extra={
          asking === 'change_date' ? (
            <Field label={t('newLastDay')} hint={early ? t('earlyHint') : undefined}>
              <ExitDate
                value={newLastDay}
                onChange={setNewLastDay}
                today={data.today}
                min={data.today}
                testId="change-last-day"
              />
            </Field>
          ) : undefined
        }
        onConfirm={(reason) =>
          asking &&
          change.mutate(
            {
              caseId: exit.id,
              kind: asking,
              reason,
              ...(asking === 'change_date'
                ? {
                    newLastDay,
                    release: early ? 'early_release' : 'none',
                    releaseReason: early ? reason : null,
                  }
                : {}),
            },
            {
              onSuccess: () => {
                setAsking(null);
                toast({ title: t('asked'), tone: 'positive' });
                refresh();
              },
              onError: fail,
            },
          )
        }
      />
    </>
  );
}
