'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  Dialog,
  DialogContent,
  Field,
  Page,
  PageHeader,
  Skeleton,
  Textarea,
  toast,
} from '@solarhr/ui';
import { formatHours, weekChanges } from '@solarhr/module-timesheets/pure';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { toDraft } from './draft';
import { STATUS_TONE, useDayLabel, useErrorText, type WeekView } from './hooks';
import { WeekGrid } from './week-grid';

/** One week read by someone else; its approver decides it here. */
export function ReviewWeekPage({ id }: { id: string }) {
  const errorText = useErrorText();
  const t = useTranslations('timesheets.review');
  const week = trpc.timesheets.team.week.useQuery({ id }, { retry: false });
  const day = useDayLabel();
  return (
    <Page>
      <PageHeader
        title={
          week.data
            ? t('title', { name: week.data.personName, from: day.date(week.data.from) })
            : t('back')
        }
        back={{ href: '/staff/timesheets/approvals', label: t('back') }}
        size="medium"
      />
      <div className="mt-6 flex flex-col gap-4">
        {week.isError && <LoadError query={week} title={errorText(week.error)} />}
        {week.isLoadingError ? null : !week.data ? (
          <Skeleton className="h-72" rounded="card" />
        ) : (
          <Review week={week.data} />
        )}
      </div>
    </Page>
  );
}

function Review({ week }: { week: WeekView }) {
  const t = useTranslations('timesheets.review');
  const w = useTranslations('timesheets.week');
  const status = useTranslations('timesheets.status');
  const errorText = useErrorText();
  const day = useDayLabel();
  const utils = trpc.useUtils();
  const [sending, setSending] = useState(false);
  const [refusing, setRefusing] = useState(false);
  const [comment, setComment] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const request = trpc.approvals.request.get.useQuery(
    { id: week.approvalRequestId ?? '' },
    { enabled: week.status === 'submitted' && Boolean(week.approvalRequestId), retry: false },
  );
  const done = async (title: string) => {
    toast({ title, tone: 'positive' });
    setSending(false);
    setRefusing(false);
    await Promise.all([
      utils.timesheets.team.invalidate(),
      utils.approvals.invalidate(),
      utils.timesheets.reports.invalidate(),
    ]);
  };
  const failed = (error: unknown) => setProblem(errorText(error));
  const approve = trpc.approvals.request.approve.useMutation({
    onSuccess: () => done(t('approved')),
    onError: failed,
  });
  const sendBack = trpc.approvals.request.sendBack.useMutation({
    onSuccess: () => done(t('sentBack')),
    onError: failed,
  });

  const reject = trpc.approvals.request.reject.useMutation({
    onSuccess: () => done(t('rejected')),
    onError: failed,
  });

  // After the close nothing can be changed, so the decision is to approve or reject.
  const onlyDecide = week.closed || week.approvalBlocked;
  const draft = toDraft(week);
  const changed = week.approved
    ? weekChanges(
        week.days.map((d) => d.date),
        week.approved,
        week,
      )
    : [];
  const lineName = (line: { projectCode: string; taskId: string | null } | null) => {
    if (!line) return w('break');
    const project = week.projects.find((p) => p.code === line.projectCode);
    const task = project?.tasks.find((x) => x.id === line.taskId);
    const name = project?.name ?? line.projectCode;
    return task ? `${name}: ${task.name}` : name;
  };
  const notes = week.entries.filter((e) => e.note);
  const canDecide = week.status === 'submitted' && request.data?.can.decide === true;

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={STATUS_TONE[week.status]!}>
          <span data-testid="week-status">{status(week.status)}</span>
        </Badge>
        {week.version > 1 ? (
          <span className="text-caption text-text-2">
            {w('version', { version: week.version })}
          </span>
        ) : null}
      </div>
      {week.correctionReason ? (
        <Banner tone="info" title={t('correctionReason', { reason: week.correctionReason })} />
      ) : null}
      <WeekGrid week={week} draft={draft} />
      {changed.length > 0 && week.status !== 'approved' ? (
        <Card padding="md" className="flex flex-col gap-1">
          <h2 className="text-headline">{t('changesTitle')}</h2>
          {changed.map((c) => (
            <p
              key={`${c.date}|${c.line?.projectCode}|${c.line?.taskId}`}
              className="text-callout"
              data-testid="change"
            >
              {t('changeLine', {
                day: day.long(c.date),
                what: lineName(c.line),
                before: c.line ? formatHours(c.before) : String(c.before),
                after: c.line ? formatHours(c.after) : String(c.after),
              })}
            </p>
          ))}
        </Card>
      ) : null}
      {notes.length > 0 ? (
        <Card padding="md" className="flex flex-col gap-1">
          <h2 className="text-headline">{t('notes')}</h2>
          {notes.map((e) => (
            <p key={`${e.date}|${e.projectCode}|${e.taskId}`} className="text-callout">
              <span className="text-text-2">{day.short(e.date)}: </span>
              {e.note}
            </p>
          ))}
        </Card>
      ) : null}
      {canDecide && onlyDecide ? (
        <Banner tone="warning" title={t('closedTitle')}>
          {week.approvalBlocked ? t('blockedText') : t('closedText')}
        </Banner>
      ) : null}
      {problem ? <Banner tone="negative" title={problem} /> : null}
      {canDecide ? (
        <div className="flex flex-wrap justify-end gap-2">
          {onlyDecide ? (
            <Button onClick={() => setRefusing(true)}>{t('reject')}</Button>
          ) : (
            <Button onClick={() => setSending(true)}>{t('sendBack')}</Button>
          )}
          {week.approvalBlocked ? null : (
            <Button
              variant="primary"
              loading={approve.isPending}
              onClick={() => approve.mutate({ id: week.approvalRequestId! })}
            >
              {t('approve')}
            </Button>
          )}
        </div>
      ) : null}
      <Dialog open={refusing} onOpenChange={setRefusing}>
        <DialogContent
          title={t('rejectTitle')}
          description={t('rejectDescription')}
          footer={
            <>
              <Button onClick={() => setRefusing(false)}>{w('cancel')}</Button>
              <Button
                variant="primary"
                disabled={comment.trim().length === 0}
                loading={reject.isPending}
                onClick={() =>
                  reject.mutate({ id: week.approvalRequestId!, comment: comment.trim() })
                }
              >
                {t('reject')}
              </Button>
            </>
          }
        >
          <Field label={t('reason')}>
            <Textarea
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              maxLength={500}
            />
          </Field>
        </DialogContent>
      </Dialog>
      <Dialog open={sending} onOpenChange={setSending}>
        <DialogContent
          title={t('sendBackTitle')}
          description={t('sendBackDescription')}
          footer={
            <>
              <Button onClick={() => setSending(false)}>{w('cancel')}</Button>
              <Button
                variant="primary"
                disabled={comment.trim().length === 0}
                loading={sendBack.isPending}
                onClick={() =>
                  sendBack.mutate({ id: week.approvalRequestId!, comment: comment.trim() })
                }
              >
                {t('sendBack')}
              </Button>
            </>
          }
        >
          <Field label={t('comment')}>
            <Textarea
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              maxLength={500}
            />
          </Field>
        </DialogContent>
      </Dialog>
    </>
  );
}
