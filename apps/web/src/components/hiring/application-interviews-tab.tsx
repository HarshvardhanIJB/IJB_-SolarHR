'use client';

import {
  Avatar,
  Badge,
  Banner,
  Button,
  Card,
  CardHeader,
  Dialog,
  DialogContent,
  EmptyState,
  Field,
  RadioGroup,
  Select,
  Skeleton,
  Textarea,
  toast,
} from '@solarhr/ui';
import { CalendarPlus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { trpc } from '../../trpc/client';
import { ApprovalCard, ApprovalDecisionBar } from './approval-card';
import { InterviewSheet } from './interviews-calendar-page';
import { FeedbackPanel } from './feedback-panel';
import {
  clock,
  ModeBadge,
  ResponseBadge,
  shortDate,
  StatusBadge,
  useCan,
  useInterviewErrorText,
  type RouterOutputs,
} from './interviews-hooks';
import { ScheduleDialog } from './schedule-dialog';
import { loadErrorKind } from '../../lib/load-error-kind';
import { LoadError } from '../load-error';

type Decision = RouterOutputs['interviews']['decision']['list'][number];

/**
 * The interviews of one application on the candidate record: the list with a Schedule button, the
 * feedback of each interview as the viewer may read it, and the hire or no-hire decision.
 */
export function ApplicationInterviewsTab({
  applicationId,
  openingId,
  label,
}: {
  applicationId: string;
  openingId: string;
  label: string;
}) {
  const t = useTranslations('interviews.record');
  const { can } = useCan();
  const list = trpc.interviews.forApplication.useQuery({ applicationId }, { retry: false });
  const feedback = trpc.interviews.scorecard.feedback.useQuery({ applicationId }, { retry: false });
  const [scheduling, setScheduling] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const items = list.data ?? [];
  const selected = items.find((i) => i.id === open) ?? null;

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader
          title={t('title')}
          subtitle={t('subtitle')}
          action={
            can('recruitment.interview.manage') ? (
              <Button leading={<CalendarPlus />} onClick={() => setScheduling(true)}>
                {t('schedule')}
              </Button>
            ) : undefined
          }
        />
        {list.isError && !list.isLoadingError && (
          <div className="mb-4">
            <LoadError query={list} />
          </div>
        )}
        {list.isLoadingError ? (
          <LoadError query={list} />
        ) : list.isLoading ? (
          <Skeleton className="h-20" />
        ) : items.length === 0 ? (
          <EmptyState
            compact
            illustration="calendar"
            title={t('emptyTitle')}
            description={t('emptyBody')}
          />
        ) : (
          <ul className="flex flex-col divide-y divide-border" data-testid="application-interviews">
            {items.map((i) => (
              <li key={i.id}>
                <button
                  type="button"
                  onClick={() => setOpen(i.id)}
                  className="flex w-full min-w-0 flex-wrap items-center gap-x-4 gap-y-1.5 rounded-control px-1 py-3 text-left outline-none hover:bg-hover focus-visible:ring-3 focus-visible:ring-accent-soft"
                >
                  <span className="w-28 shrink-0 text-callout text-text-2 num">
                    {shortDate(i.localDate)}
                    <br />
                    {clock(i.localTime)}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{i.roundName}</span>
                    <span className="block truncate text-callout text-text-2">
                      {i.panel.map((m) => m.name).join(', ')}
                    </span>
                  </span>
                  <span className="flex flex-wrap items-center gap-2">
                    <ModeBadge mode={i.mode} />
                    <StatusBadge status={i.status} />
                    {i.status === 'scheduled' && <ResponseBadge response={i.candidateResponse} />}
                    <Badge
                      tone={
                        i.scorecards.submitted === i.scorecards.total && i.scorecards.total > 0
                          ? 'positive'
                          : 'neutral'
                      }
                      icon={false}
                    >
                      {t('scorecards', { done: i.scorecards.submitted, total: i.scorecards.total })}
                    </Badge>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {/* The feedback sections are left out for a person who may not see them; any other failure says so. */}
      {feedback.isError && loadErrorKind(feedback.error) !== 'noAccess' && (
        <LoadError query={feedback} />
      )}
      {(feedback.data?.interviews ?? [])
        .filter((f) => f.cards.length > 0 || (f.consolidated?.total ?? 0) > 0)
        .map((f) => (
          <FeedbackPanel key={f.interview.id} feedback={f} />
        ))}
      <DecisionCard applicationId={applicationId} />
      <InterviewSheet interview={selected} onClose={() => setOpen(null)} />
      <ScheduleDialog
        open={scheduling}
        onOpenChange={setScheduling}
        target={{ applicationId, openingId, label }}
      />
    </div>
  );
}

const statusTone = {
  pending: 'accent',
  approved: 'positive',
  rejected: 'negative',
  returned: 'warning',
  withdrawn: 'neutral',
} as const;

function DecisionCard({ applicationId }: { applicationId: string }) {
  const t = useTranslations('interviews.decision');
  const errorText = useInterviewErrorText();
  const utils = trpc.useUtils();
  const { can } = useCan();
  const decisions = trpc.interviews.decision.list.useQuery({ applicationId }, { retry: false });
  const [proposing, setProposing] = useState(false);
  const refresh = () => {
    void utils.interviews.invalidate();
    void utils.pipeline.invalidate();
    void utils.approvals.invalidate();
  };
  const withdraw = trpc.interviews.decision.withdraw.useMutation({
    onSuccess: () => {
      toast({ title: t('withdrawn') });
      refresh();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  // No card for a person who may not see it; any other first-load failure says so, with a retry.
  // A refresh that fails keeps the card, with the error above the list.
  if (decisions.isLoadingError) {
    return loadErrorKind(decisions.error) === 'noAccess' ? null : (
      <Card data-testid="hiring-decision">
        <CardHeader title={t('title')} subtitle={t('subtitle')} />
        <LoadError query={decisions} />
      </Card>
    );
  }
  const rows = decisions.data ?? [];
  const pending = rows.find((d) => d.status === 'pending');
  return (
    <Card data-testid="hiring-decision">
      <CardHeader
        title={t('title')}
        subtitle={t('subtitle')}
        action={
          can('recruitment.decision.propose') && !pending ? (
            <Button variant="primary" onClick={() => setProposing(true)}>
              {t('propose')}
            </Button>
          ) : undefined
        }
      />
      {decisions.isError && (
        <div className="mb-4">
          <LoadError query={decisions} />
        </div>
      )}
      {decisions.isLoading ? (
        <Skeleton className="h-16" />
      ) : rows.length === 0 ? (
        <p className="text-callout text-text-2">{t('none')}</p>
      ) : (
        <ul className="flex flex-col gap-4">
          {rows.map((d) => (
            <li
              key={d.id}
              className="rounded-card border border-border p-4"
              data-testid="decision-row"
            >
              <DecisionRow d={d} />
              {d.status === 'pending' && d.requestId && (
                <div className="mt-4 flex flex-col gap-4">
                  <ApprovalCard requestId={d.requestId} />
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <ApprovalDecisionBar requestId={d.requestId} onDecided={refresh} />
                    {d.can.withdraw && (
                      <Button
                        variant="ghost"
                        loading={withdraw.isPending}
                        onClick={() => withdraw.mutate({ id: d.id })}
                      >
                        {t('withdraw')}
                      </Button>
                    )}
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <ProposeDialog
        applicationId={applicationId}
        open={proposing}
        onOpenChange={setProposing}
        onDone={refresh}
      />
    </Card>
  );
}

function DecisionRow({ d }: { d: Decision }) {
  const t = useTranslations('interviews.decision');
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={d.decision === 'hire' ? 'positive' : 'negative'} icon={false}>
          {t(`kind.${d.decision}`)}
        </Badge>
        <Badge tone={statusTone[d.status as keyof typeof statusTone]}>
          {t(`status.${d.status as keyof typeof statusTone}`)}
        </Badge>
        <span className="flex items-center gap-1.5 text-callout text-text-2">
          <Avatar name={d.proposedByName} size="xs" />
          {t('proposedBy', { name: d.proposedByName })}
        </span>
      </div>
      <p className="whitespace-pre-wrap text-body">{d.rationale}</p>
      {d.rejectionReason && (
        <p className="text-callout text-text-2">{t('reason', { reason: d.rejectionReason })}</p>
      )}
      {d.decidedByName && d.decidedAt && (
        <p className="text-callout text-text-2">{t('decidedBy', { name: d.decidedByName })}</p>
      )}
      {d.returnedComment && (
        <p className="rounded-control bg-surface-2 px-3 py-2 text-callout">{d.returnedComment}</p>
      )}
    </div>
  );
}

function ProposeDialog({
  applicationId,
  open,
  onOpenChange,
  onDone,
}: {
  applicationId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDone: () => void;
}) {
  const t = useTranslations('interviews.decision');
  const tc = useTranslations('interviews.common');
  const errorText = useInterviewErrorText();
  const [decision, setDecision] = useState<'hire' | 'no_hire'>('hire');
  const [rationale, setRationale] = useState('');
  const [reasonId, setReasonId] = useState('');
  const reasons = trpc.pipeline.settings.reasons.list.useQuery(undefined, {
    enabled: open,
    retry: false,
  });
  const refs = trpc.interviews.checks.references.list.useQuery(
    { applicationId },
    { enabled: open, retry: false },
  );
  useEffect(() => {
    if (!open) {
      setDecision('hire');
      setRationale('');
      setReasonId('');
    }
  }, [open]);
  const propose = trpc.interviews.decision.propose.useMutation({
    onSuccess: () => {
      toast({ title: t('proposed'), tone: 'positive' });
      onDone();
      onOpenChange(false);
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const short = refs.data && decision === 'hire' && refs.data.obtained < refs.data.required;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={t('proposeTitle')}
        description={t('proposeBody')}
        size="md"
        footer={
          <>
            <Button onClick={() => onOpenChange(false)}>{tc('cancel')}</Button>
            <Button
              variant="primary"
              loading={propose.isPending}
              disabled={rationale.trim().length < 10 || (decision === 'no_hire' && !reasonId)}
              onClick={() =>
                propose.mutate({
                  applicationId,
                  decision,
                  rationale: rationale.trim(),
                  ...(decision === 'no_hire' ? { rejectionReasonId: reasonId } : {}),
                })
              }
            >
              {t('send')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Field label={t('outcome')} required>
            <RadioGroup
              aria-label={t('outcome')}
              value={decision}
              onValueChange={(v) => setDecision(v as 'hire' | 'no_hire')}
              variant="cards"
              options={[
                { value: 'hire', label: t('kind.hire') },
                { value: 'no_hire', label: t('kind.no_hire') },
              ]}
            />
          </Field>
          {short && (
            <Banner tone="warning" title={t('referencesTitle')}>
              {t('referencesBody', {
                required: refs.data!.required,
                obtained: refs.data!.obtained,
              })}
            </Banner>
          )}
          {decision === 'no_hire' && (
            <Field label={t('rejectionReason')} required hint={t('rejectionReasonHint')}>
              <Select
                aria-label={t('rejectionReason')}
                value={reasonId}
                onValueChange={setReasonId}
                placeholder={t('rejectionReasonPlaceholder')}
                options={(reasons.data ?? []).map((r) => ({ value: r.id, label: r.name }))}
              />
            </Field>
          )}
          <Field label={t('rationale')} required hint={t('rationaleHint')}>
            <Textarea
              rows={4}
              maxLength={2000}
              value={rationale}
              onChange={(e) => setRationale(e.target.value)}
            />
          </Field>
          <p className="text-callout text-text-2">{t('approvalNote')}</p>
        </div>
      </DialogContent>
    </Dialog>
  );
}
